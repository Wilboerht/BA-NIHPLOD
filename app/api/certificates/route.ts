import { NextResponse, after } from 'next/server';
import { sql, checkActionRateLimit } from '@/lib/db';
import { requireAdmin, type AuthUser } from '@/lib/auth';
import { sendPendingCertNotification } from '@/lib/mail';
import { apiError, readJsonBody } from '@/lib/api-utils';
import { actorFromUser, writeAudit } from '@/lib/audit';
import { getTodayISO, isRecord, isUuid, isValidEmail, parseDateOnly } from '@/lib/validation';
import { consumeAdminStepUpGrant } from '@/lib/admin-step-up';
import { normalizeBaStepUpMode, isKnownBaStepUpMode } from '@/lib/admin-step-up-policy';
import { stepUpAuditTarget } from '@/lib/certificate/step-up-actions';
import type { ResolvedInternalActor } from '@/lib/internal-actor';
import {
  CERTIFICATE_PERMISSIONS,
  hasCertificatePermission,
  type CertificatePermission,
} from '@/lib/certificate/access';
import {
  CertificateServiceError,
  createCertificate,
  deleteCertificate,
  issuePendingCertificate,
  rejectCertificate,
  revokeCertificate,
  updatePendingCertificate,
  type CertificateDraft,
} from '@/lib/certificate/service';

interface CertDataInput {
  shopName: string;
  companyName: string;
  phone: string;
  scopeText: string;
  duration: string;
  authorizer: string;
  sealImage: string;
}

class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

function parseDuration(duration: string | undefined): { start: string; end: string } {
  if (!duration || typeof duration !== 'string') throw new ValidationError('缺少有效期');
  const parts = duration.split(' - ');
  if (parts.length !== 2) throw new ValidationError('有效期格式无效');
  const startDate = parseDateOnly(parts[0].replace(/\./g, '-').trim());
  const endDate = parseDateOnly(parts[1].replace(/\./g, '-').trim());
  if (!startDate || !endDate) throw new ValidationError('有效期包含无效日期');
  if (startDate.iso > endDate.iso) throw new ValidationError('结束日期不能早于开始日期');
  if (endDate.iso < getTodayISO()) throw new ValidationError('不能提报或核发已经过期的证书');
  return { start: startDate.iso, end: endDate.iso };
}

function isAllowedSealUrl(url: string | undefined | null): boolean {
  if (url === undefined || url === null || url === '') return true;
  if (typeof url !== 'string' || url.length > 512 || url.includes('..')) return false;
  return url === '/default-seal.png'
    || (url.startsWith('/uploads/') && /\.(png|jpe?g|webp)$/i.test(url));
}

const STEP_UP_ACTION_BY_ACTION: Record<string, string> = {
  approve_issue: 'ba.certificates.issue',
  revoke_certificate: 'ba.certificates.revoke',
  delete_certificate: 'ba.certificates.delete',
};

const ACTION_PERMISSIONS: Record<string, CertificatePermission> = {
  create_pending: CERTIFICATE_PERMISSIONS.submit,
  approve_issue: CERTIFICATE_PERMISSIONS.issue,
  reject_pending: CERTIFICATE_PERMISSIONS.issue,
  update_certificate: CERTIFICATE_PERMISSIONS.update,
  revoke_certificate: CERTIFICATE_PERMISSIONS.revoke,
  delete_certificate: CERTIFICATE_PERMISSIONS.delete,
};

const SERVICE_CAPABILITIES: Array<[CertificatePermission, string]> = [
  [CERTIFICATE_PERMISSIONS.read, 'ba.certificates.read'],
  [CERTIFICATE_PERMISSIONS.download, 'ba.certificates.download'],
  [CERTIFICATE_PERMISSIONS.submit, 'ba.certificates.submit'],
  [CERTIFICATE_PERMISSIONS.issue, 'ba.certificates.issue'],
  [CERTIFICATE_PERMISSIONS.update, 'ba.certificates.update'],
  [CERTIFICATE_PERMISSIONS.revoke, 'ba.certificates.revoke'],
  [CERTIFICATE_PERMISSIONS.delete, 'ba.certificates.delete'],
  [CERTIFICATE_PERMISSIONS.sensitive, 'ba.certificates.sensitive'],
];

function serviceActor(user: AuthUser): ResolvedInternalActor {
  return {
    profileId: user.id,
    externalAdminId: user.external_admin_id || user.id,
    email: user.username || null,
    name: user.full_name || null,
    role: user.role,
    source: 'ba',
    capabilities: new Set(
      SERVICE_CAPABILITIES
        .filter(([permission]) => hasCertificatePermission(user, permission))
        .map(([, capability]) => capability),
    ),
  };
}

