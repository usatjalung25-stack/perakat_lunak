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
  assert.throws(() => validateAndDecodeUpload('unknown.xyz', validPng), /tidak diizinkan/);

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

    // Bearer-only /api/auth/session works even if cookies are blocked by an iframe
    const bearerSessionRes = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Authorization: `Bearer ${loginJson.token}` },
    });
    assert.equal(bearerSessionRes.status, 200);
    const bearerSessionJson = (await bearerSessionRes.json()) as {
      authenticated: boolean;
      user: { username: string };
    };
    assert.equal(bearerSessionJson.authenticated, true);
    assert.equal(bearerSessionJson.user.username, 'ADmin28');

    // Admin can customize hero background image, page background color, hero description, footerText, and per-role themes
    const svgBg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>').toString(
      'base64',
    );
    const appRes = await fetch(`${baseUrl}/api/admin/settings/appearance`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginJson.token}`,
      },
      body: JSON.stringify({
        heroDescription: 'Deskripsi Latar Kustom',
        pageBackgroundColor: '#EEF2FF',
        footerText: 'Portal Resmi SMK Uji Coba',
        heroBgName: 'campus-custom.svg',
        heroBgBase64: `data:image/svg+xml;base64,${svgBg}`,
        heroBannerStyle: {
          fit: 'contain',
          position: 'top',
          overlayTone: 'theme',
          overlayOpacity: 55,
          height: 'tall',
        },
        roleThemes: {
          guru: {
            portalLabel: 'Portal Pendidik Kustom',
            welcomeTitle: 'Selamat Mengajar Bapak/Ibu',
            welcomeSubtitle: 'Kelola presensi & tugas dengan mudah.',
            primaryColor: '#0F766E',
            sidebarColor: '#134E4A',
            pageBackgroundColor: '#F0FDFA',
            bannerFit: 'contain',
            bannerPosition: 'bottom',
            bannerOverlayTone: 'theme',
            bannerOverlayOpacity: 60,
            bannerHeight: 'compact',
          },
          orang_tua: {
            portalLabel: 'Portal Wali Murid',
            welcomeTitle: 'Pantau Kehadiran Ananda',
            welcomeSubtitle: 'Laporan harian langsung dari sekolah.',
            primaryColor: '#7C3AED',
            sidebarColor: '#4C1D95',
            pageBackgroundColor: '#F5F3FF',
          },
        },
        roleBannerTarget: 'guru',
        roleBannerName: 'guru-banner.svg',
        roleBannerBase64: `data:image/svg+xml;base64,${svgBg}`,
      }),
    });
    assert.equal(appRes.status, 200);
    const appJson = (await appRes.json()) as {
      branding: {
        heroDescription: string;
        pageBackgroundColor: string;
        heroBackgroundUrl: string;
        heroBannerStyle?: { fit?: string; position?: string; overlayTone?: string; overlayOpacity?: number; height?: string };
        footerText?: string;
        roleThemes?: Record<string, {
          portalLabel?: string;
          welcomeTitle?: string;
          primaryColor?: string;
          bannerBackgroundUrl?: string;
          bannerFit?: string;
          bannerPosition?: string;
          bannerOverlayTone?: string;
          bannerOverlayOpacity?: number;
          bannerHeight?: string;
        }>;
      };
    };
    assert.equal(appJson.branding.heroDescription, 'Deskripsi Latar Kustom');
    assert.equal(appJson.branding.pageBackgroundColor, '#EEF2FF');
    assert.equal(appJson.branding.footerText, 'Portal Resmi SMK Uji Coba');
    assert.equal(appJson.branding.heroBannerStyle?.fit, 'contain');
    assert.equal(appJson.branding.heroBannerStyle?.position, 'top');
    assert.equal(appJson.branding.heroBannerStyle?.overlayTone, 'theme');
    assert.equal(appJson.branding.heroBannerStyle?.overlayOpacity, 55);
    assert.equal(appJson.branding.heroBannerStyle?.height, 'tall');
    assert.ok(appJson.branding.heroBackgroundUrl.startsWith('/api/public/background/'));
    assert.equal(appJson.branding.roleThemes?.guru?.portalLabel, 'Portal Pendidik Kustom');
    assert.equal(appJson.branding.roleThemes?.guru?.welcomeTitle, 'Selamat Mengajar Bapak/Ibu');
    assert.equal(appJson.branding.roleThemes?.guru?.primaryColor, '#0F766E');
    assert.equal(appJson.branding.roleThemes?.guru?.bannerFit, 'contain');
    assert.equal(appJson.branding.roleThemes?.guru?.bannerPosition, 'bottom');
    assert.equal(appJson.branding.roleThemes?.guru?.bannerOverlayTone, 'theme');
    assert.equal(appJson.branding.roleThemes?.guru?.bannerOverlayOpacity, 60);
    assert.equal(appJson.branding.roleThemes?.guru?.bannerHeight, 'compact');
    assert.ok(appJson.branding.roleThemes?.guru?.bannerBackgroundUrl?.startsWith('/api/public/background/'));
    assert.equal(appJson.branding.roleThemes?.orang_tua?.portalLabel, 'Portal Wali Murid');
    assert.equal(appJson.branding.roleThemes?.orang_tua?.primaryColor, '#7C3AED');

    const bgImgRes = await fetch(`${baseUrl}${appJson.branding.heroBackgroundUrl}`);
    assert.equal(bgImgRes.status, 200);
    assert.ok((bgImgRes.headers.get('content-type') ?? '').includes('image/svg+xml'));

    const guruBannerRes = await fetch(`${baseUrl}${appJson.branding.roleThemes!.guru!.bannerBackgroundUrl!}`);
    assert.equal(guruBannerRes.status, 200);
    assert.ok((guruBannerRes.headers.get('content-type') ?? '').includes('image/svg+xml'));

    const publicBrandingRes = await fetch(`${baseUrl}/api/branding`);
    assert.equal(publicBrandingRes.status, 200);
    const publicBrandingJson = (await publicBrandingRes.json()) as {
      branding: { footerText?: string; roleThemes?: Record<string, { portalLabel?: string }> };
    };
    assert.equal(publicBrandingJson.branding.footerText, 'Portal Resmi SMK Uji Coba');
    assert.equal(publicBrandingJson.branding.roleThemes?.guru?.portalLabel, 'Portal Pendidik Kustom');
    assert.equal(publicBrandingJson.branding.roleThemes?.orang_tua?.portalLabel, 'Portal Wali Murid');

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

test('Security hardening: RBAC, private leave attachments, parent notifications, forgot-password, and check-in time evaluation', async () => {
  const prevDataDir = process.env.SIAKAD_DATA_DIR;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevToken = process.env.KV_REST_API_TOKEN;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-sec-test-'));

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
    // 1. Admin login & seed Class, Teacher, Schedule, Student + Parent
    const admLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
    });
    const { token: adminToken } = (await admLogin.json()) as { token: string };
    const adminHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

    const clsRes = await fetch(`${baseUrl}/api/admin/classes`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ name: 'XI TJKT 1' }),
    });
    const { classroom } = (await clsRes.json()) as { classroom: { id: string } };

    const tchRes = await fetch(`${baseUrl}/api/admin/teachers`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ nip: '19910202', name: '<b>Rina</b> Guru', password: 'password123', isHomeroom: true, isPicketOrBk: true }),
    });
    const { teacher } = (await tchRes.json()) as { teacher: { id: string; name: string } };
    assert.equal(teacher.name, 'Rina Guru'); // XSS tag stripped on server

    const schRes = await fetch(`${baseUrl}/api/admin/schedules`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({
        classId: classroom.id,
        teacherId: teacher.id,
        subject: 'Jaringan Dasar',
        dayOfWeek: 'Senin',
        timeSlot: '00:01 - 23:59',
        room: 'Lab 2',
      }),
    });
    const { schedule } = (await schRes.json()) as { schedule: { id: string } };

    await fetch(`${baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({
        nis: '20269901',
        name: 'Andi Siswa',
        classId: classroom.id,
        password: 'password123',
        parentName: 'Ibu Andi',
        parentUsername: 'wali.andi',
        parentPassword: 'password123',
      }),
    });

    // 2. Student login & RBAC verification (cannot open teacher/admin endpoints)
    const stuLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '20269901', password: 'password123' }),
    });
    const { token: stuToken } = (await stuLogin.json()) as { token: string };
    const stuHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${stuToken}` };

    const stuToTeacher = await fetch(`${baseUrl}/api/teacher/dashboard`, { headers: stuHdr });
    assert.equal(stuToTeacher.status, 403);
    const stuToAdmin = await fetch(`${baseUrl}/api/admin/dashboard`, { headers: stuHdr });
    assert.equal(stuToAdmin.status, 403);

    // 3. Leave attachment uploaded as .png is private — cannot be read via public logo/background endpoints!
    const fakePng = Buffer.from('private-surat-dokter').toString('base64');
    const leaveRes = await fetch(`${baseUrl}/api/student/leaves`, {
      method: 'POST',
      headers: stuHdr,
      body: JSON.stringify({
        category: 'Sakit',
        durationDays: 3,
        reason: '<script>xss()</script>Demam tinggi butuh istirahat',
        attachmentName: 'surat_dokter.png',
        attachmentBase64: `data:image/png;base64,${fakePng}`,
      }),
    });
    assert.equal(leaveRes.status, 200);
    const { leave } = (await leaveRes.json()) as { leave: { id: string; attachmentPath: string; reason: string } };
    assert.equal(leave.reason, 'Demam tinggi butuh istirahat');
    assert.ok(leave.attachmentPath);

    // Public endpoints MUST reject access to leave attachment
    const pubLogoLeak = await fetch(`${baseUrl}/api/public/logo/${leave.attachmentPath}`);
    assert.equal(pubLogoLeak.status, 403);
    const pubBgLeak = await fetch(`${baseUrl}/api/public/background/${leave.attachmentPath}`);
    assert.equal(pubBgLeak.status, 403);
    // Unauthenticated private upload route rejects
    const anonUploadRes = await fetch(`${baseUrl}/api/uploads/${leave.attachmentPath}`);
    assert.equal(anonUploadRes.status, 401);

    // Duplicate identical leave within 60s returns 409
    const dupLeaveRes = await fetch(`${baseUrl}/api/student/leaves`, {
      method: 'POST',
      headers: stuHdr,
      body: JSON.stringify({
        category: 'Sakit',
        durationDays: 3,
        reason: 'Demam tinggi butuh istirahat',
        attachmentName: 'surat_dokter.png',
        attachmentBase64: `data:image/png;base64,${fakePng}`,
      }),
    });
    assert.equal(dupLeaveRes.status, 409);

    // 4. Parent receives notification from student leave submission
    const parLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'wali.andi', password: 'password123' }),
    });
    const { token: parToken } = (await parLogin.json()) as { token: string };
    const parDash = await fetch(`${baseUrl}/api/parent/dashboard`, {
      headers: { Authorization: `Bearer ${parToken}` },
    });
    const parJson = (await parDash.json()) as { notifications: Array<{ title: string }> };
    assert.ok(parJson.notifications.some((n) => n.title.includes('Pengajuan Sakit Anak')));

    // 5. Teacher opens 30s QR and student checks in (checks radius + server schedule time)
    const tchLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '19910202', password: 'password123' }),
    });
    const { token: tchToken } = (await tchLogin.json()) as { token: string };
    const qrOpenRes = await fetch(`${baseUrl}/api/teacher/qr-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tchToken}` },
      body: JSON.stringify({ scheduleId: schedule.id }),
    });
    const { session } = (await qrOpenRes.json()) as { session: { code: string } };

    const checkinRes = await fetch(`${baseUrl}/api/student/attendance/checkin`, {
      method: 'POST',
      headers: stuHdr,
      body: JSON.stringify({
        scheduleId: schedule.id,
        latitude: -7.7872,
        longitude: 110.4085,
        qrOrCode: session.code,
      }),
    });
    assert.equal(checkinRes.status, 200);
    const checkinJson = (await checkinRes.json()) as { serverTime: string; distanceMeters: number };
    assert.match(checkinJson.serverTime, /^\d{2}:\d{2}$/);
    assert.equal(checkinJson.distanceMeters, 0);

    // 6. Forgot password flow creates request on Admin dashboard and marks Selesai after reset
    const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '20269901', roleHint: 'Siswa', note: 'Lupa sandi baru' }),
    });
    assert.equal(forgotRes.status, 200);

    const admDash = await fetch(`${baseUrl}/api/admin/dashboard`, { headers: adminHdr });
    const admDashJson = (await admDash.json()) as {
      users: Array<{ id: string; username: string }>;
      passwordResetRequests: Array<{ identifier: string; status: string }>;
    };
    assert.ok(
      admDashJson.passwordResetRequests.some((r) => r.identifier === '20269901' && r.status === 'Menunggu'),
    );

    const stuUserObj = admDashJson.users.find((u) => u.username === '20269901')!;
    const resetRes = await fetch(`${baseUrl}/api/admin/users/${stuUserObj.id}/reset-password`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ newPassword: 'newpassword123' }),
    });
    assert.equal(resetRes.status, 200);

    const admDashAfter = await fetch(`${baseUrl}/api/admin/dashboard`, { headers: adminHdr });
    const admDashAfterJson = (await admDashAfter.json()) as {
      persistenceMode: string;
      teachers: Array<{ id: string; nip: string; subjects?: string[] }>;
      passwordResetRequests: Array<{ identifier: string; status: string }>;
    };
    assert.equal(admDashAfterJson.persistenceMode, 'tmp-ephemeral');
    assert.ok(admDashAfterJson.teachers.some((t) => t.nip === '19910202' && t.subjects?.includes('Jaringan Dasar')));
    assert.ok(
      admDashAfterJson.passwordResetRequests.some((r) => r.identifier === '20269901' && r.status === 'Selesai'),
    );

    // 7. Teacher dashboard returns teachers directory (no passwordHash) and students with parentName
    const tchDashRes = await fetch(`${baseUrl}/api/teacher/dashboard`, {
      headers: { Authorization: `Bearer ${tchToken}` },
    });
    assert.equal(tchDashRes.status, 200);
    const tchDashJson = (await tchDashRes.json()) as {
      teachers: Array<{ nip: string; name: string; subjects: string[]; passwordHash?: string }>;
      students: Array<{ nis: string; parentName: string }>;
    };
    assert.equal(tchDashJson.teachers.length, 1);
    assert.equal(tchDashJson.teachers[0]?.nip, '19910202');
    assert.equal(tchDashJson.teachers[0]?.passwordHash, undefined);
    assert.ok(tchDashJson.teachers[0]?.subjects.includes('Jaringan Dasar'));
    assert.equal(tchDashJson.students[0]?.parentName, 'Ibu Andi');

    // 8. Simulate server restart / cold-start cache reset -> all teacher, student, schedule, and attendance data remains permanent
    resetStoreCacheForTests();
    const reloadedDb = await ensureStoreReady();
    assert.equal(reloadedDb.teachers.length, 1);
    assert.equal(reloadedDb.students.length, 1);
    assert.equal(reloadedDb.schedules.length, 1);
    assert.equal(reloadedDb.attendances.length, 1);

    // 9. POST /api/admin/sync-firestore forbids non-admin and hydrates cloud records for admin
    const stuSyncDenied = await fetch(`${baseUrl}/api/admin/sync-firestore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuToken}` },
      body: JSON.stringify({ classes: [{ id: 'cls-bad', name: 'Hacked' }] }),
    });
    assert.equal(stuSyncDenied.status, 403);

    const adminSyncOk = await fetch(`${baseUrl}/api/admin/sync-firestore`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({
        settings: { schoolName: 'SMK Cloud Sync', primaryColor: '#1E3A8A' },
        classes: [{ id: 'cls-cloud-1', name: 'XII TKJ 2', homeroomTeacherId: '' }],
        teachers: [{ id: 't-cloud-1', userId: 'u-cloud-t1', nip: '19990011', name: 'Bu Cloud', subRole: 'Guru Mapel', isHomeroom: true, isPicketOrBk: false }],
      }),
    });
    assert.equal(adminSyncOk.status, 200);
    const adminSyncJson = (await adminSyncOk.json()) as { ok: boolean; counts: { classes: number; teachers: number } };
    assert.equal(adminSyncJson.ok, true);
    assert.equal(adminSyncJson.counts.classes, 2);
    assert.equal(adminSyncJson.counts.teachers, 2);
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

test('Multiple created teachers and students can log in concurrently by code, spaced code, or full name', async () => {
  const prevDataDir = process.env.SIAKAD_DATA_DIR;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevToken = process.env.KV_REST_API_TOKEN;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-multi-login-'));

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
    const admRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
    });
    const { token: adminToken } = (await admRes.json()) as { token: string };
    const adminHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

    const clsRes = await fetch(`${baseUrl}/api/admin/classes`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ name: 'XII RPL 2' }),
    });
    const { classroom } = (await clsRes.json()) as { classroom: { id: string } };

    // Create 2 teachers (including spaced NIP & mixed case code)
    await fetch(`${baseUrl}/api/admin/teachers`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ nip: '19880412 201503 1 001', name: 'Dewi Sartika, S.Pd.', password: 'guru1pass' }),
    });
    await fetch(`${baseUrl}/api/admin/teachers`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ nip: 'GR-2026', name: 'Ahmad Fauzi', password: 'guru2pass' }),
    });

    // Create 2 students with identical name to verify name+password disambiguation
    await fetch(`${baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ nis: 'MHS-001', name: 'Siti Aminah', classId: classroom.id, password: 'siswa1pass' }),
    });
    await fetch(`${baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ nis: 'MHS-002', name: 'Siti Aminah', classId: classroom.id, password: 'siswa2pass' }),
    });

    // Teacher 1 logs in without spaces in NIP and with trailing whitespace on password
    const t1Login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '198804122015031001', password: 'guru1pass ' }),
    });
    assert.equal(t1Login.status, 200);
    const t1Data = (await t1Login.json()) as { token: string; user: { name: string; role: string } };
    assert.equal(t1Data.user.role, 'guru');
    assert.equal(t1Data.user.name, 'Dewi Sartika, S.Pd.');

    // Teacher 2 logs in by full name (case-insensitive)
    const t2Login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ahmad fauzi', password: 'guru2pass' }),
    });
    assert.equal(t2Login.status, 200);
    const t2Data = (await t2Login.json()) as { token: string; user: { username: string; role: string } };
    assert.equal(t2Data.user.username, 'GR-2026');

    // Both students log in concurrently — Student 1 by lowercase code, Student 2 by full name + password
    const s1Login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'mhs-001', password: 'siswa1pass' }),
    });
    assert.equal(s1Login.status, 200);
    const s1Data = (await s1Login.json()) as { token: string; user: { username: string } };
    assert.equal(s1Data.user.username, 'MHS-001');

    const s2Login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'siti aminah', password: 'siswa2pass' }),
    });
    assert.equal(s2Login.status, 200);
    const s2Data = (await s2Login.json()) as { token: string; user: { username: string } };
    assert.equal(s2Data.user.username, 'MHS-002');

    // Wrong password still rejected
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'Siti Aminah', password: 'wrongpassword' }),
    });
    assert.equal(badLogin.status, 401);

    // Concurrent dashboard access works simultaneously for all 4 sessions
    const [t1Dash, t2Dash, s1Dash, s2Dash] = await Promise.all([
      fetch(`${baseUrl}/api/teacher/dashboard`, { headers: { Authorization: `Bearer ${t1Data.token}` } }),
      fetch(`${baseUrl}/api/teacher/dashboard`, { headers: { Authorization: `Bearer ${t2Data.token}` } }),
      fetch(`${baseUrl}/api/student/dashboard`, { headers: { Authorization: `Bearer ${s1Data.token}` } }),
      fetch(`${baseUrl}/api/student/dashboard`, { headers: { Authorization: `Bearer ${s2Data.token}` } }),
    ]);
    assert.equal(t1Dash.status, 200);
    assert.equal(t2Dash.status, 200);
    assert.equal(s1Dash.status, 200);
    assert.equal(s2Dash.status, 200);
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

test('Multi-role appearance customization, portable JSON database export/restore with brandingAssets, and student update sanitization', async () => {
  const prevDataDir = process.env.SIAKAD_DATA_DIR;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevToken = process.env.KV_REST_API_TOKEN;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-branding-backup-test-'));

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
    const admRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
    });
    const { token: adminToken } = (await admRes.json()) as { token: string };
    const adminHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

    const logoBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');
    const guruBannerBytes = Buffer.from('fake-guru-png-bytes');
    const siswaBannerBytes = Buffer.from('fake-siswa-png-bytes');

    const appUpdateRes = await fetch(`${baseUrl}/api/admin/settings/appearance`, {
      method: 'PUT',
      headers: adminHdr,
      body: JSON.stringify({
        portalTitle: 'Portal SMA Nusantara',
        schoolName: 'SMA Nusantara',
        heroHeadline: 'Selamat Datang',
        heroDescription: '',
        primaryColor: '#1D4ED8',
        sidebarColor: '#111827',
        logoName: 'crest.svg',
        logoBase64: `data:image/svg+xml;base64,${logoBytes.toString('base64')}`,
        roleThemes: {
          guru: { portalLabel: 'Portal Pendidik', primaryColor: '#047857' },
          siswa: { portalLabel: 'Portal Pelajar', primaryColor: '#7C3AED' },
          orang_tua: { portalLabel: 'Portal Wali Murid', bannerBackgroundUrl: 'none' },
          admin: { portalLabel: 'Portal Tata Kelola' },
        },
        roleBannerUploads: {
          guru: { name: 'guru-bg.png', base64: `data:image/png;base64,${guruBannerBytes.toString('base64')}` },
          siswa: { name: 'siswa-bg.png', base64: `data:image/png;base64,${siswaBannerBytes.toString('base64')}` },
        },
      }),
    });
    assert.equal(appUpdateRes.status, 200);
    const appJson = (await appUpdateRes.json()) as {
      branding: {
        portalTitle: string;
        heroDescription: string;
        logoUrl: string;
        roleThemes?: Record<string, { bannerBackgroundUrl?: string; primaryColor?: string }>;
      };
    };
    assert.equal(appJson.branding.portalTitle, 'Portal SMA Nusantara');
    assert.equal(appJson.branding.heroDescription, '');
    assert.ok(appJson.branding.logoUrl.startsWith('/api/public/logo/'));
    assert.ok(appJson.branding.roleThemes?.guru?.bannerBackgroundUrl?.startsWith('/api/public/background/'));
    assert.ok(appJson.branding.roleThemes?.siswa?.bannerBackgroundUrl?.startsWith('/api/public/background/'));
    assert.equal(appJson.branding.roleThemes?.orang_tua?.bannerBackgroundUrl, 'none');

    // Create class & student, then test sanitized PUT /api/admin/students/:nis
    const clsRes = await fetch(`${baseUrl}/api/admin/classes`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ name: 'X IPA 1' }),
    });
    const { classroom } = (await clsRes.json()) as { classroom: { id: string } };

    await fetch(`${baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({
        nis: '20268801',
        name: 'Dina Awal',
        classId: classroom.id,
        password: 'password123',
        parentName: 'Bapak Dina',
        parentUsername: 'wali.dina',
        parentPassword: 'password123',
      }),
    });

    const editStuRes = await fetch(`${baseUrl}/api/admin/students/20268801`, {
      method: 'PUT',
      headers: adminHdr,
      body: JSON.stringify({
        name: '<img src=x onerror=alert(1)>Dina Kartika',
        classId: classroom.id,
        parentName: '<script>x()</script>Ibu Kartika',
      }),
    });
    assert.equal(editStuRes.status, 200);

    // Export complete portable JSON database
    const backupRes = await fetch(`${baseUrl}/api/admin/backup`, { headers: adminHdr });
    assert.equal(backupRes.status, 200);
    const backupJson = (await backupRes.json()) as {
      brandingAssets?: Record<string, { mimeType: string; base64: string }>;
      users: Array<{ nisnOrNip: string; name: string }>;
    };
    assert.ok(backupJson.brandingAssets && Object.keys(backupJson.brandingAssets).length >= 3);
    const editedStudentUser = backupJson.users.find((u) => u.nisnOrNip === '20268801');
    assert.equal(editedStudentUser?.name, 'Dina Kartika');

    // Simulate switching to a brand-new server/container where uploads dir is empty
    const uploadsDir = path.join(tempDir, 'uploads');
    fs.rmSync(uploadsDir, { recursive: true, force: true });

    // Overwrite settings to defaults first, then restore from JSON backup
    await fetch(`${baseUrl}/api/admin/settings/appearance`, {
      method: 'PUT',
      headers: adminHdr,
      body: JSON.stringify({ portalTitle: 'Sementara', resetLogo: true }),
    });

    const restoreRes = await fetch(`${baseUrl}/api/admin/backup/restore`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ backup: backupJson }),
    });
    assert.equal(restoreRes.status, 200);
    const restoreJson = (await restoreRes.json()) as {
      ok: boolean;
      branding: { portalTitle: string; logoUrl: string; roleThemes?: Record<string, { bannerBackgroundUrl?: string }> };
    };
    assert.equal(restoreJson.ok, true);
    assert.equal(restoreJson.branding.portalTitle, 'Portal SMA Nusantara');

    // Logo & role banners must still resolve cleanly from embedded brandingAssets!
    const pubLogoRes = await fetch(`${baseUrl}${restoreJson.branding.logoUrl}`);
    assert.equal(pubLogoRes.status, 200);
    assert.equal(await pubLogoRes.text(), logoBytes.toString());

    const guruBgUrl = restoreJson.branding.roleThemes?.guru?.bannerBackgroundUrl ?? '';
    const pubGuruBgRes = await fetch(`${baseUrl}${guruBgUrl}`);
    assert.equal(pubGuruBgRes.status, 200);
    assert.deepEqual(Buffer.from(await pubGuruBgRes.arrayBuffer()), guruBannerBytes);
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

