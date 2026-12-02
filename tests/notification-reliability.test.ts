import test from "node:test";
import assert from "node:assert/strict";
import { nextComplaintAlertFailure, notifyMainSiteComplaint } from "../lib/complaint-notify.ts";
import { revokeAuthTokenWithStore, type AuthRevocationStore } from "../lib/auth-revocation.ts";

const input = {
  complaintId: "complaint-1",
  channel: "tmall",
  contactInfo: null,
  description: "test complaint",
  createdAt: new Date().toISOString(),
};

function configureInternalApi() {
  process.env.INTERNAL_API_KEYS = JSON.stringify([{
    project: "ba",
    key: "test-key",
    secret: "test-secret-at-least-32-characters",
  }]);
}

test("skipped notification is not accepted as sent", async () => {
  configureInternalApi();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ success: true, data: { skipped: true } }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
  try {
    const result = await notifyMainSiteComplaint(input);
    assert.equal(result.ok, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("explicit sent response is accepted", async () => {
  configureInternalApi();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ success: true, data: { sent: true } }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
  try {
    const result = await notifyMainSiteComplaint(input);
    assert.equal(result.ok, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("tenth failed alert becomes a dead letter", () => {
  const result = nextComplaintAlertFailure(9, "upstream failed");
  assert.deepEqual(result, { attempts: 10, dead: true, lastError: "upstream failed" });
});

test("logout revocation failure is persisted for retry", async () => {
  let queued = false;
  const store: AuthRevocationStore = {
    async insertBlacklist() {
      throw new Error("database unavailable");
    },
    async upsertTask(_jti, _expiresAt, error) {
      queued = true;
      assert.equal(error, "database unavailable");
    },
    async deleteTask() {
      throw new Error("delete should not run after failure");
    },
  };
  const result = await revokeAuthTokenWithStore("jti-1", new Date(), store);
  assert.equal(result.success, false);
  assert.equal(queued, true);
});

test("successful logout revocation clears pending task", async () => {
  let deleted = false;
  const store: AuthRevocationStore = {
    async insertBlacklist() {},
    async upsertTask() {
      throw new Error("queue should not run after success");
    },
    async deleteTask() {
      deleted = true;
    },
  };
  const result = await revokeAuthTokenWithStore("jti-2", new Date(), store);
  assert.equal(result.success, true);
  assert.equal(deleted, true);
});
