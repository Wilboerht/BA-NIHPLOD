"use server";

import { sql, checkActionRateLimit } from '@/lib/db';
import { parseAuthScope, formatDateISO } from '@/lib/utils';
import { headers } from 'next/headers';
import crypto from 'crypto';
import { writeAudit } from '@/lib/audit';
import { notifyMainSiteComplaint } from '@/lib/complaint-notify';
import {
  buildContainsPattern,
  buildPrefixPattern,
  getTodayISO,
  isSafeEvidenceUrl,
  parseDateOnly,
} from '@/lib/validation';
import { getClientIp } from '@/lib/request-ip';
import { getEffectiveCertificateStatus } from '@/lib/certificate-status';
import {
  PRIVACY_CONSENT_VERSION,
  fetchCurrentPrivacyContentHash,
} from '@/lib/legal';

export interface CertificateVerifyResult {
  id: string;
  dealerName: string;
  companyName: string;
  duration: string;
  scope: string;
  status: string;
  final_image_url?: string;
}

export interface VerifyActionResponse {
  success: boolean;
  data?: CertificateVerifyResult[];
  error?: string;
}

interface DbCertRow {
  cert_number: string;
  start_date: string | Date;
  end_date: string | Date;
  auth_scope?: string;
  status?: string;
  final_image_url?: string;
  company_name?: string;
  dealers?: { company_name?: string } | { company_name?: string }[] | null;
}