test('Full laptop JSON database restore onto a fresh empty server preserves all appearance assets and enables error-free login for Admin, Guru, Siswa, and Orang Tua', async () => {
  const prevDataDir = process.env.SIAKAD_DATA_DIR;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevToken = process.env.KV_REST_API_TOKEN;
  const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-laptop-src-'));
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-laptop-dst-'));

  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;

  // Phase 1: Configure full appearance, logo, hero, role banners, class, teacher, schedule, student & parent on Server A
  process.env.SIAKAD_DATA_DIR = sourceDir;
  resetStoreCacheForTests();
  const appA = createApiApp();
  const serverA = appA.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => serverA.once('listening', resolve));
  const baseUrlA = `http://127.0.0.1:${(serverA.address() as AddressInfo).port}`;

  let exportedBackupText = '';
  const logoBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><rect width="12" height="12"/></svg>');
  const heroBytes = Buffer.from('custom-hero-background-bytes');
  const guruBannerBytes = Buffer.from('custom-guru-banner-bytes');
  const ortuBannerBytes = Buffer.from('custom-ortu-banner-bytes');

  try {
    const admLoginA = await fetch(`${baseUrlA}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
    });
    const { token: tokenA } = (await admLoginA.json()) as { token: string };
    const hdrA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };

    const appSaveA = await fetch(`${baseUrlA}/api/admin/settings/appearance`, {
      method: 'PUT',
      headers: hdrA,
      body: JSON.stringify({
        schoolName: 'SMK Negeri Harapan Bangsa',
        portalTitle: 'Portal Harapan Bangsa',
        heroHeadline: 'Selamat Datang di Portal Sekolah',
        heroDescription: 'Terhubung langsung ke database.',
        primaryColor: '#1E40AF',
        sidebarColor: '#0F172A',
        pageBackgroundColor: '#F8FAFC',
        logoName: 'logo-sekolah.svg',
        logoBase64: `data:image/svg+xml;base64,${logoBytes.toString('base64')}`,
        heroBgName: 'hero-kampus.png',
        heroBgBase64: `data:image/png;base64,${heroBytes.toString('base64')}`,
        roleThemes: {
          guru: { portalLabel: 'Portal Pendidik', primaryColor: '#047857', sidebarColor: '#064E3B' },
          siswa: { portalLabel: 'Portal Pelajar', primaryColor: '#4338CA' },
          orang_tua: { portalLabel: 'Portal Wali Murid', primaryColor: '#6D28D9' },
          admin: { portalLabel: 'Kendali Admin', primaryColor: '#B91C1C' },
        },
        roleBannerUploads: {
          guru: { name: 'guru-banner.png', base64: `data:image/png;base64,${guruBannerBytes.toString('base64')}` },
          orang_tua: { name: 'ortu-banner.png', base64: `data:image/png;base64,${ortuBannerBytes.toString('base64')}` },
        },
      }),
    });
    assert.equal(appSaveA.status, 200);

    const clsRes = await fetch(`${baseUrlA}/api/admin/classes`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({ name: 'X-1' }),
    });
    const { classroom } = (await clsRes.json()) as { classroom: { id: string } };

    const tchRes = await fetch(`${baseUrlA}/api/admin/teachers`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        nip: '19950101',
        name: 'Pak Budi, S.Pd.',
        password: 'gurupass',
        isHomeroom: true,
        isPicketOrBk: true,
      }),
    });
    const { teacher } = (await tchRes.json()) as { teacher: { id: string } };

    const schRes = await fetch(`${baseUrlA}/api/admin/schedules`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        classId: classroom.id,
        teacherId: teacher.id,
        subject: 'Matematika',
        dayOfWeek: 'Senin',
        timeSlot: '07:30 - 09:00',
        room: 'Ruang 101',
      }),
    });
    assert.equal(schRes.status, 200);

    const stuRes = await fetch(`${baseUrlA}/api/admin/students`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        nis: '2026001',
        name: 'Andi Pratama',
        classId: classroom.id,
        password: 'siswapass',
        parentName: 'Ibu Sari',
        parentUsername: 'ortu.andi',
        parentPassword: 'ortupass',
      }),
    });
    assert.equal(stuRes.status, 200);

    const backupRes = await fetch(`${baseUrlA}/api/admin/backup`, { headers: hdrA });
    assert.equal(backupRes.status, 200);
    exportedBackupText = await backupRes.text();
  } finally {
    await new Promise<void>((resolve) => serverA.close(() => resolve()));
    resetStoreCacheForTests();
  }

  // Phase 2: Boot Server B on brand-new empty directory, import JSON file, and test all 4 roles + appearance
  process.env.SIAKAD_DATA_DIR = targetDir;
  resetStoreCacheForTests();
  const appB = createApiApp();
  const serverB = appB.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => serverB.once('listening', resolve));
  const baseUrlB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;

  try {
    const admLoginB = await fetch(`${baseUrlB}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
    });
    const { token: tokenB } = (await admLoginB.json()) as { token: string };

    const importedObj = JSON.parse(exportedBackupText) as Record<string, unknown>;
    const restoreRes = await fetch(`${baseUrlB}/api/admin/backup/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ backup: importedObj }),
    });
    assert.equal(restoreRes.status, 200);
    const restoreJson = (await restoreRes.json()) as {
      ok: boolean;
      token?: string;
      counts: { classes: number; teachers: number; students: number; parents: number; schedules: number };
      branding: {
        schoolName: string;
        portalTitle: string;
        primaryColor: string;
        logoUrl: string;
        heroBackgroundUrl: string;
        roleThemes?: Record<string, { portalLabel?: string; primaryColor?: string; bannerBackgroundUrl?: string }>;
      };
    };
    assert.equal(restoreJson.ok, true);
    assert.ok(restoreJson.token);
    assert.equal(restoreJson.counts.classes, 1);
    assert.equal(restoreJson.counts.teachers, 1);
    assert.equal(restoreJson.counts.students, 1);
    assert.equal(restoreJson.counts.parents, 1);
    assert.equal(restoreJson.counts.schedules, 1);

    // Branding matches imported DB 100%
    const pubBrandRes = await fetch(`${baseUrlB}/api/branding`);
    assert.equal(pubBrandRes.status, 200);
    const { branding } = (await pubBrandRes.json()) as typeof restoreJson;
    assert.equal(branding.schoolName, 'SMK Negeri Harapan Bangsa');
    assert.equal(branding.portalTitle, 'Portal Harapan Bangsa');
    assert.equal(branding.primaryColor, '#1E40AF');
    assert.equal(branding.roleThemes?.guru?.portalLabel, 'Portal Pendidik');
    assert.equal(branding.roleThemes?.guru?.primaryColor, '#047857');
    assert.equal(branding.roleThemes?.orang_tua?.portalLabel, 'Portal Wali Murid');
    assert.equal(branding.roleThemes?.admin?.primaryColor, '#B91C1C');

    // Logo, hero background, and per-role banners all serve exact binary bytes from restored DB
    const logoFetch = await fetch(`${baseUrlB}${branding.logoUrl}`);
    assert.equal(logoFetch.status, 200);
    assert.equal(await logoFetch.text(), logoBytes.toString('utf8'));

    const heroFetch = await fetch(`${baseUrlB}${branding.heroBackgroundUrl}`);
    assert.equal(heroFetch.status, 200);
    assert.deepEqual(Buffer.from(await heroFetch.arrayBuffer()), heroBytes);

    const guruFetch = await fetch(`${baseUrlB}${branding.roleThemes!.guru!.bannerBackgroundUrl!}`);
    assert.equal(guruFetch.status, 200);
    assert.deepEqual(Buffer.from(await guruFetch.arrayBuffer()), guruBannerBytes);

    const ortuFetch = await fetch(`${baseUrlB}${branding.roleThemes!.orang_tua!.bannerBackgroundUrl!}`);
    assert.equal(ortuFetch.status, 200);
    assert.deepEqual(Buffer.from(await ortuFetch.arrayBuffer()), ortuBannerBytes);

    // All 4 roles log in cleanly without error and read restored classes, schedules & student-parent links
    const [admReLogin, guruLogin, siswaLogin, ortuLogin] = await Promise.all([
      fetch(`${baseUrlB}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
      }),
      fetch(`${baseUrlB}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '19950101', password: 'gurupass' }),
      }),
      fetch(`${baseUrlB}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '2026001', password: 'siswapass' }),
      }),
      fetch(`${baseUrlB}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'ortu.andi', password: 'ortupass' }),
      }),
    ]);

    assert.equal(admReLogin.status, 200);
    assert.equal(guruLogin.status, 200);
    assert.equal(siswaLogin.status, 200);
    assert.equal(ortuLogin.status, 200);

    const guruAuth = (await guruLogin.json()) as { token: string };
    const siswaAuth = (await siswaLogin.json()) as { token: string };
    const ortuAuth = (await ortuLogin.json()) as { token: string };

    const [guruDashRes, siswaDashRes, ortuDashRes] = await Promise.all([
      fetch(`${baseUrlB}/api/teacher/dashboard`, { headers: { Authorization: `Bearer ${guruAuth.token}` } }),
      fetch(`${baseUrlB}/api/student/dashboard`, { headers: { Authorization: `Bearer ${siswaAuth.token}` } }),
      fetch(`${baseUrlB}/api/parent/dashboard`, { headers: { Authorization: `Bearer ${ortuAuth.token}` } }),
    ]);

    assert.equal(guruDashRes.status, 200);
    assert.equal(siswaDashRes.status, 200);
    assert.equal(ortuDashRes.status, 200);

    const guruDash = (await guruDashRes.json()) as { schedules: Array<{ subject: string }>; classes: Array<{ name: string }> };
    const siswaDash = (await siswaDashRes.json()) as { schedules: Array<{ subject: string }>; student: { className: string } };
    const ortuDash = (await ortuDashRes.json()) as { children: Array<{ name: string; className: string }> };

    assert.ok(guruDash.schedules.some((s) => s.subject === 'Matematika'));
    assert.ok(guruDash.classes.some((c) => c.name === 'X-1'));
    assert.equal(siswaDash.student.className, 'X-1');
    assert.ok(siswaDash.schedules.some((s) => s.subject === 'Matematika'));
    assert.equal(ortuDash.children[0]?.name, 'Andi Pratama');
    assert.equal(ortuDash.children[0]?.className, 'X-1');
  } finally {
    await new Promise<void>((resolve) => serverB.close(() => resolve()));
    resetStoreCacheForTests();
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.rmSync(targetDir, { recursive: true, force: true });
    if (prevUrl !== undefined) process.env.KV_REST_API_URL = prevUrl;
    if (prevToken !== undefined) process.env.KV_REST_API_TOKEN = prevToken;
    if (prevDataDir === undefined) delete process.env.SIAKAD_DATA_DIR;
    else process.env.SIAKAD_DATA_DIR = prevDataDir;
  }
});

test('E2E: Admin Firestore sync preserves custom credentials, parent links, and clears failed login locks across devices', async () => {
  const prevDataDir = process.env.SIAKAD_DATA_DIR;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevToken = process.env.KV_REST_API_TOKEN;
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;

  const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-sync-src-'));
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siakad-sync-dst-'));
  let cloudBundlePayload: Record<string, unknown> = {};

  // 1. Source server: Admin creates class, teacher, student (25541), and parent with custom passwords
  process.env.SIAKAD_DATA_DIR = sourceDir;
  resetStoreCacheForTests();
  const appA = createApiApp();
  const serverA = appA.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => serverA.once('listening', resolve));
  const addrA = serverA.address() as AddressInfo;
  const baseUrlA = `http://127.0.0.1:${addrA.port}`;

  try {
    const loginA = await fetch(`${baseUrlA}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
    });
    const { token: tokenA } = (await loginA.json()) as { token: string };

    const clsRes = await fetch(`${baseUrlA}/api/admin/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ name: 'XI-A' }),
    });
    const { classroom } = (await clsRes.json()) as { classroom: { id: string } };

    const tRes = await fetch(`${baseUrlA}/api/admin/teachers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        nip: '19970505',
        name: 'Guru Matematika',
        password: 'SandiGuruRahasia99',
        isHomeroom: true,
        isPicketOrBk: false,
      }),
    });
    assert.equal(tRes.status, 200);

    const sRes = await fetch(`${baseUrlA}/api/admin/students`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        nis: '25541',
        name: 'CELSI',
        classId: classroom.id,
        password: 'CelsiCustomPass77',
        parentName: 'Ibu Celsi',
        parentUsername: 'wali.celsi',
        parentPassword: 'OrtuCustomPass88',
      }),
    });
    assert.equal(sRes.status, 200);

    const [dashRes, bundleRes] = await Promise.all([
      fetch(`${baseUrlA}/api/admin/dashboard`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrlA}/api/admin/cloud-bundle`, { headers: { Authorization: `Bearer ${tokenA}` } }),
    ]);
    assert.equal(dashRes.status, 200);
    assert.equal(bundleRes.status, 200);
    const dash = (await dashRes.json()) as {
      settings: Record<string, unknown>;
      classes: unknown[];
      teachers: unknown[];
      students: unknown[];
      schedules: unknown[];
      announcements: unknown[];
      tasks: unknown[];
      attendances: unknown[];
    };
    const bundle = (await bundleRes.json()) as { users: unknown[]; parents: unknown[] };
    cloudBundlePayload = {
      settings: dash.settings,
      users: bundle.users,
      parents: bundle.parents,
      classes: dash.classes,
      teachers: dash.teachers,
      students: dash.students,
      schedules: dash.schedules,
      announcements: dash.announcements,
      tasks: dash.tasks,
      attendances: dash.attendances,
    };
  } finally {
    await new Promise<void>((resolve) => serverA.close(() => resolve()));
  }

  // 2. Fresh target server: simulate someone hitting login lock BEFORE sync, then Admin runs sync-firestore
  process.env.SIAKAD_DATA_DIR = targetDir;
  resetStoreCacheForTests();
  const appB = createApiApp();
  const serverB = appB.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => serverB.once('listening', resolve));
  const addrB = serverB.address() as AddressInfo;
  const baseUrlB = `http://127.0.0.1:${addrB.port}`;

  try {
    // Trigger 8 failed attempts for '25541' before sync to confirm sync clears login lock
    for (let i = 0; i < 8; i += 1) {
      await fetch(`${baseUrlB}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '25541', password: 'wrong' }),
      });
    }
    const lockedRes = await fetch(`${baseUrlB}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '25541', password: 'CelsiCustomPass77' }),
    });
    assert.equal(lockedRes.status, 429);

    const loginB = await fetch(`${baseUrlB}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'ADmin28', password: '281099' }),
    });
    const { token: tokenB } = (await loginB.json()) as { token: string };

    const syncRes = await fetch(`${baseUrlB}/api/admin/sync-firestore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify(cloudBundlePayload),
    });
    assert.equal(syncRes.status, 200);

    // Now Guru, Siswa (25541), and Orang Tua (wali.celsi) all log in with their CUSTOM passwords immediately
    const [guruLogin, siswaLogin, ortuLogin] = await Promise.all([
      fetch(`${baseUrlB}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '19970505', password: 'SandiGuruRahasia99' }),
      }),
      fetch(`${baseUrlB}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '25541', password: 'CelsiCustomPass77' }),
      }),
      fetch(`${baseUrlB}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'wali.celsi', password: 'OrtuCustomPass88' }),
      }),
    ]);

    assert.equal(guruLogin.status, 200);
    assert.equal(siswaLogin.status, 200);
    assert.equal(ortuLogin.status, 200);

    const guruAuth = (await guruLogin.json()) as { token: string };
    const siswaAuth = (await siswaLogin.json()) as { token: string };
    const ortuAuth = (await ortuLogin.json()) as { token: string };

    const [guruDash, siswaDash, ortuDash] = await Promise.all([
      fetch(`${baseUrlB}/api/teacher/dashboard`, { headers: { Authorization: `Bearer ${guruAuth.token}` } }),
      fetch(`${baseUrlB}/api/student/dashboard`, { headers: { Authorization: `Bearer ${siswaAuth.token}` } }),
      fetch(`${baseUrlB}/api/parent/dashboard`, { headers: { Authorization: `Bearer ${ortuAuth.token}` } }),
    ]);

    assert.equal(guruDash.status, 200);
    assert.equal(siswaDash.status, 200);
    assert.equal(ortuDash.status, 200);

    const ortuJson = (await ortuDash.json()) as { children: Array<{ nis: string; name: string }> };
    assert.equal(ortuJson.children[0]?.nis, '25541');
    assert.equal(ortuJson.children[0]?.name, 'CELSI');
  } finally {
    await new Promise<void>((resolve) => serverB.close(() => resolve()));
    resetStoreCacheForTests();
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.rmSync(targetDir, { recursive: true, force: true });
    if (prevUrl !== undefined) process.env.KV_REST_API_URL = prevUrl;
    if (prevToken !== undefined) process.env.KV_REST_API_TOKEN = prevToken;
    if (prevDataDir === undefined) delete process.env.SIAKAD_DATA_DIR;
    else process.env.SIAKAD_DATA_DIR = prevDataDir;
  }
});


