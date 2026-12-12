import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import type {
  BrandingAssetBlob,
  PublicUser,
  QrAttendanceSession,
  SchoolDatabase,
  SchoolGeofenceSettings,
  UserAccount,
} from '../src/shared/types.ts';
import { hashPassword, isValidPasswordHash, setRuntimeSessionSecret } from './auth.ts';

// Precomputed salted scrypt hash for initial Admin (ADmin28) so no plaintext credential exists in source code.
export const INITIAL_ADMIN_USERNAME = 'ADmin28';
export const INITIAL_ADMIN_PASSWORD_HASH =
  '6dd4c0ab1c4ed2039c80412f9c37845b:74e078801bb566d585f79e84635c2f85aa898cff03e7ad9bd8fc894d8ae7391d9f51a217ad0ddc36c6efa27e5d3e17ae06d5fb15f365d61d4d87fd9a9780473c';

const REDIS_DB_KEY = 'siakad:db:v1';
const REDIS_SECRET_KEY = 'siakad:session_secret:v1';
const REDIS_QR_PREFIX = 'siakad:qr:v1:';
const REDIS_UPLOAD_PREFIX = 'siakad:upload:v1:';

const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.jsx',
  '.tsx',
  '.php',
  '.sh',
  '.bash',
  '.bat',
  '.cmd',
  '.exe',
  '.dll',
  '.msi',
  '.ps1',
  '.vbs',
  '.bat',
]);

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.txt',
  '.zip',
]);

export interface RedisRestConfig {
  url: string;
  token: string;
}

export function getRedisConfig(): RedisRestConfig | null {
  const url = (
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    ''
  ).trim();
  const token = (
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    ''
  ).trim();
  if (!url || !token || /^MY_/i.test(url) || /^MY_/i.test(token)) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return { url: url.replace(/\/+$/, ''), token };
  } catch {
    return null;
  }
}

