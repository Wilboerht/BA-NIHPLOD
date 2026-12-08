import { NextResponse } from "next/server";
import { authenticateInternalApi } from "@/lib/internal-auth";
import { verifyAdminStepUpTicket } from "@/lib/admin-step-up-ticket";
import { resolveBaStepUpMode } from "@/lib/admin-step-up-policy";
import { logger } from "@/lib/logger";
import {
  InternalActorError,
  readInternalActorFromRequest,
  resolveInternalActor,
  type ResolvedInternalActor,
} from "@/lib/internal-actor";

export async function authenticateCertificateRequest(
  request: Request,
  path: string,
  method: string,
  requiredCapability?: string,
  maxBytes = 1024 * 1024,
): Promise<
  | {
      ok: true;
      actor: ResolvedInternalActor;
      body: Record<string, unknown>;
      bodyText: string;
    }
  | { ok: false; response: NextResponse }
> {
  const auth = await authenticateInternalApi(
    request,
    path,
    method,
    ["ba"],
    maxBytes,
    { requireActor: true },
  );
  if (!auth.ok) return auth;

  let body: Record<string, unknown> = {};
  if (auth.bodyText) {
    try {
      const parsed = JSON.parse(auth.bodyText) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: { code: "INVALID_JSON", message: "请求体不是合法 JSON" },
          },
          { status: 400 },
        ),
      };
    }
  }

  const actorInput = readInternalActorFromRequest(request);
  try {
    const actor = await resolveInternalActor(actorInput, requiredCapability);

    const stepUpMatch = /^\/api\/internal\/admin\/certificates\/([^/]+)\/(issue|revoke|delete)$/.exec(path);
    const stepUpMode = resolveBaStepUpMode();
    if (stepUpMatch && stepUpMode !== "off") {
      const resourceId = decodeURIComponent(stepUpMatch[1]);
      const action = `ba.certificates.${stepUpMatch[2]}`;
      const ticket = request.headers.get("x-ba-step-up-ticket") || "";
      if (!ticket) {
        if (stepUpMode === "enforce") {
          return {
            ok: false,
            response: NextResponse.json(
              {
                success: false,
                error: { code: "STEP_UP_REQUIRED", message: "该操作需要二次验证" },
              },
              { status: 401 }
            ),
          };
        }
        logger.warn("[BaInternal] 高风险操作缺少 step-up ticket（warn 模式放行）", {
          action,
          resourceId,
        });
      } else {
        try {
          const claims = await verifyAdminStepUpTicket(ticket);
          if (
            claims.sub !== actor.externalAdminId ||
            claims.action !== action ||
            claims.resource_id !== resourceId
          ) {
            if (stepUpMode === "enforce") {
              return {
                ok: false,
                response: NextResponse.json(
                  {
                    success: false,
                    error: { code: "STEP_UP_MISMATCH", message: "二次验证凭证与操作不匹配" },
                  },
                  { status: 403 }
                ),
              };
            }
            logger.warn("[BaInternal] step-up ticket 与操作不匹配（warn 模式放行）", {
              action,
              resourceId,
            });
          }
        } catch (error) {
          if (stepUpMode === "enforce") return { ok: false, response: certificateErrorResponse(error) };
          logger.warn("[BaInternal] step-up ticket 校验失败（warn 模式放行）", {
            action,
            resourceId,
          });
        }
      }
    }

    return { ok: true, actor, body, bodyText: auth.bodyText };
  } catch (error) {
    if (error instanceof InternalActorError) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: { code: error.code, message: error.message },
          },
          { status: error.status },
        ),
      };
    }
    throw error;
  }
}

export function certificateErrorResponse(error: unknown): NextResponse {
  if (error instanceof InternalActorError) {
    return NextResponse.json(
      { success: false, error: { code: error.code, message: error.message } },
      { status: error.status },
    );
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    "status" in error
  ) {
    const code = String((error as { code: unknown }).code);
    const status = Number((error as { status: unknown }).status);
    const message = error instanceof Error ? error.message : "证书操作失败";
    return NextResponse.json(
      { success: false, error: { code, message } },
      { status: Number.isFinite(status) && status >= 400 ? status : 400 },
    );
  }
  console.error("[InternalCertificates] failed", error);
  return NextResponse.json(
    {
      success: false,
      error: { code: "INTERNAL_ERROR", message: "证书操作失败" },
    },
    { status: 500 },
  );
}
