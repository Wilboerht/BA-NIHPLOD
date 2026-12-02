import { NextResponse } from "next/server";
import { isCronRequestAuthorized } from "@/lib/cron-auth";
import { retryAuthRevocationTasks } from "@/lib/auth-revocation";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isCronRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const stats = await retryAuthRevocationTasks();
    if (stats.failed > 0) {
      logger.error("[AuthRevocationRetry] 部分撤销失败", { stats });
    }
    return NextResponse.json({
      success: stats.failed === 0,
      stats,
    }, { status: stats.failed > 0 ? 503 : 200 });
  } catch (error) {
    logger.error("[AuthRevocationRetry] 执行失败", { error: String(error) });
    return NextResponse.json(
      { success: false, error: "登出撤销重试失败" },
      { status: 500 }
    );
  }
}
