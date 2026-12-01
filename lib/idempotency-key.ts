import crypto from "crypto";

export function idempotencyStorageKey(options: {
  key: string;
  project: string;
  action: string;
  actorExternalId: string;
}): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([
      options.project,
      options.action,
      options.actorExternalId,
      options.key,
    ]))
    .digest("hex");
}
