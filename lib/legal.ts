import { createSignedInternalRequestHeaders } from "@/lib/internal-api";

const LEGAL_CONTENT_HASH_PATH = "/api/internal/legal/content-hash";

export const PRIVACY_CONSENT_VERSION =
  process.env.PRIVACY_CONSENT_VERSION?.trim() || "2026-11-19";

let lastVerifiedContentHash: string | null = null;

export async function fetchCurrentPrivacyContentHash(): Promise<string | null> {
  const path = LEGAL_CONTENT_HASH_PATH;
  const query = "document=PRIVACY";
  const headers = createSignedInternalRequestHeaders(
    "ba",
    "GET",
    path,
    "",
    query
  );
  if (!headers) return lastVerifiedContentHash;

  const base = (process.env.MAIN_SITE_INTERNAL_BASE || "http://127.0.0.1:3000").replace(
    /\/+$/,
    ""
  );

  try {
    const response = await fetch(`${base}${path}?${query}`, {
      headers,
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!response.ok) return lastVerifiedContentHash;
    const body = (await response.json().catch(() => null)) as
      | { success?: boolean; data?: { contentHash?: unknown } }
      | null;
    if (body?.success && typeof body.data?.contentHash === "string") {
      lastVerifiedContentHash = body.data.contentHash;
    }
    return lastVerifiedContentHash;
  } catch {
    return lastVerifiedContentHash;
  }
}
