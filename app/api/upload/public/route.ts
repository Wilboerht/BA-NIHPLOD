import { NextResponse } from 'next/server';
import { uploadFile, getPrivateFileUrl, validateFileMagic } from '@/lib/storage';
import { checkActionRateLimit, sql } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { readFormDataWithLimit } from '@/lib/api-utils';
import { PrivateStorageQuotaError, withPrivateStorageReservation } from '@/lib/storage-quota';
import { getClientIpFromRequest } from '@/lib/request-ip';
import {
  assertSafeImageDimensions,
  ImageValidationError,
  MAX_UPLOAD_IMAGE_DIMENSION,
  MAX_UPLOAD_IMAGE_PIXELS,
} from '@/lib/image';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import crypto from 'crypto';

const ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
];

const CONTENT_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_BODY_SIZE = MAX_FILE_SIZE + 1024 * 1024;

async function stripImageMetadata(
  buffer: Buffer,
  contentType: string
): Promise<{ buffer: Buffer; contentType: string }> {
  if (contentType !== 'image/jpeg' && contentType !== 'image/png') {
    return { buffer, contentType };
  }
  assertSafeImageDimensions(buffer, contentType);
  try {
    const image = await loadImage(buffer);
    if (
      image.width <= 0 ||
      image.height <= 0 ||
      image.width > MAX_UPLOAD_IMAGE_DIMENSION ||
      image.height > MAX_UPLOAD_IMAGE_DIMENSION ||
      image.width * image.height > MAX_UPLOAD_IMAGE_PIXELS
    ) {
      throw new Error('invalid decoded dimensions');
    }
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const encoded =
      contentType === 'image/jpeg'
        ? await canvas.encode('jpeg', 90)
        : await canvas.encode('png');
    return { buffer: Buffer.from(encoded), contentType };
  } catch (error) {
    console.warn('[Upload] Image decode/re-encode failed:', error);
    throw new ImageValidationError('图片无法解码或安全处理，请更换图片后重试');
  }
}

export async function POST(req: Request) {
  try {
    const clientIP = getClientIpFromRequest(req);
    const allowedShort = await checkActionRateLimit(`upload:${clientIP}`, 20, 5 * 60 * 1000);
    if (!allowedShort) {
      return NextResponse.json({ error: '上传过于频繁，请 5 分钟后再试' }, { status: 429 });
    }
    const allowedDaily = await checkActionRateLimit(`upload:daily:${clientIP}`, 50, 24 * 60 * 60 * 1000);
    if (!allowedDaily) {
      return NextResponse.json({ error: '今日上传次数已达上限，请明天再试' }, { status: 429 });
    }

    const { formData, response: formError } = await readFormDataWithLimit(req, MAX_BODY_SIZE);
    if (formError || !formData) return formError!;

    const file = formData.get('file');
    if (!file || typeof file === 'string') {
      return NextResponse.json({ error: '请选择需要上传的文件' }, { status: 400 });
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: '不支持的文件类型，仅支持 JPG/PNG/GIF/WebP' },
        { status: 400 }
      );
    }
    if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: '文件为空或大小超过 5MB 限制' },
        { status: 400 }
      );
    }

    const rawBuffer = Buffer.from(await file.arrayBuffer());
    if (!validateFileMagic(rawBuffer, file.type)) {
      return NextResponse.json({ error: '文件类型与内容不符' }, { status: 400 });
    }
    const { buffer, contentType } = await stripImageMetadata(rawBuffer, file.type);
    const fileName = `${crypto.randomUUID()}.${CONTENT_EXTENSIONS[contentType]}`;

    let uploadResult: { path: string; error: string | null };
    try {
      uploadResult = await withPrivateStorageReservation(buffer.byteLength, async () => {
        const result = await uploadFile(
          'complaints',
          fileName,
          buffer,
          contentType,
          'private'
        );
        if (result.error) throw new Error(result.error);
        return result;
      });
    } catch (error) {
      if (error instanceof PrivateStorageQuotaError) {
        return NextResponse.json({ error: '证据存储空间已满，请联系管理员' }, { status: 507 });
      }
      console.error('[Public Upload] File upload failed:', error);
      return NextResponse.json({ error: '文件上传失败，请稍后重试' }, { status: 500 });
    }

    const publicUrl = getPrivateFileUrl('complaints', uploadResult.path);
    try {
      await writeAudit(sql, {
        action: 'UPLOAD_PUBLIC_FILE',
        targetType: 'file',
        targetRef: publicUrl,
        comment: `匿名上传投诉证据 ${publicUrl}`,
        after: {
          size: buffer.byteLength,
          type: contentType,
        },
        request: req,
      });
    } catch (auditErr) {
      console.error('[Public Upload] 审计写入失败:', auditErr);
    }

    return NextResponse.json({ success: true, url: publicUrl, path: uploadResult.path });
  } catch (err: unknown) {
    if (err instanceof ImageValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error('[Public Upload API] Error:', err);
    const statusCode = (err as Error & { statusCode?: number }).statusCode;
    if (statusCode === 503) {
      return NextResponse.json({ error: '服务暂时不可用，请稍后重试' }, { status: 503 });
    }
    return NextResponse.json({ error: '上传失败，请稍后重试' }, { status: 500 });
  }
}
