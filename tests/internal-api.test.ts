import test from 'node:test';
import assert from 'node:assert/strict';
import { readInternalApiBody } from '../lib/internal-api.ts';

test('readInternalApiBody enforces byte limits for streamed bodies', async () => {
  const small = new Request('http://localhost/internal', {
    method: 'POST',
    body: '1234',
  });
  assert.equal(await readInternalApiBody(small, 4), '1234');

  const large = new Request('http://localhost/internal', {
    method: 'POST',
    body: '12345',
  });
  await assert.rejects(readInternalApiBody(large, 4), /BODY_TOO_LARGE/);
});

test('readInternalApiBody counts UTF-8 bytes rather than characters', async () => {
  const request = new Request('http://localhost/internal', {
    method: 'POST',
    body: '证书',
  });
  await assert.rejects(readInternalApiBody(request, 5), /BODY_TOO_LARGE/);
});
