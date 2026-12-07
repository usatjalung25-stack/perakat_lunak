import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApiApp } from './app.ts';
import {
  deleteQrSessionAsync,
  ensureStoreReady,
  getPersistenceMode,
  getQrSessionAsync,
  readSafeUploadBufferAsync,
  resetStoreCacheForTests,
  resolveDataDir,
  saveDbAsync,
  saveSafeUploadFileAsync,
  setQrSessionAsync,
  validateAndDecodeUpload,
} from './store.ts';

test('resolveDataDir switches to OS temp dir under Vercel/serverless environment', () => {
  const prevVercel = process.env.VERCEL;
  const prevDataDir = process.env.SIAKAD_DATA_DIR;
  try {
    delete process.env.SIAKAD_DATA_DIR;
    process.env.VERCEL = '1';
    assert.equal(resolveDataDir(), path.join(os.tmpdir(), 'siakad-data'));

    delete process.env.VERCEL;
    assert.equal(resolveDataDir(), path.resolve(process.cwd(), 'data'));
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevDataDir === undefined) delete process.env.SIAKAD_DATA_DIR;
    else process.env.SIAKAD_DATA_DIR = prevDataDir;
  }
});

test('validateAndDecodeUpload blocks dangerous extensions and active SVG scripts', () => {
  const validPng = Buffer.from('fake-png-bytes').toString('base64');
  const decoded = validateAndDecodeUpload('logo sekolah.png', `data:image/png;base64,${validPng}`);
  assert.ok(decoded.storedFileName.endsWith('logo_sekolah.png'));
  assert.equal(decoded.buffer.toString('utf8'), 'fake-png-bytes');

  assert.throws(() => validateAndDecodeUpload('evil.html', validPng), /tidak diizinkan/);
  assert.throws(() => validateAndDecodeUpload('evil.js', validPng), /tidak diizinkan/);

  const xssSvg = Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64');
  assert.throws(() => validateAndDecodeUpload('bad.svg', xssSvg), /skrip/);
});

test('Redis REST persistence adapter syncs DB, uploads, QR sessions, and shared secret', async () => {
  const prevUrl = process.env.KV_REST_API_URL;
  const prevToken = process.env.KV_REST_API_TOKEN;
  const prevDataDir = process.env.SIAKAD_DATA_DIR;
  const origFetch = globalThis.fetch;

  const kvStore = new Map<string, string>();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-redis-test-'));

  process.env.KV_REST_API_URL = 'https://mock-kv.upstash.io';
  process.env.KV_REST_API_TOKEN = 'mock-token';
  process.env.SIAKAD_DATA_DIR = tempDir;
  resetStoreCacheForTests();

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const cmd = JSON.parse(String(init?.body ?? '[]')) as Array<string | number>;
    const op = String(cmd[0] ?? '').toUpperCase();
    const key = String(cmd[1] ?? '');

    if (op === 'GET') {
      return new Response(JSON.stringify({ result: kvStore.get(key) ?? null }), { status: 200 });
    }
    if (op === 'SET') {
      const value = String(cmd[2] ?? '');
      const hasNx = cmd.includes('NX');
      if (hasNx && kvStore.has(key)) {
        return new Response(JSON.stringify({ result: null }), { status: 200 });
      }
      kvStore.set(key, value);
      return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
    }
    if (op === 'DEL') {
      const deleted = kvStore.delete(key) ? 1 : 0;
      return new Response(JSON.stringify({ result: deleted }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'unsupported' }), { status: 400 });
  }) as typeof fetch;

  try {
    assert.equal(getPersistenceMode(), 'redis');
    const db = await ensureStoreReady();
    assert.equal(db.users[0]?.username, 'ADmin28');

    db.settings.schoolName = 'SMA Negeri 1 Publik';
    await saveDbAsync(db);

    // Simulate cold-start container reading fresh from Redis
    resetStoreCacheForTests();
    const reloaded = await ensureStoreReady();
    assert.equal(reloaded.settings.schoolName, 'SMA Negeri 1 Publik');

    // Upload persisted in Redis and readable even if local file is removed
    const uploaded = await saveSafeUploadFileAsync(
      'surat.txt',
      Buffer.from('Surat Keterangan').toString('base64'),
    );
    const localFile = path.join(tempDir, 'uploads', uploaded.storedFileName);
    if (fs.existsSync(localFile)) fs.unlinkSync(localFile);
    const remoteBuf = await readSafeUploadBufferAsync(uploaded.storedFileName);
    assert.ok(remoteBuf);
    assert.equal(remoteBuf.toString('utf8'), 'Surat Keterangan');

    // QR session persisted in Redis
    await setQrSessionAsync('j1:2026-12-07', {
      scheduleId: 'j1',
      date: '2026-12-07',
      code: 'ABC234',
      qrPayload: 'SIAKAD-QR|j1|2026-12-07|ABC234|sig',
      issuedAt: 1000,
      expiresAt: 31000,
    });
    const qr = await getQrSessionAsync('j1:2026-12-07');
    assert.equal(qr?.code, 'ABC234');
    await deleteQrSessionAsync('j1:2026-12-07');
    assert.equal(await getQrSessionAsync('j1:2026-12-07'), undefined);
  } finally {
    globalThis.fetch = origFetch;
    resetStoreCacheForTests();
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (prevUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevUrl;
    if (prevToken === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevToken;
    if (prevDataDir === undefined) delete process.env.SIAKAD_DATA_DIR;
    else process.env.SIAKAD_DATA_DIR = prevDataDir;
  }
});

