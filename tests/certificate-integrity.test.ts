import test from 'node:test';
import assert from 'node:assert/strict';
import { idempotencyStorageKey } from '../lib/idempotency-key.ts';
import { certificateArtifactStorageKey } from '../lib/certificate/artifacts.ts';

test('idempotency keys are isolated by actor and action', () => {
  const base = { key: 'same-key', project: 'ba', action: 'certificate.issue', actorExternalId: 'admin-a' };
  assert.equal(idempotencyStorageKey(base), idempotencyStorageKey({ ...base }));
  assert.notEqual(
    idempotencyStorageKey(base),
    idempotencyStorageKey({ ...base, actorExternalId: 'admin-b' })
  );
  assert.notEqual(
    idempotencyStorageKey(base),
    idempotencyStorageKey({ ...base, action: 'certificate.delete' })
  );
});

test('artifact attempts use distinct paths while preserving format metadata', () => {
  const first = certificateArtifactStorageKey('cert-id', 'ISSUED', 'pdf', 'v1', 'attempt-a');
  const second = certificateArtifactStorageKey('cert-id', 'ISSUED', 'pdf', 'v1', 'attempt-b');
  assert.notEqual(first, second);
  assert.match(first, /^cert-id\/ISSUED\/v1\/pdf\./);
});
