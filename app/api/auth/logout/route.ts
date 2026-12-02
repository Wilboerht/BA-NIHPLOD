import { NextResponse } from 'next/server';
import { clearAuthCookie, verifyToken } from '@/lib/auth';
import { sql } from '@/lib/db';
import { actorFromUser, writeAudit } from '@/lib/audit';
import { isSameOriginRequest } from '@/lib/api-utils';
import { revokeAuthToken } from '@/lib/auth-revocation';

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: '非法请求来源' }, { status: 403 });
  }

  let revocationFailed = false;
  const payload = await verifyToken(req);
  if (payload?.jti) {
    const tokenExpiry = typeof payload.exp === 'number'
      ? payload.exp * 1000
      : Date.now() + 8 * 60 * 60 * 1000;
    const result = await revokeAuthToken(payload.jti, new Date(tokenExpiry));
    revocationFailed = !result.success;

    try {
      await writeAudit(sql, {
        actor: actorFromUser(payload),
        action: 'LOGOUT',
        targetType: 'profile',
        targetId: payload.id,
        comment: revocationFailed ? '用户退出登录，服务端撤销待重试' : '用户退出登录',
        request: req,
      });
    } catch (auditErr) {
      console.error('[audit] LOGOUT 写入失败:', auditErr);
    }
  }

  const response = NextResponse.json(
    revocationFailed
      ? {
          success: false,
          error: {
            code: 'REVOCATION_FAILED',
            message: '本地已退出，服务端撤销未确认，系统将自动重试',
          },
        }
      : { success: true },
    {
      status: revocationFailed ? 503 : 200,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
  response.headers.set('Set-Cookie', clearAuthCookie());
  return response;
}