test('Express API app handles health, branding, login, and admin operations end-to-end', async () => {
  const prevDataDir = process.env.SIAKAD_DATA_DIR;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevToken = process.env.KV_REST_API_TOKEN;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-api-test-'));

  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  process.env.SIAKAD_DATA_DIR = tempDir;
  resetStoreCacheForTests();

  const app = createApiApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean; persistence: string };
    assert.equal(healthJson.ok, true);

    // Unauthenticated /api/auth/session returns 200 { authenticated: false, user: null }
    const anonSessionRes = await fetch(`${baseUrl}/api/auth/session`);
    assert.equal(anonSessionRes.status, 200);
    const anonSessionJson = (await anonSessionRes.json()) as { authenticated: boolean; user: unknown };
    assert.equal(anonSessionJson.authenticated, false);
    assert.equal(anonSessionJson.user, null);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
    assert.ok(setCookieHeader.includes('siakad_session='));
    assert.ok(setCookieHeader.includes('HttpOnly'));
    const cookiePair = setCookieHeader.split(';')[0]!;

    const loginJson = (await loginRes.json()) as { token: string; user: { role: string } };
    assert.ok(loginJson.token);
    assert.equal(loginJson.user.role, 'admin');

    // Cookie-based /api/auth/session and /api/auth/me work (simulating browser refresh)
    const authSessionRes = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(authSessionRes.status, 200);
    const authSessionJson = (await authSessionRes.json()) as {
      authenticated: boolean;
      token?: string;
      user: { username: string };
    };
    assert.equal(authSessionJson.authenticated, true);
    assert.ok(authSessionJson.token);
    assert.equal(authSessionJson.user.username, 'ADmin28');

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { user: { username: string } };
    assert.equal(meJson.user.username, 'ADmin28');

    // Cookie-authenticated POST without CSRF header/origin is rejected
    const csrfBlocked = await fetch(`${baseUrl}/api/admin/classes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
      },
      body: JSON.stringify({ name: 'Blocked' }),
    });
    assert.equal(csrfBlocked.status, 403);

    // Cookie-authenticated POST with X-Requested-With succeeds
    const clsRes = await fetch(`${baseUrl}/api/admin/classes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ name: 'XII RPL 1' }),
    });
    assert.equal(clsRes.status, 200);
    const clsJson = (await clsRes.json()) as { classroom: { id: string; name: string } };
    assert.equal(clsJson.classroom.name, 'XII RPL 1');

    // Edit class persists
    const editClsRes = await fetch(`${baseUrl}/api/admin/classes/${clsJson.classroom.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ name: 'XII RPL 1 Unggulan', homeroomTeacherId: '' }),
    });
    assert.equal(editClsRes.status, 200);
    const editClsJson = (await editClsRes.json()) as { classroom: { name: string } };
    assert.equal(editClsJson.classroom.name, 'XII RPL 1 Unggulan');

    // Create, edit, and delete teacher
    const tchRes = await fetch(`${baseUrl}/api/admin/teachers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ nip: '19900101', name: 'Budi Guru', password: 'password123', isHomeroom: true }),
    });
    assert.equal(tchRes.status, 200);
    const tchJson = (await tchRes.json()) as { teacher: { id: string } };

    const editTchRes = await fetch(`${baseUrl}/api/admin/teachers/${tchJson.teacher.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ nip: '19900101', name: 'Budi Santoso, M.Kom.', isHomeroom: true, isPicketOrBk: true }),
    });
    assert.equal(editTchRes.status, 200);

    // Backup export & restore
    const backupRes = await fetch(`${baseUrl}/api/admin/backup`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(backupRes.status, 200);
    const backupData = (await backupRes.json()) as { classes: Array<{ name: string }>; teachers: Array<{ id: string }> };
    assert.equal(backupData.classes.length, 1);
    assert.equal(backupData.classes[0]?.name, 'XII RPL 1 Unggulan');
    assert.equal(backupData.teachers.length, 1);

    const restoreRes = await fetch(`${baseUrl}/api/admin/backup/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ backup: backupData }),
    });
    assert.equal(restoreRes.status, 200);

    // Delete teacher and class
    const delTchRes = await fetch(`${baseUrl}/api/admin/teachers/${tchJson.teacher.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookiePair, 'X-Requested-With': 'XMLHttpRequest' },
    });
    assert.equal(delTchRes.status, 200);

    const delClsRes = await fetch(`${baseUrl}/api/admin/classes/${clsJson.classroom.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookiePair, 'X-Requested-With': 'XMLHttpRequest' },
    });
    assert.equal(delClsRes.status, 200);

    // Logout clears cookie
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-Requested-With': 'XMLHttpRequest' },
    });
    assert.equal(logoutRes.status, 200);
    const clearedCookie = logoutRes.headers.get('set-cookie') ?? '';
    assert.ok(clearedCookie.includes('Max-Age=0'));

    const unknownApiRes = await fetch(`${baseUrl}/api/non-existent`);
    assert.equal(unknownApiRes.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetStoreCacheForTests();
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (prevUrl !== undefined) process.env.KV_REST_API_URL = prevUrl;
    if (prevToken !== undefined) process.env.KV_REST_API_TOKEN = prevToken;
    if (prevDataDir === undefined) delete process.env.SIAKAD_DATA_DIR;
    else process.env.SIAKAD_DATA_DIR = prevDataDir;
  }
});

test('getPersistenceMode prioritizes valid postgres URL and ignores placeholder/malformed URLs', () => {
  const prevPg = process.env.POSTGRES_URL;
  const prevKvUrl = process.env.KV_REST_API_URL;
  const prevKvTok = process.env.KV_REST_API_TOKEN;
  const prevVercel = process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    process.env.KV_REST_API_URL = 'dummy6';
    process.env.KV_REST_API_TOKEN = 'dummy6';
    process.env.POSTGRES_URL = 'not-a-valid-url';
    assert.equal(getPersistenceMode(), 'local-file');

    process.env.POSTGRES_URL = 'postgresql://user:pass@localhost:5432/siakad';
    assert.equal(getPersistenceMode(), 'postgres');
  } finally {
    if (prevPg === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPg;
    if (prevKvUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevKvUrl;
    if (prevKvTok === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevKvTok;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});
