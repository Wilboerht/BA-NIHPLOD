import { isIP } from 'node:net';

const MAX_IP_LENGTH = 64;

export function normalizeClientIp(value: string | null | undefined): string | null {
  if (!value) return null;

  const parts = value.split(',').map((part) => part.trim()).filter(Boolean);
  const candidate = parts.length > 0 ? parts[parts.length - 1] : null;
  if (!candidate || candidate.length > MAX_IP_LENGTH) return null;

  const withoutBrackets = candidate.startsWith('[') && candidate.endsWith(']')
    ? candidate.slice(1, -1)
    : candidate;

  return isIP(withoutBrackets) ? withoutBrackets : null;
}

let warnedProxyConfig = false;

function trustProxyHeaders(): boolean {
  const configured = process.env.TRUST_PROXY_HEADERS;
  if (configured !== undefined) return configured === 'true';
  if (process.env.NODE_ENV === 'production') {
    if (!warnedProxyConfig) {
      warnedProxyConfig = true;
      console.error('[request-ip] 生产环境未配置 TRUST_PROXY_HEADERS=true，已忽略代理 IP 头');
    }
    return false;
  }
  return true;
}

export function getClientIp(headers: Pick<Headers, 'get'>): string {
  if (!trustProxyHeaders()) return 'unknown';
  return normalizeClientIp(headers.get('x-real-ip'))
    ?? normalizeClientIp(headers.get('cf-connecting-ip'))
    ?? normalizeClientIp(headers.get('x-forwarded-for'))
    ?? 'unknown';
}

export function getClientIpFromRequest(request: Request): string {
  return getClientIp(request.headers);
}
