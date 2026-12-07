import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LoginRateLimiter,
  hashPassword,
  setRuntimeSessionSecret,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './auth.ts';
import { INITIAL_ADMIN_PASSWORD_HASH, INITIAL_ADMIN_USERNAME } from './store.ts';

test('ADmin28 initial credential hash verifies 281099 and rejects wrong passwords', () => {
  assert.equal(INITIAL_ADMIN_USERNAME, 'ADmin28');
  assert.equal(verifyPassword('281099', INITIAL_ADMIN_PASSWORD_HASH), true);
  assert.equal(verifyPassword('admin', INITIAL_ADMIN_PASSWORD_HASH), false);
  assert.equal(verifyPassword('281098', INITIAL_ADMIN_PASSWORD_HASH), false);

  const customHash = hashPassword('rahasiaku123');
  assert.equal(verifyPassword('rahasiaku123', customHash), true);
  assert.equal(verifyPassword('wrongpass', customHash), false);
});

test('LoginRateLimiter blocks brute force after threshold and resets cleanly', () => {
  const limiter = new LoginRateLimiter(3, 60_000);
  const key = '127.0.0.1:admin28';
  const t0 = 1_700_000_000_000;

  assert.equal(limiter.isBlocked(key, t0).blocked, false);
  limiter.recordFailure(key, t0 + 1000);
  limiter.recordFailure(key, t0 + 2000);
  assert.equal(limiter.isBlocked(key, t0 + 2500).blocked, false);

  limiter.recordFailure(key, t0 + 3000);
  const blocked = limiter.isBlocked(key, t0 + 4000);
  assert.equal(blocked.blocked, true);
  assert.ok(blocked.retryAfterSeconds > 0);

  // Expires after window
  assert.equal(limiter.isBlocked(key, t0 + 62_000).blocked, false);

  // Clear resets immediately
  limiter.recordFailure(key, t0 + 70_000);
  limiter.recordFailure(key, t0 + 71_000);
  limiter.recordFailure(key, t0 + 72_000);
  assert.equal(limiter.isBlocked(key, t0 + 73_000).blocked, true);
  limiter.clear(key);
  assert.equal(limiter.isBlocked(key, t0 + 74_000).blocked, false);
});

test('Session tokens sign, verify without expiry, and reject tampered payloads', () => {
  const secret = 'test-shared-secret-key-0123456789';
  setRuntimeSessionSecret(secret);

  const token = signSessionToken({
    userId: 'u-admin',
    username: 'ADmin28',
    role: 'admin',
  });
  const payload = verifySessionToken(token);
  assert.ok(payload);
  assert.equal(payload.userId, 'u-admin');
  assert.equal(payload.role, 'admin');

  // Even a past exp timestamp (exp = 1) remains valid unless signature is tampered
  const oldData = Buffer.from(
    JSON.stringify({ userId: 'u-admin', username: 'ADmin28', role: 'admin', exp: 1 }),
  ).toString('base64url');
  const oldSig = crypto.createHmac('sha256', secret).update(oldData).digest('base64url');
  const oldPayload = verifySessionToken(`${oldData}.${oldSig}`);
  assert.ok(oldPayload);
  assert.equal(oldPayload.userId, 'u-admin');

  const [data, sig] = token.split('.');
  const tampered = `${data}x.${sig}`;
  assert.equal(verifySessionToken(tampered), null);
});

