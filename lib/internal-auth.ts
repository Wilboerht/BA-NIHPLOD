import { NextResponse } from "next/server";
import {
  canonicalizeQuery,
  checkAndRecordNonce,
  hashRequestBody,
  isProjectAllowed,
  isTimestampValid,
  readInternalApiBody,
  verifyInternalApiSignature,
  verifyInternalActorSignature,
  type InternalApiKeyConfig,
} from "@/lib/internal-api";

type AuthResult =
  | { ok: true; config: InternalApiKeyConfig; bodyText: string }
  | { ok: false; response: NextResponse };

function error(code: string, message: string, status: number): NextResponse {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * 内部 API 请求体中的 actor.role 来自主站断言；用于高风险操作的角色兜底校验。
 */
export function isMainSiteSuperAdminRole(role: string | null | undefined): boolean {
  const normalized = (role || "").trim().toLowerCase().replace(/[-\s]+/g, "_");
  return normalized === "super_admin" || normalized === "superadmin";
}

export async function authenticateInternalApi(
  request: Request,
  path: string,
  method: string,
  allowedProjects: readonly string[],
  maxBytes = 1024 * 1024,
  options: { requireActor?: boolean } = {}
): Promise<AuthResult> {
  const key = request.headers.get("x-internal-api-key");
  const signature = request.headers.get("x-internal-api-signature");
  const timestampHeader = request.headers.get("x-internal-api-timestamp");
  const nonce = request.headers.get("x-internal-api-nonce");
  if (!key || !signature || !timestampHeader || !nonce) {
    return { ok: false, response: error("MISSING_AUTH", "缺少鉴权头", 401) };
  }

  const timestamp = parseInt(timestampHeader, 10);
  if (Number.isNaN(timestamp) || !isTimestampValid(timestamp)) {
    return { ok: false, response: error("INVALID_TIMESTAMP", "请求时间戳无效或已过期", 401) };
  }

  let bodyText = "";
  if (method !== "GET" && method !== "HEAD") {
    try {
      bodyText = await readInternalApiBody(request, maxBytes);
    } catch (bodyError) {
      const tooLarge = bodyError instanceof Error && bodyError.message === "BODY_TOO_LARGE";
      return {
        ok: false,
        response: tooLarge
          ? NextResponse.json(
              { success: false, error: { code: "BODY_TOO_LARGE", message: "请求体过大" } },
              { status: 413, headers: { "Cache-Control": "no-store" } }
            )
          : error("INVALID_REQUEST", "请求体读取失败", 400),
      };
    }
  }

  const config = verifyInternalApiSignature(
    key,
    signature,
    method,
    path,
    timestamp,
    nonce,
    hashRequestBody(bodyText),
    canonicalizeQuery(new URL(request.url).search)
  );
  if (!config) {
    return { ok: false, response: error("UNAUTHORIZED", "签名验证失败", 401) };
  }
  if (!isProjectAllowed(config, allowedProjects)) {
    return { ok: false, response: error("FORBIDDEN_PROJECT", "该项目无权访问此端点", 403) };
  }
  if (!(await checkAndRecordNonce(nonce))) {
    return { ok: false, response: error("REPLAY_ATTACK", "重复请求 nonce", 401) };
  }

  const actorHeader = request.headers.get("x-internal-actor");
  const actorSignature = request.headers.get("x-internal-actor-signature");
  if (options.requireActor && !actorHeader) {
    return { ok: false, response: error("ACTOR_REQUIRED", "缺少内部操作人身份", 401) };
  }
  if (actorHeader) {
    if (!actorSignature) {
      if (process.env.INTERNAL_API_ALLOW_UNSIGNED_ACTOR !== "true") {
        return {
          ok: false,
          response: error(
            "UNSIGNED_ACTOR",
            "内部操作人身份未签名",
            401
          ),
        };
      }
    } else if (
      !verifyInternalActorSignature(
        config,
        timestamp,
        nonce,
        actorHeader,
        actorSignature
      )
    ) {
      return {
        ok: false,
        response: error("INVALID_ACTOR_SIGNATURE", "内部操作人身份签名无效", 401),
      };
    }
  }

  return { ok: true, config, bodyText };
}