export async function verifyCertificateAction(query: string): Promise<VerifyActionResponse> {
  const cleanQuery = typeof query === 'string' ? query.trim() : '';

  if (!cleanQuery) {
    return { success: false, error: "请输入需要核验的证书编号或主体名称。" };
  }

  if (cleanQuery.length > 200) {
    return { success: false, error: "输入内容过长，请检查后重试。" };
  }

  // 限流检查：每个 IP 1 分钟内最多查询 30 次
  try {
    const clientIP = await getClientIP();
    const rateKey = `verify:${clientIP}`;
    const allowed = await checkActionRateLimit(rateKey, 30, 60 * 1000);
    if (!allowed) {
      return { success: false, error: "查询过于频繁，请稍后再试" };
    }
  } catch (rateLimitErr) {
    console.warn('[verifyCertificateAction] 限流检查异常:', rateLimitErr instanceof Error ? rateLimitErr.message : String(rateLimitErr));
    return { success: false, error: "系统查询出错，请稍后再试。" };
  }

  try {
    const mapRows = (rows: Record<string, unknown>[]): DbCertRow[] => rows.map((r) => ({
      cert_number: String(r.cert_number),
      start_date: r.start_date instanceof Date ? formatDateISO(r.start_date) : String(r.start_date),
      end_date: r.end_date instanceof Date ? formatDateISO(r.end_date) : String(r.end_date),
      auth_scope: r.auth_scope == null ? undefined : String(r.auth_scope),
      status: r.status == null ? undefined : String(r.status),
      final_image_url: r.final_image_url == null ? undefined : String(r.final_image_url),
      dealers: { company_name: String(r.company_name || '未知经销商') }
    }));

    let results: DbCertRow[] | null = null;

    let dbResults = await sql`
      SELECT c.cert_number, c.start_date, c.end_date, c.auth_scope, c.status, c.final_image_url,
             d.company_name
      FROM certificates c
      LEFT JOIN dealers d ON c.dealer_id = d.id
      WHERE c.cert_number = ${cleanQuery.toUpperCase()}
        AND c.deleted_at IS NULL
    `;

    if (dbResults && dbResults.length > 0) {
      results = mapRows(dbResults as Record<string, unknown>[]);
    } else {
      const prefixPattern = buildPrefixPattern(cleanQuery);
      dbResults = await sql`
        SELECT c.cert_number, c.start_date, c.end_date, c.auth_scope, c.status, c.final_image_url,
               d.company_name
        FROM certificates c
        LEFT JOIN dealers d ON c.dealer_id = d.id
        WHERE c.deleted_at IS NULL
          AND c.status = 'ISSUED'
          AND c.start_date <= CURRENT_DATE
          AND c.end_date >= CURRENT_DATE
          AND (d.company_name ILIKE ${prefixPattern}
           OR split_part(c.auth_scope, ' | ', 1) ILIKE ${prefixPattern})
        ORDER BY c.end_date DESC
        LIMIT 50
      `;

      if ((!dbResults || dbResults.length === 0) && cleanQuery.length >= 3) {
        const containPattern = buildContainsPattern(cleanQuery);
        dbResults = await sql`
          SELECT c.cert_number, c.start_date, c.end_date, c.auth_scope, c.status, c.final_image_url,
                 d.company_name
          FROM certificates c
          LEFT JOIN dealers d ON c.dealer_id = d.id
          WHERE c.deleted_at IS NULL
            AND c.status = 'ISSUED'
            AND c.start_date <= CURRENT_DATE
            AND c.end_date >= CURRENT_DATE
            AND (d.company_name ILIKE ${containPattern}
             OR split_part(c.auth_scope, ' | ', 1) ILIKE ${containPattern})
          ORDER BY c.end_date DESC
          LIMIT 50
        `;
      }

      if (dbResults && dbResults.length > 0) {
        results = mapRows(dbResults as Record<string, unknown>[]);
      }
    }

    if (!results || results.length === 0) {
      return { success: false, error: "未检索到有效的官方授权记录" };
    }

    const today = getTodayISO();
    const finalData: CertificateVerifyResult[] = [];

    for (const data of results) {
      const endDateStr = typeof data.end_date === 'string' ? data.end_date : formatDateISO(data.end_date);
      const startDateStr = typeof data.start_date === 'string' ? data.start_date : formatDateISO(data.start_date);
      const parsedStart = parseDateOnly(startDateStr.slice(0, 10));
      const parsedEnd = parseDateOnly(endDateStr.slice(0, 10));
      if (!parsedStart || !parsedEnd) {
        continue;
      }

      const effectiveStatus = getEffectiveCertificateStatus(
        data.status,
        parsedStart.iso,
        parsedEnd.iso,
        today
      );
      if (!effectiveStatus) {
        continue;
      }

      let companyName = "未知经销商";
      if (data.dealers) {
        if (Array.isArray(data.dealers)) {
           companyName = data.dealers[0]?.company_name || companyName;
        } else {
           companyName = (data.dealers as { company_name: string }).company_name || companyName;
        }
      }

      const parsed = parseAuthScope(data.auth_scope);
      finalData.push({
        id: data.cert_number,
        dealerName: companyName,
        companyName: parsed.companyName || '',
        duration: `${parsedStart.iso.replace(/-/g, '.')} - ${parsedEnd.iso.replace(/-/g, '.')}`,
        scope: parsed.scopeText || data.auth_scope || '-',
        status: effectiveStatus,
        final_image_url: data.final_image_url || undefined
      });
    }

    if (finalData.length === 0) {
      return { success: false, error: "未检索到有效的官方授权记录" };
    }

    // 搜索计数：批量 +1，失败不影响主流程
    try {
      const certNumbers = finalData.map((d) => d.id);
      await sql`
        UPDATE certificates
        SET search_count = search_count + 1
        WHERE cert_number = ANY(${certNumbers})
          AND deleted_at IS NULL
      `;
    } catch (e) {
      console.warn('[verifyCertificateAction] 搜索计数更新失败:', e instanceof Error ? e.message : String(e));
    }

    return {
      success: true,
      data: finalData
    };
  } catch (err) {
    console.error("Certificate verification error:", err);
    return { success: false, error: "系统查询出错，请稍后再试。" };
  }
}

/**
 * 提交维权申诉工单
 */