async function preflightHighRiskCertificateAction(
  action: string,
  certId: string | undefined,
  certData: CertDataInput | undefined,
): Promise<NextResponse | null> {
  if (action === 'approve_issue') {
    if (!certId) {
      if (!certData) return NextResponse.json({ error: '缺少核发数据' }, { status: 400 });
      parseDuration(certData.duration);
      return null;
    }
    if (certData) parseDuration(certData.duration);
    const rows = await sql`
      SELECT status FROM certificates
      WHERE id = ${certId} AND deleted_at IS NULL
      LIMIT 1
    `;
    if (rows.length === 0) return NextResponse.json({ error: '未找到对应证书' }, { status: 404 });
    if (String(rows[0].status) !== 'PENDING') {
      return NextResponse.json({ error: '该证书不是待核发状态，无法核发' }, { status: 409 });
    }
    return null;
  }

  if (!certId) return NextResponse.json({ error: '缺少有效证书 ID' }, { status: 400 });
  if (action === 'revoke_certificate') {
    const rows = await sql`
      SELECT status, (end_date >= CURRENT_DATE) AS active
      FROM certificates
      WHERE id = ${certId} AND deleted_at IS NULL
      LIMIT 1
    `;
    if (rows.length === 0) return NextResponse.json({ error: '未找到对应证书' }, { status: 404 });
    if (String(rows[0].status) !== 'ISSUED' || rows[0].active !== true) {
      return NextResponse.json({ error: '只能吊销有效期内已核发的证书' }, { status: 409 });
    }
    return null;
  }

  if (action === 'delete_certificate') {
    const rows = await sql`
      SELECT (
        status IN ('EXPIRED', 'REVOKED', 'REJECTED')
        OR (status = 'ISSUED' AND end_date < CURRENT_DATE)
      ) AS deletable
      FROM certificates
      WHERE id = ${certId} AND deleted_at IS NULL
      LIMIT 1
    `;
    if (rows.length === 0) return NextResponse.json({ error: '未找到对应证书' }, { status: 404 });
    if (rows[0].deletable !== true) {
      return NextResponse.json({ error: '该证书当前不可删除' }, { status: 409 });
    }
  }
  return null;
}

function validateCertData(certData: CertDataInput | undefined): NextResponse | null {
  if (!certData) return null;
  if (typeof certData.shopName !== 'string' || !certData.shopName.trim()) {
    return NextResponse.json({ error: '缺少店铺/平台名称' }, { status: 400 });
  }
  if (typeof certData.companyName !== 'string' || !certData.companyName.trim()) {
    return NextResponse.json({ error: '公司名称不能为空' }, { status: 400 });
  }
  if (typeof certData.scopeText !== 'string' || !certData.scopeText.trim()) {
    return NextResponse.json({ error: '授权范围不能为空' }, { status: 400 });
  }
  if (certData.phone !== undefined && typeof certData.phone !== 'string') {
    return NextResponse.json({ error: '手机号格式无效' }, { status: 400 });
  }
  if (certData.sealImage !== undefined && typeof certData.sealImage !== 'string') {
    return NextResponse.json({ error: '签章图片来源不合法' }, { status: 400 });
  }
  if (certData.shopName.length > 200 || certData.companyName.length > 200) {
    return NextResponse.json({ error: '主体名称最多 200 个字符' }, { status: 400 });
  }
  if (certData.phone && certData.phone.length > 20) {
    return NextResponse.json({ error: '手机号过长，最多 20 个字符' }, { status: 400 });
  }
  if (certData.scopeText.length > 1000) {
    return NextResponse.json({ error: '授权范围过长，最多 1000 个字符' }, { status: 400 });
  }
  if (!isAllowedSealUrl(certData.sealImage)) {
    return NextResponse.json({ error: '签章图片来源不合法' }, { status: 400 });
  }
  return null;
}