export function getPostgresUrl(): string | null {
  const raw = (
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.NEON_DATABASE_URL ||
    process.env.SUPABASE_DB_URL ||
    ''
  ).trim();
  if (!raw || /^MY_/i.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

let pgPool: Pool | null = null;
let pgPoolUrl: string | null = null;
let pgSchemaReady = false;

function getPgPool(): Pool | null {
  const connUrl = getPostgresUrl();
  if (!connUrl) return null;
  if (pgPool && pgPoolUrl === connUrl) return pgPool;
  const needsSsl = !/localhost|127\.0\.0\.1/i.test(connUrl) && !/sslmode=disable/i.test(connUrl);
  pgPool = new Pool({
    connectionString: connUrl,
    max: 5,
    connectionTimeoutMillis: 10000,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  pgPool.on('error', (err) => {
    console.error('Postgres pool idle error:', err);
  });
  pgPoolUrl = connUrl;
  pgSchemaReady = false;
  return pgPool;
}

async function ensurePgTable(pool: Pool): Promise<void> {
  if (pgSchemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS siakad_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      expires_at BIGINT
    )
  `);
  await pool.query(`
    DO $$
    BEGIN
      REVOKE ALL ON TABLE siakad_kv FROM PUBLIC;
      ALTER TABLE siakad_kv ENABLE ROW LEVEL SECURITY;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END $$;
  `);
  pgSchemaReady = true;
}

async function pgGet(pool: Pool, key: string): Promise<string | null> {
  await ensurePgTable(pool);
  const res = await pool.query<{ value: string; expires_at: string | null }>(
    'SELECT value, expires_at FROM siakad_kv WHERE key = $1',
    [key],
  );
  const row = res.rows[0];
  if (!row) return null;
  if (row.expires_at !== null) {
    const expMs = Number(row.expires_at);
    if (Number.isFinite(expMs) && Date.now() > expMs) {
      await pool.query('DELETE FROM siakad_kv WHERE key = $1', [key]);
      return null;
    }
  }
  return row.value;
}

async function pgSet(
  pool: Pool,
  key: string,
  value: string,
  options?: { ttlSeconds?: number; nx?: boolean },
): Promise<void> {
  await ensurePgTable(pool);
  const expiresAt = options?.ttlSeconds ? Date.now() + options.ttlSeconds * 1000 : null;
  if (options?.nx) {
    await pool.query(
      'INSERT INTO siakad_kv (key, value, expires_at) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING',
      [key, value, expiresAt],
    );
    return;
  }
  await pool.query(
    `INSERT INTO siakad_kv (key, value, expires_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
    [key, value, expiresAt],
  );
}

async function pgDel(pool: Pool, key: string): Promise<void> {
  await ensurePgTable(pool);
  await pool.query('DELETE FROM siakad_kv WHERE key = $1', [key]);
}

export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.VERCEL === '1' ||
      process.env.VERCEL_ENV ||
      process.env.AWS_LAMBDA_FUNCTION_NAME,
  );
}

export function resolveDataDir(): string {
  const explicit = (process.env.SIAKAD_DATA_DIR ?? '').trim();
  if (explicit) return path.resolve(explicit);
  if (isServerlessRuntime()) {
    return path.join(os.tmpdir(), 'siakad-data');
  }
  return path.resolve(process.cwd(), 'data');
}

function getStoragePaths(): { dataDir: string; dbFile: string; uploadsDir: string } {
  const dataDir = resolveDataDir();
  return {
    dataDir,
    dbFile: path.resolve(dataDir, 'school_portal.json'),
    uploadsDir: path.resolve(dataDir, 'uploads'),
  };
}

let activeDataDir: string | null = null;

function ensureDirs(): { dataDir: string; dbFile: string; uploadsDir: string } {
  const primary = getStoragePaths();
  const candidateDir = activeDataDir ?? primary.dataDir;
  const candidateDb = path.resolve(candidateDir, 'school_portal.json');
  const candidateUploads = path.resolve(candidateDir, 'uploads');

  try {
    if (!fs.existsSync(candidateDir)) {
      fs.mkdirSync(candidateDir, { recursive: true });
    }
    if (!fs.existsSync(candidateUploads)) {
      fs.mkdirSync(candidateUploads, { recursive: true });
    }
    activeDataDir = candidateDir;
    return { dataDir: candidateDir, dbFile: candidateDb, uploadsDir: candidateUploads };
  } catch {
    const fallbackDir = path.join(os.tmpdir(), 'siakad-data');
    const fallbackDb = path.resolve(fallbackDir, 'school_portal.json');
    const fallbackUploads = path.resolve(fallbackDir, 'uploads');
    if (!fs.existsSync(fallbackDir)) {
      fs.mkdirSync(fallbackDir, { recursive: true });
    }
    if (!fs.existsSync(fallbackUploads)) {
      fs.mkdirSync(fallbackUploads, { recursive: true });
    }
    activeDataDir = fallbackDir;
    return { dataDir: fallbackDir, dbFile: fallbackDb, uploadsDir: fallbackUploads };
  }
}

export type PersistenceMode = 'postgres' | 'redis' | 'local-file' | 'tmp-ephemeral';

export function getPersistenceMode(): PersistenceMode {
  if (getPostgresUrl()) return 'postgres';
  if (getRedisConfig()) return 'redis';
  const dir = activeDataDir ?? resolveDataDir();
  if (dir.startsWith(os.tmpdir()) || isServerlessRuntime()) {
    return 'tmp-ephemeral';
  }
  return 'local-file';
}

async function redisCommand<T = unknown>(
  config: RedisRestConfig,
  command: Array<string | number>,
): Promise<T | null> {
  const res = await fetch(config.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
  });
  if (!res.ok) {
    throw new Error(`Redis REST error (${res.status})`);
  }
  const data = (await res.json()) as { result?: T; error?: string };
  if (data.error) {
    throw new Error(data.error);
  }
  return (data.result ?? null) as T | null;
}

async function cloudGet(key: string): Promise<string | null> {
  const pg = getPgPool();
  if (pg) {
    return pgGet(pg, key);
  }
  const redis = getRedisConfig();
  if (redis) {
    return redisCommand<string>(redis, ['GET', key]);
  }
  return null;
}

async function cloudSet(
  key: string,
  value: string,
  options?: { ttlSeconds?: number; nx?: boolean },
): Promise<void> {
  const pg = getPgPool();
  if (pg) {
    await pgSet(pg, key, value, options);
    return;
  }
  const redis = getRedisConfig();
  if (redis) {
    const cmd: Array<string | number> = ['SET', key, value];
    if (options?.ttlSeconds) {
      cmd.push('EX', options.ttlSeconds);
    }
    if (options?.nx) {
      cmd.push('NX');
    }
    await redisCommand(redis, cmd);
  }
}

async function cloudDel(key: string): Promise<void> {
  const pg = getPgPool();
  if (pg) {
    await pgDel(pg, key);
    return;
  }
  const redis = getRedisConfig();
  if (redis) {
    await redisCommand(redis, ['DEL', key]);
  }
}

export function hasCloudDatabase(): boolean {
  return Boolean(getPostgresUrl() || getRedisConfig());
}

export function createInitialSeed(): SchoolDatabase {
  const now = new Date();

  const users: UserAccount[] = [
    {
      id: 'u-admin',
      username: INITIAL_ADMIN_USERNAME,
      nisnOrNip: INITIAL_ADMIN_USERNAME,
      name: 'Administrator Sekolah',
      role: 'admin',
      subRole: 'Administrator Utama Portal Akademik',
      passwordHash: INITIAL_ADMIN_PASSWORD_HASH,
      active: true,
      createdAt: now.toISOString(),
    },
  ];

  return {
    settings: {
      schoolName: 'SMK Teknologi Informatika UTDI',
      academicTerm: 'Semester Gasal 2026/2027',
      portalTitle: 'SIAKAD E-Learning',
      heroHeadline: 'Portal Presensi, Perizinan & Pembelajaran Digital',
      heroDescription:
        'Sistem terpadu bergaya E-Learning untuk presensi QR & radius lokasi sekolah, pengajuan izin digital, notifikasi orang tua, pembinaan BK, serta pre-test dan pengumpulan tugas.',
      heroBackgroundUrl: '',
      heroBannerStyle: {
        fit: 'cover',
        position: 'center',
        overlayTone: 'dark',
        overlayOpacity: 70,
        height: 'normal',
      },
      footerText: '',
      pageBackgroundColor: '#F4F6F9',
      primaryColor: '#0F2A4A',
      sidebarColor: '#0F2A4A',
      logoUrl: '',
      roleThemes: {
        siswa: {
          portalLabel: 'Portal Siswa / Mahasiswa',
          welcomeTitle: 'Ruang Belajar & Presensi Siswa',
          welcomeSubtitle:
            'Masuk dengan NISN untuk presensi QR & radius sekolah, pengajuan izin, pre-test ber-timer, unggah tugas, dan pengumuman guru.',
          primaryColor: '#0F2A4A',
          sidebarColor: '#0F2A4A',
          pageBackgroundColor: '#F4F6F9',
          bannerBackgroundUrl: '',
          bannerFit: 'cover',
          bannerPosition: 'center',
          bannerOverlayTone: 'theme',
          bannerOverlayOpacity: 70,
          bannerHeight: 'normal',
        },
        guru: {
          portalLabel: 'Portal Guru, Wali Kelas & BK',
          welcomeTitle: 'Ruang Kerja Guru, Wali Kelas & Piket/BK',
          welcomeSubtitle:
            'Kelola sesi QR Code 30 detik & sandi acak, presensi kelas, persetujuan izin, catatan pembinaan BK, serta soal pre-test.',
          primaryColor: '#0F2A4A',
          sidebarColor: '#0F2A4A',
          pageBackgroundColor: '#F4F6F9',
          bannerBackgroundUrl: '',
          bannerFit: 'cover',
          bannerPosition: 'center',
          bannerOverlayTone: 'theme',
          bannerOverlayOpacity: 70,
          bannerHeight: 'normal',
        },
        orang_tua: {
          portalLabel: 'Portal Orang Tua / Wali',
          welcomeTitle: 'Pantau Kehadiran & Perizinan Putra-Putri',
          welcomeSubtitle:
            'Menerima pemberitahuan ketidakhadiran siswa secara langsung, memantau rekap kehadiran anak, dan mengajukan izin dengan lampiran surat.',
          primaryColor: '#0F2A4A',
          sidebarColor: '#0F2A4A',
          pageBackgroundColor: '#F4F6F9',
          bannerBackgroundUrl: '',
          bannerFit: 'cover',
          bannerPosition: 'center',
          bannerOverlayTone: 'theme',
          bannerOverlayOpacity: 70,
          bannerHeight: 'normal',
        },
        admin: {
          portalLabel: 'Portal Administrator',
          welcomeTitle: 'Pusat Kendali & Tata Kelola Sekolah',
          welcomeSubtitle:
            'Pengaturan lokasi realtime Google Maps & radius sekolah, kustomisasi tampilan seluruh peran, kelola akun, serta laporan bulanan.',
          primaryColor: '#0F2A4A',
          sidebarColor: '#0F2A4A',
          pageBackgroundColor: '#F4F6F9',
          bannerBackgroundUrl: '',
          bannerFit: 'cover',
          bannerPosition: 'center',
          bannerOverlayTone: 'theme',
          bannerOverlayOpacity: 70,
          bannerHeight: 'normal',
        },
      },
      latitude: -7.7872,
      longitude: 110.4085,
      radiusMeters: 150,
      strictGeofence: true,
      updatedAt: now.toISOString(),
      updatedBy: 'Sistem Portal',
    },
    users,
    classes: [],
    teachers: [],
    parents: [],
    students: [],
    schedules: [],
    attendances: [],
    leaves: [],
    counselings: [],
    notifications: [],
    announcements: [],
    tasks: [],
    submissions: [],
    passwordResetRequests: [],
  };
}

export function normalizeDb(parsed: Partial<SchoolDatabase>): SchoolDatabase {
  const base = createInitialSeed();
  const safeBrandingAssets: Record<string, BrandingAssetBlob> = {};
  if (parsed.brandingAssets && typeof parsed.brandingAssets === 'object' && !Array.isArray(parsed.brandingAssets)) {
    for (const [k, v] of Object.entries(parsed.brandingAssets)) {
      if (
        typeof k === 'string' &&
        k.length > 0 &&
        v &&
        typeof v === 'object' &&
        typeof v.mimeType === 'string' &&
        typeof v.base64 === 'string' &&
        v.base64.length > 0
      ) {
        safeBrandingAssets[path.basename(k)] = {
          mimeType: v.mimeType,
          base64: v.base64,
        };
      }
    }
  }

  const rawSettings: Partial<SchoolGeofenceSettings> =
    parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {};
  const mergedRoleThemes = {
    siswa: { ...base.settings.roleThemes?.siswa, ...(rawSettings.roleThemes?.siswa ?? {}) },
    guru: { ...base.settings.roleThemes?.guru, ...(rawSettings.roleThemes?.guru ?? {}) },
    orang_tua: { ...base.settings.roleThemes?.orang_tua, ...(rawSettings.roleThemes?.orang_tua ?? {}) },
    admin: { ...base.settings.roleThemes?.admin, ...(rawSettings.roleThemes?.admin ?? {}) },
  };

  const normalizedUsers: UserAccount[] =
    Array.isArray(parsed.users) && parsed.users.length > 0
      ? parsed.users
          .filter((u): u is UserAccount => Boolean(u && typeof u === 'object' && u.id && u.role))
          .map((u) => {
            const rawUsername = String(u.username ?? u.nisnOrNip ?? u.id).trim();
            const rawNisnOrNip = String(u.nisnOrNip ?? rawUsername).trim();
            const safeHash = isValidPasswordHash(u.passwordHash)
              ? u.passwordHash
              : hashPassword(
                  rawNisnOrNip.length >= 6 ? rawNisnOrNip : `${rawNisnOrNip || u.id}123456`,
                );
            return {
              ...u,
              username: rawUsername,
              nisnOrNip: rawNisnOrNip || rawUsername,
              name: String(u.name ?? rawUsername).trim(),
              active: u.active !== false,
              passwordHash: safeHash,
              createdAt: typeof u.createdAt === 'string' && u.createdAt ? u.createdAt : base.settings.updatedAt,
            };
          })
      : base.users;

  const normalized: SchoolDatabase = {
    settings: {
      ...base.settings,
      ...rawSettings,
      heroBannerStyle: {
        ...base.settings.heroBannerStyle,
        ...(rawSettings.heroBannerStyle ?? {}),
      },
      roleThemes: mergedRoleThemes,
    },
    ...(Object.keys(safeBrandingAssets).length > 0 ? { brandingAssets: safeBrandingAssets } : {}),
    users: normalizedUsers,
    classes: Array.isArray(parsed.classes) ? parsed.classes : [],
    students: Array.isArray(parsed.students) ? parsed.students : [],
    parents: Array.isArray(parsed.parents) ? parsed.parents : [],
    teachers: Array.isArray(parsed.teachers) ? parsed.teachers : [],
    schedules: Array.isArray(parsed.schedules) ? parsed.schedules : [],
    attendances: Array.isArray(parsed.attendances) ? parsed.attendances : [],
    leaves: Array.isArray(parsed.leaves) ? parsed.leaves : [],
    counselings: Array.isArray(parsed.counselings) ? parsed.counselings : [],
    notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
    announcements: Array.isArray(parsed.announcements) ? parsed.announcements : [],
    tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    submissions: Array.isArray(parsed.submissions) ? parsed.submissions : [],
    passwordResetRequests: Array.isArray(parsed.passwordResetRequests) ? parsed.passwordResetRequests : [],
  };

  const hasAdmin = normalized.users.some((u) => u.role === 'admin' && u.active);
  if (!hasAdmin) {
    normalized.users.unshift(base.users[0]!);
  }

  const legacyAdmin = normalized.users.find(
    (u) => u.id === 'u-admin' && u.role === 'admin' && u.username === 'admin' && !u.passwordHash,
  );
  if (legacyAdmin) {
    legacyAdmin.username = INITIAL_ADMIN_USERNAME;
    legacyAdmin.nisnOrNip = INITIAL_ADMIN_USERNAME;
    legacyAdmin.passwordHash = INITIAL_ADMIN_PASSWORD_HASH;
  }

  reconcileAuthUsers(normalized);
  return normalized;
}

export function reconcileAuthUsers(db: SchoolDatabase): void {
  const nowIso = db.settings?.updatedAt || new Date().toISOString();

  for (const u of db.users) {
    u.username = String(u.username ?? u.nisnOrNip ?? u.id).trim();
    u.nisnOrNip = String(u.nisnOrNip ?? u.username).trim() || u.username;
    u.name = String(u.name ?? u.username).trim() || u.username;
    u.active = u.active !== false;
    if (!isValidPasswordHash(u.passwordHash)) {
      const seed = u.nisnOrNip || u.username || u.id;
      u.passwordHash = hashPassword(seed.length >= 6 ? seed : `${seed}123456`);
    }
    if (!u.createdAt) {
      u.createdAt = nowIso;
    }
  }

  for (const t of db.teachers) {
    t.nip = String(t.nip ?? '').trim();
    if (!t.nip) continue;
    let usr =
      db.users.find((u) => u.id === t.userId) ??
      db.users.find(
        (u) =>
          u.role === 'guru' &&
          (u.username.trim().toLowerCase() === t.nip.toLowerCase() ||
            u.nisnOrNip.trim().toLowerCase() === t.nip.toLowerCase()),
      );
    if (!usr) {
      const userId = t.userId || `u-guru-${t.id}`;
      usr = {
        id: userId,
        username: t.nip,
        nisnOrNip: t.nip,
        name: t.nip,
        role: 'guru',
        subRole: 'Guru Mapel',
        passwordHash: hashPassword(t.nip.length >= 6 ? t.nip : `${t.nip}123456`),
        active: true,
        createdAt: nowIso,
      };
      db.users.push(usr);
    } else {
      usr.active = true;
      usr.role = 'guru';
      if (!usr.username) usr.username = t.nip;
      usr.nisnOrNip = t.nip;
      if (!isValidPasswordHash(usr.passwordHash)) {
        usr.passwordHash = hashPassword(t.nip.length >= 6 ? t.nip : `${t.nip}123456`);
      }
    }
    t.userId = usr.id;
  }

  for (const s of db.students) {
    s.nis = String(s.nis ?? '').trim();
    if (!s.nis) continue;
    let stuUser =
      db.users.find((u) => u.id === s.userId) ??
      db.users.find(
        (u) =>
          u.role === 'siswa' &&
          (u.username.trim().toLowerCase() === s.nis.toLowerCase() ||
            u.nisnOrNip.trim().toLowerCase() === s.nis.toLowerCase()),
      );
    if (!stuUser) {
      const userId = s.userId || `u-siswa-${s.nis}`;
      stuUser = {
        id: userId,
        username: s.nis,
        nisnOrNip: s.nis,
        name: s.nis,
        role: 'siswa',
        subRole: 'Siswa',
        passwordHash: hashPassword(s.nis.length >= 6 ? s.nis : `${s.nis}123456`),
        active: true,
        createdAt: nowIso,
      };
      db.users.push(stuUser);
    } else {
      stuUser.active = true;
      stuUser.role = 'siswa';
      if (!stuUser.username) stuUser.username = s.nis;
      stuUser.nisnOrNip = s.nis;
      if (!isValidPasswordHash(stuUser.passwordHash)) {
        stuUser.passwordHash = hashPassword(s.nis.length >= 6 ? s.nis : `${s.nis}123456`);
      }
    }
    s.userId = stuUser.id;
  }

  for (const p of db.parents) {
    p.childNisList = Array.from(
      new Set((p.childNisList ?? []).map((n) => String(n).trim()).filter(Boolean)),
    );
    const fallbackCode = p.childNisList[0] ? `ortu.${p.childNisList[0]}` : `ortu.${p.id}`;
    let parentUser =
      db.users.find((u) => u.id === p.userId) ??
      db.users.find(
        (u) =>
          u.role === 'orang_tua' &&
          (u.username.trim().toLowerCase() === fallbackCode.toLowerCase() ||
            u.nisnOrNip.trim().toLowerCase() === fallbackCode.toLowerCase()),
      );
    if (!parentUser) {
      const userId = p.userId || `u-ortu-${p.id}`;
      const seed = p.childNisList[0] || fallbackCode;
      parentUser = {
        id: userId,
        username: fallbackCode,
        nisnOrNip: fallbackCode,
        name: `Orang Tua ${p.childNisList[0] ?? ''}`.trim(),
        role: 'orang_tua',
        subRole: 'Orang Tua / Wali',
        passwordHash: hashPassword(seed.length >= 6 ? seed : `${seed}123456`),
        active: true,
        createdAt: nowIso,
      };
      db.users.push(parentUser);
    } else {
      parentUser.active = true;
      parentUser.role = 'orang_tua';
      if (!isValidPasswordHash(parentUser.passwordHash)) {
        const seed = p.childNisList[0] || parentUser.username;
        parentUser.passwordHash = hashPassword(seed.length >= 6 ? seed : `${seed}123456`);
      }
    }
    p.userId = parentUser.id;

    for (const childNis of p.childNisList) {
      const stu = db.students.find((st) => st.nis.toLowerCase() === childNis.toLowerCase());
      if (stu && (!stu.parentId || !db.parents.some((par) => par.id === stu.parentId))) {
        stu.parentId = p.id;
      }
    }
  }

  for (const s of db.students) {
    if (s.parentId) {
      const parent = db.parents.find((par) => par.id === s.parentId);
      if (parent && !parent.childNisList.some((c) => c.toLowerCase() === s.nis.toLowerCase())) {
        parent.childNisList.push(s.nis);
      }
    }
  }
}

let cachedDb: SchoolDatabase | null = null;
let sharedSecretInitialized = false;

export function resetStoreCacheForTests(): void {
  cachedDb = null;
  activeDataDir = null;
  sharedSecretInitialized = false;
  if (pgPool) {
    pgPool.end().catch(() => {});
    pgPool = null;
    pgPoolUrl = null;
    pgSchemaReady = false;
  }
}

export async function ensureStoreReady(): Promise<SchoolDatabase> {
  if (hasCloudDatabase()) {
    if (!sharedSecretInitialized && !(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16)) {
      try {
        const candidate = crypto.randomBytes(32).toString('hex');
        await cloudSet(REDIS_SECRET_KEY, candidate, { nx: true });
        const storedSecret = await cloudGet(REDIS_SECRET_KEY);
        if (storedSecret) {
          setRuntimeSessionSecret(storedSecret);
          sharedSecretInitialized = true;
        }
      } catch {
        // Fallback to in-memory ephemeral secret if cloud secret lookup fails
      }
    }

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const raw = await cloudGet(REDIS_DB_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<SchoolDatabase>;
          cachedDb = normalizeDb(parsed);
          return cachedDb;
        }
        const seed = createInitialSeed();
        await cloudSet(REDIS_DB_KEY, JSON.stringify(seed));
        cachedDb = seed;
        return cachedDb;
      } catch (err) {
        lastErr = err;
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    }

    if (cachedDb) {
      return cachedDb;
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error('Gagal terhubung ke database permanen.');
  } else if (!sharedSecretInitialized && !(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16)) {
    try {
      const { dataDir } = ensureDirs();
      const secretFile = path.resolve(dataDir, '.session_secret');
      let localSecret = '';
      if (fs.existsSync(secretFile)) {
        localSecret = fs.readFileSync(secretFile, 'utf8').trim();
      }
      if (localSecret.length < 32) {
        localSecret = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(secretFile, localSecret, { encoding: 'utf8', mode: 0o600 });
      }
      setRuntimeSessionSecret(localSecret);
      sharedSecretInitialized = true;
    } catch {
      // Fallback to in-memory ephemeral secret if directory is read-only
    }
  }

  return getDb();
}

export function getDb(): SchoolDatabase {
  if (cachedDb) return cachedDb;
  const { dbFile } = ensureDirs();
  if (!fs.existsSync(dbFile)) {
    const seed = createInitialSeed();
    fs.writeFileSync(dbFile, JSON.stringify(seed, null, 2), 'utf8');
    cachedDb = seed;
    return cachedDb;
  }
  const raw = fs.readFileSync(dbFile, 'utf8');
  const parsed = JSON.parse(raw) as Partial<SchoolDatabase>;
  cachedDb = normalizeDb(parsed);
  return cachedDb;
}

export function saveDb(db: SchoolDatabase): void {
  cachedDb = db;
  try {
    const { dbFile } = ensureDirs();
    const tmpFile = `${dbFile}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmpFile, dbFile);
  } catch {
    // Ignore local file write errors if running in pure remote persistence mode
  }
}

let writeQueue: Promise<void> = Promise.resolve();

export async function saveDbAsync(db: SchoolDatabase): Promise<void> {
  const runWrite = async () => {
    saveDb(db);
    if (hasCloudDatabase()) {
      const payload = JSON.stringify(db);
      try {
        await cloudSet(REDIS_DB_KEY, payload);
      } catch {
        await new Promise((r) => setTimeout(r, 150));
        await cloudSet(REDIS_DB_KEY, payload);
      }
    }
  };
  const next = writeQueue.then(runWrite, runWrite);
  writeQueue = next.catch(() => {});
  await next;
}

export function toPublicUser(db: SchoolDatabase, user: UserAccount): PublicUser {
  const base: PublicUser = {
    id: user.id,
    username: user.username,
    nisnOrNip: user.nisnOrNip,
    name: user.name,
    role: user.role,
    subRole: user.subRole,
  };
  if (user.role === 'siswa') {
    const stu = db.students.find((s) => s.userId === user.id);
    const cls = stu ? db.classes.find((c) => c.id === stu.classId) : undefined;
    base.classId = stu?.classId;
    base.className = cls?.name;
  }
  if (user.role === 'orang_tua') {
    const parent = db.parents.find((p) => p.userId === user.id);
    base.childNisList = parent?.childNisList ?? [];
  }
  return base;
}

export function validateAndDecodeUpload(
  originalName: string,
  base64Content: string,
): {
  storedFileName: string;
  safeDisplayName: string;
  buffer: Buffer;
} {
  const safeBase =
    path.basename(originalName).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'lampiran.bin';
  const ext = path.extname(safeBase).toLowerCase();
  if (BLOCKED_UPLOAD_EXTENSIONS.has(ext) || !ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    throw new Error(`Jenis berkas ${ext || '(tanpa ekstensi)'} tidak diizinkan demi keamanan.`);
  }

  const storedFileName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeBase}`;
  const cleanedBase64 = base64Content.includes(',') ? (base64Content.split(',')[1] ?? '') : base64Content;
  const buf = Buffer.from(cleanedBase64, 'base64');
  if (buf.length === 0) {
    throw new Error('Berkas kosong atau tidak valid.');
  }
  if (buf.length > 2 * 1024 * 1024) {
    throw new Error('Ukuran file maksimal 2 MB.');
  }

  if (ext === '.svg') {
    const svgText = buf.toString('utf8');
    if (/<script[\s>]|on[a-z]+\s*=|javascript:/i.test(svgText)) {
      throw new Error('File SVG tidak boleh mengandung skrip atau event handler.');
    }
  }

  return { storedFileName, safeDisplayName: safeBase, buffer: buf };
}

export function saveSafeUploadFile(originalName: string, base64Content: string): {
  storedFileName: string;
  safeDisplayName: string;
} {
  const { uploadsDir } = ensureDirs();
  const decoded = validateAndDecodeUpload(originalName, base64Content);
  const resolved = path.resolve(uploadsDir, decoded.storedFileName);
  if (!resolved.startsWith(uploadsDir + path.sep)) {
    throw new Error('Nama file tidak valid.');
  }
  fs.writeFileSync(resolved, decoded.buffer);
  return { storedFileName: decoded.storedFileName, safeDisplayName: decoded.safeDisplayName };
}

export async function saveSafeUploadFileAsync(
  originalName: string,
  base64Content: string,
): Promise<{
  storedFileName: string;
  safeDisplayName: string;
  mimeType: string;
  base64: string;
}> {
  const decoded = validateAndDecodeUpload(originalName, base64Content);
  const encodedBase64 = decoded.buffer.toString('base64');
  const mimeType = inferMimeFromFilename(decoded.storedFileName);
  try {
    const { uploadsDir } = ensureDirs();
    const resolved = path.resolve(uploadsDir, decoded.storedFileName);
    if (!resolved.startsWith(uploadsDir + path.sep)) {
      throw new Error('Nama file tidak valid.');
    }
    fs.writeFileSync(resolved, decoded.buffer);
  } catch (err) {
    if (!hasCloudDatabase()) {
      throw err;
    }
  }

  if (hasCloudDatabase()) {
    await cloudSet(
      `${REDIS_UPLOAD_PREFIX}${decoded.storedFileName}`,
      encodedBase64,
    );
  }

  return {
    storedFileName: decoded.storedFileName,
    safeDisplayName: decoded.safeDisplayName,
    mimeType,
    base64: encodedBase64,
  };
}

export function pruneUnusedBrandingAssets(db: SchoolDatabase): void {
  if (!db.brandingAssets) return;
  const activeNames = new Set<string>();
  const addUrl = (url?: string) => {
    if (!url) return;
    if (url.startsWith('/api/public/logo/') || url.startsWith('/api/public/background/')) {
      activeNames.add(path.basename(url));
    }
  };
  addUrl(db.settings.logoUrl);
  addUrl(db.settings.heroBackgroundUrl);
  if (db.settings.roleThemes) {
    for (const theme of Object.values(db.settings.roleThemes)) {
      addUrl(theme?.bannerBackgroundUrl);
    }
  }
  const pruned: Record<string, BrandingAssetBlob> = {};
  for (const [k, v] of Object.entries(db.brandingAssets)) {
    if (activeNames.has(k) && v?.base64) {
      pruned[k] = v;
    }
  }
  if (Object.keys(pruned).length > 0) {
    db.brandingAssets = pruned;
  } else {
    delete db.brandingAssets;
  }
}

export async function restoreBrandingAssetsToUploadsAsync(db: SchoolDatabase): Promise<void> {
  if (!db.brandingAssets) return;
  for (const [rawName, asset] of Object.entries(db.brandingAssets)) {
    const safeName = path.basename(rawName);
    if (!safeName || !asset?.base64) continue;
    const cleaned = asset.base64.includes(',') ? (asset.base64.split(',')[1] ?? '') : asset.base64;
    if (!cleaned) continue;
    try {
      const { uploadsDir } = ensureDirs();
      const resolved = path.resolve(uploadsDir, safeName);
      if (resolved.startsWith(uploadsDir + path.sep)) {
        fs.writeFileSync(resolved, Buffer.from(cleaned, 'base64'));
      }
    } catch {
      // Ignore disk errors if running with remote store only
    }
    if (hasCloudDatabase()) {
      try {
        await cloudSet(`${REDIS_UPLOAD_PREFIX}${safeName}`, cleaned);
      } catch {
        // Embedded asset remains available in db.brandingAssets fallback
      }
    }
  }
}

export function resolveSafeUploadPath(storedFileName: string): string | null {
  const { uploadsDir } = ensureDirs();
  const safeName = path.basename(storedFileName);
  const resolved = path.resolve(uploadsDir, safeName);
  if (!resolved.startsWith(uploadsDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
}

export async function readSafeUploadBufferAsync(storedFileName: string): Promise<Buffer | null> {
  const safeName = path.basename(storedFileName);
  const localPath = resolveSafeUploadPath(safeName);
  if (localPath) {
    return fs.readFileSync(localPath);
  }

  if (hasCloudDatabase()) {
    const b64 = await cloudGet(`${REDIS_UPLOAD_PREFIX}${safeName}`);
    if (b64) {
      return Buffer.from(b64, 'base64');
    }
  }
  return null;
}

export function inferMimeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.txt') return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

const localQrSessions = new Map<string, QrAttendanceSession>();

export async function getQrSessionAsync(key: string): Promise<QrAttendanceSession | undefined> {
  if (hasCloudDatabase()) {
    try {
      const raw = await cloudGet(`${REDIS_QR_PREFIX}${key}`);
      if (raw) {
        const parsed = JSON.parse(raw) as QrAttendanceSession;
        localQrSessions.set(key, parsed);
        return parsed;
      }
      return undefined;
    } catch {
      // Fallback to in-memory map
    }
  }
  return localQrSessions.get(key);
}

export async function setQrSessionAsync(key: string, session: QrAttendanceSession): Promise<void> {
  localQrSessions.set(key, session);
  if (hasCloudDatabase()) {
    await cloudSet(`${REDIS_QR_PREFIX}${key}`, JSON.stringify(session), { ttlSeconds: 60 });
  }
}

export async function deleteQrSessionAsync(key: string): Promise<void> {
  localQrSessions.delete(key);
  if (hasCloudDatabase()) {
    await cloudDel(`${REDIS_QR_PREFIX}${key}`);
  }
}
