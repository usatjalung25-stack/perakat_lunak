import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  PublicUser,
  QrAttendanceSession,
  SchoolDatabase,
  UserAccount,
} from '../src/shared/types.ts';
import { setRuntimeSessionSecret } from './auth.ts';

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
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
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
    // Fallback to OS temp dir if primary directory is read-only (e.g. serverless container)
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

export type PersistenceMode = 'redis' | 'local-file' | 'tmp-ephemeral';

export function getPersistenceMode(): PersistenceMode {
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
      primaryColor: '#1D4ED8',
      sidebarColor: '#0F2A4A',
      logoUrl: '',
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
  };
}

function normalizeDb(parsed: Partial<SchoolDatabase>): SchoolDatabase {
  const base = createInitialSeed();
  const normalized: SchoolDatabase = {
    settings: {
      ...base.settings,
      ...(parsed.settings ?? {}),
    },
    users: Array.isArray(parsed.users) && parsed.users.length > 0 ? parsed.users : base.users,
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
  };

  // Ensure legacy unclaimed admin is upgraded to ADmin28 if upgrading an older database
  const legacyAdmin = normalized.users.find(
    (u) => u.id === 'u-admin' && u.role === 'admin' && u.username === 'admin' && !u.passwordHash,
  );
  if (legacyAdmin) {
    legacyAdmin.username = INITIAL_ADMIN_USERNAME;
    legacyAdmin.nisnOrNip = INITIAL_ADMIN_USERNAME;
    legacyAdmin.passwordHash = INITIAL_ADMIN_PASSWORD_HASH;
  }

  return normalized;
}

let cachedDb: SchoolDatabase | null = null;
let sharedSecretInitialized = false;

export function resetStoreCacheForTests(): void {
  cachedDb = null;
  activeDataDir = null;
  sharedSecretInitialized = false;
}

export async function ensureStoreReady(): Promise<SchoolDatabase> {
  const redis = getRedisConfig();
  if (redis) {
    if (!sharedSecretInitialized && !(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16)) {
      try {
        const candidate = crypto.randomBytes(32).toString('hex');
        await redisCommand(redis, ['SET', REDIS_SECRET_KEY, candidate, 'NX']);
        const storedSecret = await redisCommand<string>(redis, ['GET', REDIS_SECRET_KEY]);
        if (storedSecret) {
          setRuntimeSessionSecret(storedSecret);
          sharedSecretInitialized = true;
        }
      } catch {
        // Fallback to in-memory ephemeral secret if Redis secret check fails
      }
    }

    try {
      const raw = await redisCommand<string>(redis, ['GET', REDIS_DB_KEY]);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SchoolDatabase>;
        cachedDb = normalizeDb(parsed);
        return cachedDb;
      }
      const seed = createInitialSeed();
      await redisCommand(redis, ['SET', REDIS_DB_KEY, JSON.stringify(seed)]);
      cachedDb = seed;
      return cachedDb;
    } catch {
      // Fall back to local/tmp file if Redis is temporarily unreachable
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

export async function saveDbAsync(db: SchoolDatabase): Promise<void> {
  saveDb(db);
  const redis = getRedisConfig();
  if (redis) {
    await redisCommand(redis, ['SET', REDIS_DB_KEY, JSON.stringify(db)]);
  }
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
  if (BLOCKED_UPLOAD_EXTENSIONS.has(ext)) {
    throw new Error(`Jenis berkas ${ext} tidak diizinkan demi keamanan.`);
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

  // Block embedded active scripts inside SVG uploads to prevent XSS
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
}> {
  const decoded = validateAndDecodeUpload(originalName, base64Content);
  try {
    const { uploadsDir } = ensureDirs();
    const resolved = path.resolve(uploadsDir, decoded.storedFileName);
    if (!resolved.startsWith(uploadsDir + path.sep)) {
      throw new Error('Nama file tidak valid.');
    }
    fs.writeFileSync(resolved, decoded.buffer);
  } catch (err) {
    if (!getRedisConfig()) {
      throw err;
    }
  }

  const redis = getRedisConfig();
  if (redis) {
    await redisCommand(redis, [
      'SET',
      `${REDIS_UPLOAD_PREFIX}${decoded.storedFileName}`,
      decoded.buffer.toString('base64'),
    ]);
  }

  return { storedFileName: decoded.storedFileName, safeDisplayName: decoded.safeDisplayName };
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

  const redis = getRedisConfig();
  if (redis) {
    const b64 = await redisCommand<string>(redis, ['GET', `${REDIS_UPLOAD_PREFIX}${safeName}`]);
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

// Shared 30-second QR & Sandi session storage (in-memory + Redis sync for multi-instance serverless)
const localQrSessions = new Map<string, QrAttendanceSession>();

export async function getQrSessionAsync(key: string): Promise<QrAttendanceSession | undefined> {
  const redis = getRedisConfig();
  if (redis) {
    try {
      const raw = await redisCommand<string>(redis, ['GET', `${REDIS_QR_PREFIX}${key}`]);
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
  const redis = getRedisConfig();
  if (redis) {
    await redisCommand(redis, ['SET', `${REDIS_QR_PREFIX}${key}`, JSON.stringify(session), 'EX', 60]);
  }
}

export async function deleteQrSessionAsync(key: string): Promise<void> {
  localQrSessions.delete(key);
  const redis = getRedisConfig();
  if (redis) {
    await redisCommand(redis, ['DEL', `${REDIS_QR_PREFIX}${key}`]);
  }
}
