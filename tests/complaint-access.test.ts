import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canDeleteComplaints,
  canReadComplaints,
  canReadSensitiveComplaints,
  canWriteComplaints,
} from '../lib/complaint-access.ts';

test('complaint capabilities are independent', () => {
  const readOnly = { auth_source: 'sso', role: 'AUDITOR', permissions: ['ba:complaints:read'] };
  assert.equal(canReadComplaints(readOnly), true);
  assert.equal(canWriteComplaints(readOnly), false);
  assert.equal(canDeleteComplaints(readOnly), false);
  assert.equal(canReadSensitiveComplaints(readOnly), false);

  const writer = { auth_source: 'sso', role: 'AUDITOR', permissions: ['ba:complaints:write'] };
  assert.equal(canReadComplaints(writer), true);
  assert.equal(canWriteComplaints(writer), true);
  assert.equal(canDeleteComplaints(writer), false);
});

test('local break-glass super admin retains complaint access', () => {
  const emergency = { auth_source: 'local', role: 'SUPER_ADMIN', permissions: [] };
  assert.equal(canReadComplaints(emergency), true);
  assert.equal(canWriteComplaints(emergency), true);
  assert.equal(canDeleteComplaints(emergency), true);
  assert.equal(canReadSensitiveComplaints(emergency), true);
});