function sanitizeInput(input: string): string {
  // 存储值仅作为纯文本渲染（React 自动转义），这里移除 HTML 标签与控制字符
  return input
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

async function getClientIP(): Promise<string> {
  try {
    return getClientIp(await headers());
  } catch {
    return 'unknown';
  }
}

function isInternalUploadUrls(urls?: string[]): boolean {
  if (!urls || urls.length === 0) return true;
  if (!Array.isArray(urls) || urls.length > 5) return false;
  return urls.every((url) => isSafeEvidenceUrl(url));
}

export async function submitComplaintAction(formData: {
  description: string;
  channel?: string;
  contact_info?: string;
  evidence_image_urls?: string[];
  privacy_consent?: boolean;
}): Promise<{ success: boolean; error?: string; id?: string }> {
  try {
    // 限流检查：每个 IP 5 分钟内最多提交 3 次投诉
    try {
      const clientIP = await getClientIP();
      const rateKey = `complaint:${clientIP}`;
      const allowed = await checkActionRateLimit(rateKey, 3, 5 * 60 * 1000);
      if (!allowed) {
        return { success: false, error: "提交过于频繁，请 5 分钟后再试" };
      }
    } catch (rateLimitErr) {
      console.warn('[submitComplaintAction] 限流检查异常:', rateLimitErr instanceof Error ? rateLimitErr.message : String(rateLimitErr));
      return { success: false, error: "提交失败，请稍后重试" };
    }

    // 输入长度校验
    if (!formData.description?.trim() || formData.description.length > 2000) {
      return { success: false, error: "描述不能为空且不超过 2000 字" };
    }
    if (formData.channel && formData.channel.length > 500) {
      return { success: false, error: "渠道信息不能超过 500 字" };
    }
    if (formData.contact_info && formData.contact_info.length > 200) {
      return { success: false, error: "联系方式不能超过 200 字" };
    }
    if (formData.privacy_consent !== true) {
      return { success: false, error: "请先阅读并同意隐私政策与投诉信息处理规则" };
    }

    // 证据图片 URL 安全校验
    if (!isInternalUploadUrls(formData.evidence_image_urls)) {
      return { success: false, error: "证据图片来源不合法" };
    }

    // XSS 消毒
    const cleanDescription = sanitizeInput(formData.description.trim());
    const cleanChannel = formData.channel ? sanitizeInput(formData.channel.trim()) : null;
    const cleanContact = formData.contact_info ? sanitizeInput(formData.contact_info.trim()) : null;

    // 提交投诉（记录隐私政策同意时间/版本/IP 哈希）
    let consentIpHash: string | null = null;
    try {
      const clientIP = await getClientIP();
      const hashSecret = process.env.PRIVACY_IP_HASH_SECRET || process.env.AUTH_SECRET;
      consentIpHash = hashSecret
        ? crypto.createHmac('sha256', hashSecret).update(clientIP || 'unknown').digest('hex')
        : null;
    } catch {
      consentIpHash = null;
    }
    const consentContentHash = await fetchCurrentPrivacyContentHash();

    try {
      const insertResult = await sql`
        INSERT INTO complaints (
          description, channel, contact_info, evidence_image_urls, status, created_at,
          consent_at, consent_version, consent_content_hash, ip_hash
        )
        VALUES (
          ${cleanDescription}, ${cleanChannel}, ${cleanContact}, ${formData.evidence_image_urls || []}, 'PENDING', NOW(),
          NOW(), ${PRIVACY_CONSENT_VERSION}, ${consentContentHash}, ${consentIpHash}
        )
        RETURNING id
      `;
      const insertedId = insertResult[0]?.id;
      if (insertedId) {
        try {
          await writeAudit(sql, {
            action: 'SUBMIT_COMPLAINT',
            targetType: 'complaint',
            targetId: String(insertedId),
            complaintId: String(insertedId),
            complaintRef: String(insertedId),
            comment: '公网访客提交打假投诉',
            reason: 'public_complaint_submission',
            after: {
              channel: cleanChannel,
              evidence_count: formData.evidence_image_urls?.length ?? 0,
            },
          });
        } catch (auditErr) {
          console.error('[submitComplaintAction] 审计写入失败:', auditErr);
        }

        const notified = await notifyMainSiteComplaint({
          complaintId: String(insertedId),
          channel: cleanChannel,
          contactInfo: cleanContact,
          description: cleanDescription,
          createdAt: new Date().toISOString(),
        });
        try {
          if (notified.ok) {
            await sql`
              UPDATE complaints SET main_alerted_at = NOW() WHERE id = ${insertedId}
            `;
          } else {
            await sql`
              UPDATE complaints
              SET main_alert_attempts = main_alert_attempts + 1,
                  main_alert_last_error = ${notified.error.slice(0, 500)},
                  updated_at = NOW()
              WHERE id = ${insertedId}
            `;
          }
        } catch (notifyError) {
          console.error('[submitComplaintAction] 通知状态写入失败:', notifyError);
        }
      }
      return { success: true, id: insertedId };
    } catch (err: unknown) {
      console.error("[submitComplaintAction] 数据库插入失败:", err);
      throw err;
    }
  } catch (err: unknown) {
    // 对外只返回通用文案，避免向匿名访客泄露内部错误细节
    console.error("[submitComplaintAction] 投诉提交失败:", err);
    return { success: false, error: "提交失败，请稍后重试" };
  }
}
