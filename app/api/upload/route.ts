import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { uploadFile, getPublicUrl } from '@/lib/storage';
import { requireAdmin } from '@/lib/auth';
import { sql, checkActionRateLimit } from '@/lib/db';
import { actorFromUser, writeAudit } from '@/lib/audit';
import { readFormDataWithLimit } from '@/lib/api-utils';
import {
  CERTIFICATE_PERMISSIONS,
  hasCertificatePermission,
} from '@/lib/certificate/access';

const ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
];

// 只允许写入固定桶，避免客户端指定任意 public 子目录
const ALLOWED_BUCKETS = new Set(['certificates']);

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_BODY_SIZE = MAX_FILE_SIZE + 1024 * 1024;

function sanitizeFolder(folder: string): string {
  // 只允许字母数字和下划线，禁止路径遍历
  return folder.replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 50);
}

export async function POST(req: Request) {
  try {
    // 认证检查：只有管理员可以上传公开文件
    const { user, response } = await requireAdmin(req);
    if (response) {
      return response;
    }

    if (!hasCertificatePermission(user!, CERTIFICATE_PERMISSIONS.issue)) {
      return NextResponse.json({ error: '无权限上传证书签章' }, { status: 403 });
    }

    const allowed = await checkActionRateLimit(`upload:auth:${user!.id}`, 50, 5 * 60 * 1000);
    if (!allowed) {
      return NextResponse.json({ error: '上传过于频繁，请稍后再试' }, { status: 429 });
    }

    // Content-Length + 流式上限，防止 chunked 请求绕过检查
    const { formData, response: formError } = await readFormDataWithLimit(req, MAX_BODY_SIZE);
    if (formError || !formData) return formError!;

    const file = formData.get('file');
    const bucketRaw = (formData.get('bucket') as string) || 'certificates';
    const bucket = ALLOWED_BUCKETS.has(bucketRaw) ? bucketRaw : null;
    const folder = sanitizeFolder((formData.get('folder') as string) || '');

    if (!bucket) {
      return NextResponse.json({ error: '不支持的上传目录' }, { status: 400 });
    }

    if (!file || typeof file === 'string') {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }

    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: '不支持的文件类型，仅允许 JPG/PNG/GIF/WebP/PDF' },
        { status: 400 }
      );
    }
    if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: '文件为空或大小超过 10MB 限制' },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const extensions: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'application/pdf': 'pdf',
    };
    const fileName = `${folder ? folder + '/' : ''}${crypto.randomUUID()}.${extensions[file.type]}`;

    const { path, error } = await uploadFile(
      bucket,
      fileName,
      buffer,
      file.type || 'application/octet-stream'
    );

    if (error) {
      console.error('[Upload] File upload failed:', error);
      const status = error.includes('文件类型') ? 400 : 500;
      return NextResponse.json(
        { error: status === 400 ? error : '文件上传失败，请稍后重试' },
        { status }
      );
    }

    const publicUrl = getPublicUrl(bucket, path);

    try {
      await writeAudit(sql, {
        actor: actorFromUser(user),
        action: 'UPLOAD_FILE',
        targetType: 'file',
        targetRef: publicUrl,
        comment: `上传文件 ${publicUrl}`,
        after: {
          bucket,
          path,
          size: file.size,
          type: file.type,
        },
        request: req,
      });
    } catch (auditErr) {
      console.error('[Upload] 审计写入失败:', auditErr);
    }

    return NextResponse.json({ success: true, url: publicUrl, path });
  } catch (err: unknown) {
    console.error('[Upload API] Error:', err);
    return NextResponse.json({ error: '上传失败，请稍后重试' }, { status: 500 });
  }
}
