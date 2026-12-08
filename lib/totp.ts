import { verifySync } from "otplib";
import { consumeReplayKey } from "@/lib/replay-store";

const USED_TTL_MS = 90 * 1000;

/**
 * 校验 BA 本地应急账号 TOTP。
 * 同一 secret + code 在有效窗口内只允许使用一次（DB 持久化，跨实例/重启生效）。
 */
export async function verifyBreakGlassTotp(token: string, secret: string): Promise<boolean> {
  const trimmedToken = String(token || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(trimmedToken)) return false;

  const result = verifySync({ token: trimmedToken, secret });
  if (!result.valid) return false;

  return consumeReplayKey("breakglass-totp", `${secret}:${trimmedToken}`, USED_TTL_MS);
}