export async function POST(req: Request) {
  try {
    const { data: body, response: bodyError } = await readJsonBody<{
      action?: string;
      certId?: string;
      certData?: CertDataInput;
      reason?: string;
    }>(req);
    if (bodyError) return bodyError;
    const { action, certData, certId, reason } = body!;

    if (!action || !ACTION_PERMISSIONS[action]) {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }
    if (certId !== undefined && !isUuid(certId)) {
      return NextResponse.json({ error: '证书 ID 格式无效' }, { status: 400 });
    }
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 1000)) {
      return NextResponse.json({ error: '原因格式无效' }, { status: 400 });
    }
    if (certData !== undefined && !isRecord(certData)) {
      return NextResponse.json({ error: '证书数据格式无效' }, { status: 400 });
    }

    const { user: adminUser, response } = await requireAdmin(req);
    if (response) return response;
    if (!hasCertificatePermission(adminUser!, ACTION_PERMISSIONS[action])) {
      return NextResponse.json({ error: '无权限执行该证书操作' }, { status: 403 });
    }

    const allowed = await checkActionRateLimit(
      `cert:${action}:${adminUser!.id}`,
      20,
      5 * 60 * 1000,
    );
    if (!allowed) return NextResponse.json({ error: '操作过于频繁，请稍后再试' }, { status: 429 });

    const validationError = validateCertData(certData);
    if (validationError) return validationError;

    const stepUpAction = STEP_UP_ACTION_BY_ACTION[action];
    const stepUpModeRaw = process.env.BA_STEP_UP_ENFORCEMENT;
    const stepUpEnforcement = normalizeBaStepUpMode(stepUpModeRaw);
    if (!isKnownBaStepUpMode(stepUpModeRaw)) {
      console.warn('[Certificates] Unknown BA_STEP_UP_ENFORCEMENT, fail-closed:', stepUpModeRaw);
    }
    if (stepUpAction && adminUser!.auth_source === 'sso' && stepUpEnforcement !== 'off') {
      const preflightError = await preflightHighRiskCertificateAction(action, certId, certData);
      if (preflightError) return preflightError;
      const stepUpResourceId = certId || (action === 'approve_issue' ? 'new' : '');
      const stepUpOk = await consumeAdminStepUpGrant(req, {
        profileId: adminUser!.id,
        action: stepUpAction,
        resourceId: stepUpResourceId,
      });
      if (!stepUpOk) {
        await writeAudit(sql, {
          actor: actorFromUser(adminUser),
          action: 'ADMIN_STEP_UP_MISSING',
          targetType: 'certificate',
          ...stepUpAuditTarget(stepUpResourceId),
          comment: 'BA 高风险操作缺少主站二次验证',
          reason: 'step_up_missing',
          after: { action, mode: stepUpEnforcement },
          request: req,
        }).catch((error) => console.error('[Certificates] step-up missing audit failed', error));
        if (stepUpEnforcement !== 'warn') {
          return NextResponse.json(
            {
              error: '该操作需要主站二次验证',
              code: 'STEP_UP_REQUIRED',
              action: stepUpAction,
              resourceId: stepUpResourceId,
            },
            { status: 428, headers: { 'Cache-Control': 'no-store' } },
          );
        }
      }
    }

    const actor = serviceActor(adminUser!);
    const draft = certData as CertificateDraft | undefined;

    if (action === 'create_pending') {
      if (!draft) throw new ValidationError('缺少提报数据');
      const result = await createCertificate({ actor, draft, issue: false, request: req });
      after(async () => {
        try {
          const admins = await sql`
            SELECT email, username FROM profiles
            WHERE role = 'SUPER_ADMIN' AND is_banned = false AND deleted_at IS NULL
          `;
          const adminEmails = admins
            .map((admin) => isValidEmail(admin.email) ? admin.email : admin.username)
            .filter(isValidEmail);
          if (adminEmails.length === 0) return;
          const auditorResult = await sql`
            SELECT full_name FROM profiles WHERE id = ${adminUser!.id} AND deleted_at IS NULL LIMIT 1
          `;
          await sendPendingCertNotification({
            adminEmails,
            shopName: draft.shopName,
            companyName: draft.companyName,
            phone: draft.phone,
            scopeText: draft.scopeText,
            certNumber: result.certNumber,
            auditorName: String(auditorResult[0]?.full_name || '审核员'),
            duration: draft.duration || `${draft.startDate} - ${draft.endDate}`,
            baseUrl: process.env.NEXT_PUBLIC_BASE_URL || 'https://ba.nihplod.cn',
          });
        } catch {
          return;
        }
      });
      return NextResponse.json({ success: true, status: 'PENDING', certNumber: result.certNumber });
    }

    if (action === 'approve_issue') {
      const result = certId
        ? await issuePendingCertificate({ actor, id: certId, draft, request: req })
        : draft
          ? await createCertificate({ actor, draft, issue: true, request: req })
          : (() => { throw new ValidationError('缺少核发数据'); })();
      return NextResponse.json({
        success: true,
        status: 'ISSUED',
        phone: draft?.phone ?? result.phone,
        certNumber: result.certNumber,
      });
    }

    if (action === 'update_certificate') {
      if (!certId || !draft) throw new ValidationError('缺少更新数据或证书 ID');
      const result = await updatePendingCertificate({ actor, id: certId, draft, request: req });
      return NextResponse.json({ success: true, status: 'UPDATED', certNumber: result.certNumber });
    }

    if (action === 'reject_pending') {
      if (!certId) throw new ValidationError('缺少证书 ID');
      await rejectCertificate({ actor, id: certId, reason: reason || '', request: req });
      return NextResponse.json({ success: true, status: 'REJECTED' });
    }

    if (action === 'revoke_certificate') {
      if (!certId) throw new ValidationError('缺少证书 ID');
      await revokeCertificate({ actor, id: certId, reason: reason || '', request: req });
      return NextResponse.json({ success: true, status: 'REVOKED' });
    }

    if (!certId) throw new ValidationError('缺少证书 ID');
    const deletedCertNumber = await deleteCertificate({
      actor,
      id: certId,
      reason: reason || '',
      request: req,
    });
    return NextResponse.json({
      success: true,
      message: `证书 ${deletedCertNumber} 已移除（软删除，数据与审计保留）`,
    });
  } catch (err: unknown) {
    console.error('[certificates]', err);
    if (err instanceof ValidationError) return apiError(err, 400, err.message);
    if (err instanceof CertificateServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof Error && 'code' in err && 'status' in err) {
      return NextResponse.json(
        { error: err.message },
        { status: Number(err.status) || 400 },
      );
    }
    return apiError(err, 500);
  }
}
