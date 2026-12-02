import { NextResponse } from "next/server";
import { z } from "zod";
import { sql } from "@/lib/db";
import { authenticateInternalApi } from "@/lib/internal-auth";
import { resolveRequestActor } from "@/lib/internal-actor-request";
import { notifyMainSiteComplaint } from "@/lib/complaint-notify";
import { isUuid } from "@/lib/validation";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const PATH = "/api/internal/admin/complaints/dead-letters";
const retrySchema = z.object({ id: z.string().uuid() });

export async function GET(request: Request) {
  const auth = await authenticateInternalApi(request, PATH, "GET", ["ba"]);
  if (!auth.ok) return auth.response;
  const rows = await sql`
    SELECT id, channel, description, main_alert_attempts, main_alert_last_error, created_at
    FROM complaints
    WHERE dead_lettered_at IS NOT NULL AND deleted_at IS NULL
    ORDER BY created_at ASC
    LIMIT 100
  `;
  return NextResponse.json({
    success: true,
    data: {
      items: rows.map((row) => ({
        id: String(row.id),
        channel: row.channel ? String(row.channel) : null,
        descriptionPreview: String(row.description ?? "").slice(0, 120),
        attempts: Number(row.main_alert_attempts),
        lastError: row.main_alert_last_error ? String(row.main_alert_last_error) : null,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      })),
    },
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const auth = await authenticateInternalApi(request, PATH, "POST", ["ba"], 1024 * 1024, {
    requireActor: true,
  });
  if (!auth.ok) return auth.response;
  const actorResult = await resolveRequestActor(request, "ba.complaints.write");
  if (!actorResult.ok) return actorResult.response;
  const actor = actorResult.actor;

  let parsed: z.infer<typeof retrySchema>;
  try {
    parsed = retrySchema.parse(JSON.parse(auth.bodyText));
  } catch {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_PARAMS", message: "无效的举报 ID" } },
      { status: 400 }
    );
  }
  if (!isUuid(parsed.id)) {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_PARAMS", message: "无效的举报 ID" } },
      { status: 400 }
    );
  }

  const rows = await sql`
    UPDATE complaints
    SET main_alert_attempts = 0,
        main_alert_last_error = NULL,
        dead_lettered_at = NULL,
        main_alerted_at = NULL,
        updated_at = NOW()
    WHERE id = ${parsed.id}
      AND dead_lettered_at IS NOT NULL
      AND deleted_at IS NULL
    RETURNING id, channel, contact_info, description, created_at
  `;
  if (rows.length === 0) {
    return NextResponse.json(
      { success: false, error: { code: "NOT_FOUND", message: "未找到待重试的通知" } },
      { status: 404 }
    );
  }

  const row = rows[0];
  const result = await notifyMainSiteComplaint({
    complaintId: String(row.id),
    channel: row.channel ? String(row.channel) : null,
    contactInfo: row.contact_info ? String(row.contact_info) : null,
    description: String(row.description ?? ""),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  });
  if (!result.ok) {
    await sql`
      UPDATE complaints
      SET main_alert_attempts = main_alert_attempts + 1,
          main_alert_last_error = ${result.error.slice(0, 500)},
          updated_at = NOW()
      WHERE id = ${row.id}
    `;
    return NextResponse.json(
      { success: false, error: { code: "NOTIFY_FAILED", message: result.error } },
      { status: 503 }
    );
  }

  await sql`
    UPDATE complaints
    SET main_alerted_at = NOW(), updated_at = NOW()
    WHERE id = ${row.id}
  `;
  await writeAudit(sql, {
    actor: {
      role: actor.role || null,
      name: actor.name || actor.email || "主站管理员",
      source: "main",
      externalId: actor.externalAdminId,
    },
    action: "COMPLAINT_ALERT_MANUAL_RETRY",
    targetType: "complaint",
    targetId: String(row.id),
    complaintId: String(row.id),
    complaintRef: String(row.id),
    comment: "手动重试投诉通知成功",
    request,
  });
  return NextResponse.json({ success: true, data: { id: String(row.id), sent: true } });
}
