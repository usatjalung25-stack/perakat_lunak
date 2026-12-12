import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  clearSessionCookie,
  hashPassword,
  isValidPasswordHash,
  LoginRateLimiter,
  parseCookieValue,
  requireAuth,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  signSessionToken,
  verifyConstantTimeSecret,
  verifyPassword,
  verifySessionToken,
  type AuthenticatedRequest,
} from './auth.ts';
import {
  deleteQrSessionAsync,
  ensureStoreReady,
  getDb,
  getPersistenceMode,
  getQrSessionAsync,
  inferMimeFromFilename,
  isServerlessRuntime,
  normalizeDb,
  pruneUnusedBrandingAssets,
  readSafeUploadBufferAsync,
  reconcileAuthUsers,
  restoreBrandingAssetsToUploadsAsync,
  saveDbAsync,
  saveSafeUploadFileAsync,
  setQrSessionAsync,
  toPublicUser,
} from './store.ts';
import { generatePretestFromMaterial } from './gemini.ts';
import {
  buildQrPayload,
  canTeacherEditAttendance,
  checkAttendanceScheduleTime,
  checkSchoolRadius,
  computeClassRecap,
  computeStudentAttendanceSummary,
  countMonthlyAlpa,
  formatSchoolYmd,
  generateRandomAccessCode,
  gradePretest,
  isAssignmentLate,
  isHexColor,
  isValidCoordinate,
  parseQrPayload,
  QR_ROTATION_INTERVAL_MS,
  sanitizePlainText,
  validateLeaveSubmission,
  verifyQrOrCodeInput,
} from '../src/shared/domain.ts';
import type {
  AnnouncementCategory,
  AnnouncementItem,
  AttendanceStatus,
  BannerPhotoStyle,
  LearningTask,
  LeaveCategory,
  ParentRecord,
  PasswordResetRequest,
  PortalBranding,
  PretestQuestion,
  QrAttendanceSession,
  RolePortalTheme,
  ScheduleItem,
  SchoolDatabase,
  StudentRecord,
  TaskSubmission,
  UserRole,
} from '../src/shared/types.ts';

const QR_SIGNING_SECRET = crypto.randomBytes(32);
const loginRateLimiter = new LoginRateLimiter();
const forgotPasswordRateLimiter = new LoginRateLimiter();
const passwordChangeLimiter = new LoginRateLimiter();

function getSchoolTimeZone(): string {
  const configuredTz = (process.env.SCHOOL_TIMEZONE ?? '').trim();
  return configuredTz || 'Asia/Jakarta';
}

function getSchoolTodayYmd(now: Date = new Date()): string {
  return formatSchoolYmd(now, getSchoolTimeZone());
}

function findParentsForStudent(db: SchoolDatabase, student: StudentRecord): ParentRecord[] {
  const seenUserIds = new Set<string>();
  const matched: ParentRecord[] = [];
  for (const parent of db.parents) {
    if (parent.id === student.parentId || parent.childNisList.includes(student.nis)) {
      if (seenUserIds.has(parent.userId)) continue;
      const parentAccount = db.users.find(
        (u) => u.id === parent.userId && u.role === 'orang_tua' && u.active,
      );
      if (parentAccount) {
        seenUserIds.add(parent.userId);
        matched.push(parent);
      }
    }
  }
  return matched;
}

function makeQrSessionKey(scheduleId: string, date: string): string {
  return `${scheduleId}:${date}`;
}

async function createFreshQrSession(
  scheduleId: string,
  date: string,
  nowMs: number = Date.now(),
): Promise<QrAttendanceSession> {
  const code = generateRandomAccessCode(6);
  const sig = crypto
    .createHmac('sha256', QR_SIGNING_SECRET)
    .update(`${scheduleId}:${date}:${code}:${nowMs}`)
    .digest('hex')
    .slice(0, 12);
  const session: QrAttendanceSession = {
    scheduleId,
    date,
    code,
    qrPayload: buildQrPayload(scheduleId, date, code, sig),
    issuedAt: nowMs,
    expiresAt: nowMs + QR_ROTATION_INTERVAL_MS,
  };
  await setQrSessionAsync(makeQrSessionKey(scheduleId, date), session);
  return session;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

const ALL_PORTAL_ROLES: readonly UserRole[] = ['siswa', 'guru', 'orang_tua', 'admin'];

function sanitizeBannerPhotoStyle(
  incoming: unknown,
  existing?: BannerPhotoStyle,
): BannerPhotoStyle {
  const base: BannerPhotoStyle = {
    fit: existing?.fit === 'contain' ? 'contain' : 'cover',
    position: existing?.position ?? 'center',
    overlayTone: existing?.overlayTone ?? 'dark',
    overlayOpacity:
      typeof existing?.overlayOpacity === 'number' && Number.isFinite(existing.overlayOpacity)
        ? Math.max(0, Math.min(90, Math.round(existing.overlayOpacity)))
        : 70,
    height: existing?.height ?? 'normal',
  };
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return base;
  }
  const obj = incoming as Record<string, unknown>;
  if (obj.fit === 'cover' || obj.fit === 'contain') {
    base.fit = obj.fit;
  }
  if (
    obj.position === 'center' ||
    obj.position === 'top' ||
    obj.position === 'bottom' ||
    obj.position === 'left' ||
    obj.position === 'right'
  ) {
    base.position = obj.position;
  }
  if (
    obj.overlayTone === 'theme' ||
    obj.overlayTone === 'dark' ||
    obj.overlayTone === 'light' ||
    obj.overlayTone === 'none'
  ) {
    base.overlayTone = obj.overlayTone;
  }
  if (typeof obj.overlayOpacity === 'number' && Number.isFinite(obj.overlayOpacity)) {
    base.overlayOpacity = Math.max(0, Math.min(90, Math.round(obj.overlayOpacity)));
  }
  if (obj.height === 'compact' || obj.height === 'normal' || obj.height === 'tall') {
    base.height = obj.height;
  }
  return base;
}

function sanitizeRoleThemesInput(
  incoming: unknown,
  existing: PortalBranding['roleThemes'],
): { value: Partial<Record<UserRole, Partial<RolePortalTheme>>>; error?: string } {
  const result: Partial<Record<UserRole, Partial<RolePortalTheme>>> = {
    siswa: { ...(existing?.siswa ?? {}) },
    guru: { ...(existing?.guru ?? {}) },
    orang_tua: { ...(existing?.orang_tua ?? {}) },
    admin: { ...(existing?.admin ?? {}) },
  };
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return { value: result };
  }
  const obj = incoming as Record<string, unknown>;
  for (const role of ALL_PORTAL_ROLES) {
    const rawRole = obj[role];
    if (!rawRole || typeof rawRole !== 'object' || Array.isArray(rawRole)) continue;
    const item = rawRole as Record<string, unknown>;
    const cur = { ...(result[role] ?? {}) };
    if (typeof item.portalLabel === 'string') {
      cur.portalLabel = sanitizePlainText(item.portalLabel, 80);
    }
    if (typeof item.welcomeTitle === 'string') {
      cur.welcomeTitle = sanitizePlainText(item.welcomeTitle, 140);
    }
    if (typeof item.welcomeSubtitle === 'string') {
      cur.welcomeSubtitle = sanitizePlainText(item.welcomeSubtitle, 320);
    }
    for (const [colorField, label] of [
      ['primaryColor', 'Warna utama'],
      ['sidebarColor', 'Warna sidebar'],
      ['pageBackgroundColor', 'Warna latar halaman'],
    ] as const) {
      const val = item[colorField];
      if (typeof val === 'string' && val.trim()) {
        if (!isHexColor(val)) {
          return {
            value: result,
            error: `${label} untuk peran ${role} harus format hex valid (misal #1D4ED8).`,
          };
        }
        cur[colorField] = val.trim().toUpperCase();
      }
    }
    if (typeof item.bannerBackgroundUrl === 'string') {
      const bg = item.bannerBackgroundUrl.trim();
      if (bg === '' || bg === 'none' || bg.startsWith('/api/public/background/')) {
        cur.bannerBackgroundUrl = bg.slice(0, 500);
      }
    }
    if (item.bannerFit === 'cover' || item.bannerFit === 'contain') {
      cur.bannerFit = item.bannerFit;
    }
    if (
      item.bannerPosition === 'center' ||
      item.bannerPosition === 'top' ||
      item.bannerPosition === 'bottom' ||
      item.bannerPosition === 'left' ||
      item.bannerPosition === 'right'
    ) {
      cur.bannerPosition = item.bannerPosition;
    }
    if (
      item.bannerOverlayTone === 'theme' ||
      item.bannerOverlayTone === 'dark' ||
      item.bannerOverlayTone === 'light' ||
      item.bannerOverlayTone === 'none'
    ) {
      cur.bannerOverlayTone = item.bannerOverlayTone;
    }
    if (typeof item.bannerOverlayOpacity === 'number' && Number.isFinite(item.bannerOverlayOpacity)) {
      cur.bannerOverlayOpacity = Math.max(0, Math.min(90, Math.round(item.bannerOverlayOpacity)));
    }
    if (item.bannerHeight === 'compact' || item.bannerHeight === 'normal' || item.bannerHeight === 'tall') {
      cur.bannerHeight = item.bannerHeight;
    }
    result[role] = cur;
  }
  return { value: result };
}

function pickPublicBranding(settings: PortalBranding): PortalBranding {
  return {
    schoolName: settings.schoolName,
    academicTerm: settings.academicTerm,
    portalTitle: settings.portalTitle || 'SIAKAD E-Learning',
    heroHeadline: settings.heroHeadline || 'Portal Presensi, Perizinan & Pembelajaran Digital',
    heroDescription:
      settings.heroDescription !== undefined
        ? settings.heroDescription
        : 'Sistem terpadu bergaya E-Learning untuk presensi QR & radius lokasi sekolah, pengajuan izin digital, notifikasi orang tua, pembinaan BK, serta pre-test dan pengumpulan tugas.',
    heroBackgroundUrl: settings.heroBackgroundUrl ?? '',
    heroBannerStyle: settings.heroBannerStyle,
    footerText: settings.footerText ?? '',
    pageBackgroundColor: settings.pageBackgroundColor || '#F4F6F9',
    primaryColor: settings.primaryColor || '#0F2A4A',
    sidebarColor: settings.sidebarColor || '#0F2A4A',
    logoUrl: settings.logoUrl || '',
    roleThemes: settings.roleThemes,
  };
}

function asyncHandler(
  fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32mb' }));

  // Baseline security headers (preserve iframe embed compatibility for AI Studio Preview)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (req.path.startsWith('/api/') && !req.path.startsWith('/api/public/')) {
      res.setHeader('Cache-Control', 'no-store, private');
    }
    next();
  });

  // Ensure persistent/cloud store & runtime secret are ready for every API request
  app.use('/api', asyncHandler(async (_req, res, next) => {
    try {
      await ensureStoreReady();
      next();
    } catch (err) {
      console.error('Store initialization error:', err);
      if (res.headersSent) return;
      res.status(503).json({
        error: 'Koneksi ke database permanen sedang bermasalah. Silakan coba lagi sesaat.',
      });
    }
  }));

  // Public health check endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      persistence: getPersistenceMode(),
      vercel: isServerlessRuntime(),
    });
  });

  // Public portal branding & logo
  app.get('/api/branding', (_req, res) => {
    const db = getDb();
    res.json({ branding: pickPublicBranding(db.settings) });
  });

  app.get('/api/public/logo/:filename', asyncHandler(async (req, res) => {
    const requested = path.basename(String(req.params.filename || ''));
    if (!/\.(png|jpe?g|webp|svg)$/i.test(requested)) {
      res.status(400).json({ error: 'Format logo tidak diizinkan.' });
      return;
    }
    const db = getDb();
    if (db.settings.logoUrl !== `/api/public/logo/${requested}`) {
      res.status(403).json({ error: 'Akses ditolak: berkas bukan logo portal aktif.' });
      return;
    }
    let buf = await readSafeUploadBufferAsync(requested);
    const embedded = db.brandingAssets?.[requested];
    if (!buf && embedded?.base64) {
      buf = Buffer.from(embedded.base64, 'base64');
    }
    if (!buf) {
      res.status(404).json({ error: 'Logo tidak ditemukan.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.setHeader('Content-Type', embedded?.mimeType || inferMimeFromFilename(requested));
    res.send(buf);
  }));

  app.get('/api/public/background/:filename', asyncHandler(async (req, res) => {
    const requested = path.basename(String(req.params.filename || ''));
    if (!/\.(png|jpe?g|webp|svg)$/i.test(requested)) {
      res.status(400).json({ error: 'Format gambar latar belakang tidak diizinkan.' });
      return;
    }
    const db = getDb();
    const bgPath = `/api/public/background/${requested}`;
    const usedByRole = ALL_PORTAL_ROLES.some(
      (role) => db.settings.roleThemes?.[role]?.bannerBackgroundUrl === bgPath,
    );
    if (db.settings.heroBackgroundUrl !== bgPath && !usedByRole) {
      res.status(403).json({ error: 'Akses ditolak: berkas bukan latar belakang portal aktif.' });
      return;
    }
    let buf = await readSafeUploadBufferAsync(requested);
    const embedded = db.brandingAssets?.[requested];
    if (!buf && embedded?.base64) {
      buf = Buffer.from(embedded.base64, 'base64');
    }
    if (!buf) {
      res.status(404).json({ error: 'Gambar latar belakang tidak ditemukan.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.setHeader('Content-Type', embedded?.mimeType || inferMimeFromFilename(requested));
    res.send(buf);
  }));

  // Health & Admin configuration status
  app.get('/api/auth/admin-status', (_req, res) => {
    const db = getDb();
    const adminUser = db.users.find((u) => u.role === 'admin');
    const envPasscode = (process.env.ADMIN_PASSCODE ?? '').trim();
    res.json({
      envConfigured: envPasscode.length > 0,
      claimed: Boolean(adminUser && adminUser.passwordHash.length > 0) || envPasscode.length > 0,
      ...pickPublicBranding(db.settings),
    });
  });

  // Legacy first-run claim route locked down once Admin account is configured
  app.post('/api/auth/claim-admin', (_req, res) => {
    res.status(403).json({
      error: 'Aktivasi awal dinonaktifkan. Silakan masuk menggunakan akun Administrator terdaftar.',
    });
  });

  // Unified Login (NISN / NIP / Username / Full Name + Password) with brute-force rate limiting
  app.post('/api/auth/login', (req, res) => {
    const { identifier, password } = req.body as { identifier?: string; password?: string };
    if (
      typeof identifier !== 'string' ||
      typeof password !== 'string' ||
      !identifier.trim() ||
      !password ||
      identifier.length > 200 ||
      password.length > 200
    ) {
      res.status(400).json({ error: 'NISN / NIP / Nama / ID Pengguna dan kata sandi wajib diisi.' });
      return;
    }

    const cleanId = identifier.trim().replace(/\s+/g, ' ');
    const lowerId = cleanId.toLowerCase();
    const compactLowerId = cleanId.replace(/\s+/g, '').toLowerCase();
    const rateKey = `${req.ip || 'unknown'}:${lowerId}`;
    const limitStatus = loginRateLimiter.isBlocked(rateKey);
    if (limitStatus.blocked) {
      res.setHeader('Retry-After', String(limitStatus.retryAfterSeconds));
      res.status(429).json({
        error: `Terlalu banyak percobaan masuk yang gagal. Coba lagi dalam ${Math.ceil(limitStatus.retryAfterSeconds / 60)} menit.`,
      });
      return;
    }

    const db = getDb();
    const idCandidates = db.users.filter((u) => {
      if (!u.active) return false;
      const nipTrimmed = u.nisnOrNip.trim().toLowerCase();
      const userTrimmed = u.username.trim().toLowerCase();
      const nipCompact = u.nisnOrNip.replace(/\s+/g, '').toLowerCase();
      const userCompact = u.username.replace(/\s+/g, '').toLowerCase();
      return (
        nipTrimmed === lowerId ||
        userTrimmed === lowerId ||
        (compactLowerId.length > 0 && (nipCompact === compactLowerId || userCompact === compactLowerId))
      );
    });

    const nameCandidates =
      idCandidates.length > 0
        ? []
        : db.users.filter(
            (u) => u.active && u.name.trim().replace(/\s+/g, ' ').toLowerCase() === lowerId,
          );

    const candidates = idCandidates.length > 0 ? idCandidates : nameCandidates;

    if (candidates.length === 0) {
      loginRateLimiter.recordFailure(rateKey);
      res.status(401).json({ error: 'ID Pengguna atau kata sandi salah.' });
      return;
    }

    const trimmedPassword = password.trim();
    const envPasscode = (process.env.ADMIN_PASSCODE ?? '').trim();

    const matchesCandidate = (candidate: (typeof candidates)[number]): boolean => {
      if (candidate.role === 'admin') {
        if (envPasscode.length > 0) {
          return (
            verifyConstantTimeSecret(password, envPasscode) ||
            (trimmedPassword.length > 0 &&
              trimmedPassword !== password &&
              verifyConstantTimeSecret(trimmedPassword, envPasscode))
          );
        }
        if (candidate.passwordHash) {
          return (
            verifyPassword(password, candidate.passwordHash) ||
            (trimmedPassword.length > 0 &&
              trimmedPassword !== password &&
              verifyPassword(trimmedPassword, candidate.passwordHash))
          );
        }
        return false;
      }
      return (
        verifyPassword(password, candidate.passwordHash) ||
        (trimmedPassword.length > 0 &&
          trimmedPassword !== password &&
          verifyPassword(trimmedPassword, candidate.passwordHash))
      );
    };

    const user = candidates.find(matchesCandidate);

    if (!user) {
      loginRateLimiter.recordFailure(rateKey);
      res.status(401).json({ error: 'ID Pengguna atau kata sandi salah.' });
      return;
    }

    loginRateLimiter.clear(rateKey);
    const token = signSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });

    setSessionCookie(req, res, token);
    res.json({ token, user: toPublicUser(db, user) });
  });

  // Logout (clears HttpOnly session cookie)
  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Silent session check for browser refresh persistence (returns 200 to avoid console 401 noise)
  app.get('/api/auth/session', (req, res) => {
    const header = req.headers.authorization;
    let token: string | null = null;
    if (header && header.startsWith('Bearer ')) {
      token = header.slice('Bearer '.length).trim();
    } else {
      token = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
    }

    if (!token) {
      res.json({ authenticated: false, user: null });
      return;
    }

    const payload = verifySessionToken(token);
    if (!payload) {
      clearSessionCookie(req, res);
      res.json({ authenticated: false, user: null });
      return;
    }

    const db = getDb();
    const user = db.users.find((u) => u.id === payload.userId && u.active);
    if (!user) {
      clearSessionCookie(req, res);
      res.json({ authenticated: false, user: null });
      return;
    }

    const freshToken = signSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    setSessionCookie(req, res, freshToken);
    res.json({ authenticated: true, token: freshToken, user: toPublicUser(db, user) });
  });

  // Current user profile
  app.get('/api/auth/me', requireAuth(), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = db.users.find((u) => u.id === req.authUser!.userId && u.active);
    if (!user) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }
    res.json({ user: toPublicUser(db, user) });
  });

  // Forgot password request (rate-limited, forwarded to school Administrator, no account enumeration)
  app.post('/api/auth/forgot-password', asyncHandler(async (req, res) => {
    const { identifier, roleHint, note } = (req.body ?? {}) as {
      identifier?: string;
      roleHint?: string;
      note?: string;
    };

    const cleanId = sanitizePlainText(identifier, 64);
    if (cleanId.length < 2) {
      res.status(400).json({ error: 'Masukkan NISN, NIP, atau ID Pengguna yang valid.' });
      return;
    }

    const rateKey = `forgot:${req.ip || 'unknown'}:${cleanId.toLowerCase()}`;
    const limitStatus = forgotPasswordRateLimiter.isBlocked(rateKey);
    if (limitStatus.blocked) {
      res.setHeader('Retry-After', String(limitStatus.retryAfterSeconds));
      res.status(429).json({
        error: `Terlalu banyak permintaan reset sandi. Coba lagi dalam ${Math.ceil(limitStatus.retryAfterSeconds / 60)} menit.`,
      });
      return;
    }

    forgotPasswordRateLimiter.recordFailure(rateKey);

    const db = getDb();
    const nowIso = new Date().toISOString();
    const cleanRoleHint = sanitizePlainText(roleHint, 40);
    const cleanNote = sanitizePlainText(note, 240);

    db.passwordResetRequests = db.passwordResetRequests ?? [];
    const recentDup = db.passwordResetRequests.find(
      (r) =>
        r.status === 'Menunggu' &&
        r.identifier.toLowerCase() === cleanId.toLowerCase() &&
        Date.now() - Date.parse(r.requestedAt) < 120_000,
    );

    if (!recentDup) {
      const resetReq: PasswordResetRequest = {
        id: makeId('pwr'),
        identifier: cleanId,
        roleHint: cleanRoleHint || undefined,
        note: cleanNote || undefined,
        status: 'Menunggu',
        requestedAt: nowIso,
      };
      db.passwordResetRequests.unshift(resetReq);
      if (db.passwordResetRequests.length > 100) {
        db.passwordResetRequests = db.passwordResetRequests.slice(0, 100);
      }

      const admins = db.users.filter((u) => u.role === 'admin' && u.active);
      for (const admin of admins) {
        db.notifications.push({
          id: makeId('notif'),
          recipientUserId: admin.id,
          title: 'Permintaan Reset Kata Sandi',
          message: `ID Pengguna "${cleanId}"${cleanRoleHint ? ` (${cleanRoleHint})` : ''} mengajukan reset kata sandi.${cleanNote ? ` Catatan: ${cleanNote}` : ''}`,
          type: 'izin',
          read: false,
          createdAt: nowIso,
        });
      }
      await saveDbAsync(db);
    }

    res.json({
      ok: true,
      message:
        'Permintaan reset kata sandi telah dicatat dan diteruskan ke Administrator Sekolah. Silakan hubungi Admin atau Tata Usaha untuk menerima sandi baru Anda.',
    });
  }));

  // Change password (all roles, rate-limited against brute-force guessing)
  app.post('/api/auth/change-password', requireAuth(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { currentPassword, newPassword } = req.body as {
      currentPassword?: string;
      newPassword?: string;
    };

    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      res.status(400).json({ error: 'Kata sandi lama dan baru wajib diisi.' });
      return;
    }
    if (newPassword.trim().length < 6) {
      res.status(400).json({ error: 'Kata sandi baru minimal 6 karakter.' });
      return;
    }

    const rateKey = `chpw:${req.authUser!.userId}`;
    const limitStatus = passwordChangeLimiter.isBlocked(rateKey);
    if (limitStatus.blocked) {
      res.setHeader('Retry-After', String(limitStatus.retryAfterSeconds));
      res.status(429).json({
        error: `Terlalu banyak percobaan ubah kata sandi. Coba lagi dalam ${Math.ceil(limitStatus.retryAfterSeconds / 60)} menit.`,
      });
      return;
    }

    const db = getDb();
    const user = db.users.find((u) => u.id === req.authUser!.userId);
    if (!user) {
      res.status(404).json({ error: 'Akun tidak ditemukan.' });
      return;
    }

    if (user.role === 'admin' && (process.env.ADMIN_PASSCODE ?? '').trim().length > 0) {
      res.status(400).json({ error: 'Kata sandi Admin dikelola oleh environment server.' });
      return;
    }

    if (!verifyPassword(currentPassword, user.passwordHash)) {
      passwordChangeLimiter.recordFailure(rateKey);
      res.status(400).json({ error: 'Kata sandi lama tidak cocok.' });
      return;
    }

    passwordChangeLimiter.clear(rateKey);
    user.passwordHash = hashPassword(newPassword.trim());
    await saveDbAsync(db);
    res.json({ ok: true, message: 'Kata sandi berhasil diperbarui.' });
  }));

  // School settings (readable by all authenticated users for geofencing display)
  app.get('/api/settings/school', requireAuth(), (_req, res) => {
    const db = getDb();
    res.json({ settings: db.settings });
  });

  // Admin: update geofence radius & school coordinates
  app.put('/api/admin/settings/school', requireAuth('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { schoolName, academicTerm, latitude, longitude, radiusMeters, strictGeofence } = req.body as {
      schoolName?: string;
      academicTerm?: string;
      latitude?: number;
      longitude?: number;
      radiusMeters?: number;
      strictGeofence?: boolean;
    };

    const lat = Number(latitude);
    const lon = Number(longitude);
    const rad = Number(radiusMeters);

    if (!isValidCoordinate(lat, lon)) {
      res.status(400).json({ error: 'Koordinat lintang dan bujur sekolah tidak valid.' });
      return;
    }
    if (!Number.isFinite(rad) || rad < 20 || rad > 5000) {
      res.status(400).json({ error: 'Radius lingkungan sekolah harus antara 20 sampai 5000 meter.' });
      return;
    }

    const safeSchoolName = sanitizePlainText(schoolName, 120);
    const safeTerm = sanitizePlainText(academicTerm, 80);

    const db = getDb();
    const adminUser = db.users.find((u) => u.id === req.authUser!.userId);
    db.settings = {
      ...db.settings,
      schoolName: safeSchoolName || db.settings.schoolName,
      academicTerm: safeTerm || db.settings.academicTerm,
      latitude: lat,
      longitude: lon,
      radiusMeters: Math.round(rad),
      strictGeofence: Boolean(strictGeofence),
      updatedAt: new Date().toISOString(),
      updatedBy: adminUser?.name ?? 'Admin',
    };
    await saveDbAsync(db);
    res.json({ settings: db.settings });
  }));

  // Admin: update portal appearance, colors, backgrounds, per-role themes, and custom school logo
  app.put('/api/admin/settings/appearance', requireAuth('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const {
      portalTitle,
      heroHeadline,
      heroDescription,
      footerText,
      schoolName,
      academicTerm,
      primaryColor,
      sidebarColor,
      pageBackgroundColor,
      logoName,
      logoBase64,
      resetLogo,
      heroBgName,
      heroBgBase64,
      resetHeroBackground,
      useGradientHeroBackground,
      heroBannerStyle,
      roleThemes,
      roleBannerTarget,
      roleBannerName,
      roleBannerBase64,
      roleBannerUploads,
      resetRoleBanner,
      useGradientRoleBanner,
    } = req.body as {
      portalTitle?: string;
      heroHeadline?: string;
      heroDescription?: string;
      footerText?: string;
      schoolName?: string;
      academicTerm?: string;
      primaryColor?: string;
      sidebarColor?: string;
      pageBackgroundColor?: string;
      logoName?: string;
      logoBase64?: string;
      resetLogo?: boolean;
      heroBgName?: string;
      heroBgBase64?: string;
      resetHeroBackground?: boolean;
      useGradientHeroBackground?: boolean;
      heroBannerStyle?: BannerPhotoStyle;
      roleThemes?: PortalBranding['roleThemes'];
      roleBannerTarget?: UserRole;
      roleBannerName?: string;
      roleBannerBase64?: string;
      roleBannerUploads?: Partial<Record<UserRole, { name?: string; base64?: string }>>;
      resetRoleBanner?: boolean;
      useGradientRoleBanner?: boolean;
    };

    const db = getDb();
    const adminUser = db.users.find((u) => u.id === req.authUser!.userId);

    if (primaryColor && !isHexColor(primaryColor)) {
      res.status(400).json({ error: 'Warna utama harus format hex valid (misal #1D4ED8).' });
      return;
    }
    if (sidebarColor && !isHexColor(sidebarColor)) {
      res.status(400).json({ error: 'Warna sidebar harus format hex valid (misal #0F2A4A).' });
      return;
    }
    if (pageBackgroundColor && !isHexColor(pageBackgroundColor)) {
      res.status(400).json({ error: 'Warna latar belakang harus format hex valid (misal #F4F6F9).' });
      return;
    }

    const parsedRoleThemes = sanitizeRoleThemesInput(roleThemes, db.settings.roleThemes);
    if (parsedRoleThemes.error) {
      res.status(400).json({ error: parsedRoleThemes.error });
      return;
    }
    const nextRoleThemes = parsedRoleThemes.value;
    const nextBrandingAssets = { ...(db.brandingAssets ?? {}) };

    if (roleBannerTarget && ALL_PORTAL_ROLES.includes(roleBannerTarget)) {
      const targetObj = { ...(nextRoleThemes[roleBannerTarget] ?? {}) };
      if (resetRoleBanner) {
        targetObj.bannerBackgroundUrl = '';
      } else if (useGradientRoleBanner) {
        targetObj.bannerBackgroundUrl = 'none';
      } else if (roleBannerName && roleBannerBase64) {
        if (!/\.(png|jpe?g|webp|svg)$/i.test(roleBannerName)) {
          res.status(400).json({ error: 'Gambar latar banner peran harus berformat PNG, JPG, WEBP, atau SVG.' });
          return;
        }
        try {
          const savedRoleBg = await saveSafeUploadFileAsync(roleBannerName, roleBannerBase64);
          targetObj.bannerBackgroundUrl = `/api/public/background/${savedRoleBg.storedFileName}`;
          nextBrandingAssets[savedRoleBg.storedFileName] = {
            mimeType: savedRoleBg.mimeType,
            base64: savedRoleBg.base64,
          };
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan latar banner peran.' });
          return;
        }
      }
      nextRoleThemes[roleBannerTarget] = targetObj;
    }

    if (roleBannerUploads && typeof roleBannerUploads === 'object' && !Array.isArray(roleBannerUploads)) {
      const savedByPayload = new Map<string, string>();
      for (const role of ALL_PORTAL_ROLES) {
        const entry = roleBannerUploads[role];
        if (!entry || !entry.name || !entry.base64) continue;
        if (!/\.(png|jpe?g|webp|svg)$/i.test(entry.name)) {
          res.status(400).json({ error: `Gambar latar banner ${role} harus berformat PNG, JPG, WEBP, atau SVG.` });
          return;
        }
        const payloadKey = `${entry.name}::${entry.base64.length}::${entry.base64.slice(0, 64)}`;
        let publicUrl = savedByPayload.get(payloadKey);
        if (!publicUrl) {
          try {
            const savedRoleBg = await saveSafeUploadFileAsync(entry.name, entry.base64);
            publicUrl = `/api/public/background/${savedRoleBg.storedFileName}`;
            nextBrandingAssets[savedRoleBg.storedFileName] = {
              mimeType: savedRoleBg.mimeType,
              base64: savedRoleBg.base64,
            };
            savedByPayload.set(payloadKey, publicUrl);
          } catch (err) {
            res.status(400).json({ error: err instanceof Error ? err.message : `Gagal menyimpan latar banner ${role}.` });
            return;
          }
        }
        nextRoleThemes[role] = {
          ...(nextRoleThemes[role] ?? {}),
          bannerBackgroundUrl: publicUrl,
        };
      }
    }

    let nextLogoUrl = db.settings.logoUrl ?? '';
    if (resetLogo) {
      nextLogoUrl = '';
    } else if (logoName && logoBase64) {
      if (!/\.(png|jpe?g|webp|svg)$/i.test(logoName)) {
        res.status(400).json({ error: 'Logo harus berformat PNG, JPG, WEBP, atau SVG.' });
        return;
      }
      try {
        const saved = await saveSafeUploadFileAsync(logoName, logoBase64);
        nextLogoUrl = `/api/public/logo/${saved.storedFileName}`;
        nextBrandingAssets[saved.storedFileName] = {
          mimeType: saved.mimeType,
          base64: saved.base64,
        };
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan logo.' });
        return;
      }
    }

    let nextHeroBgUrl = db.settings.heroBackgroundUrl ?? '';
    if (resetHeroBackground) {
      nextHeroBgUrl = '';
    } else if (useGradientHeroBackground) {
      nextHeroBgUrl = 'none';
    } else if (heroBgName && heroBgBase64) {
      if (!/\.(png|jpe?g|webp|svg)$/i.test(heroBgName)) {
        res.status(400).json({ error: 'Gambar latar belakang harus berformat PNG, JPG, WEBP, atau SVG.' });
        return;
      }
      try {
        const savedBg = await saveSafeUploadFileAsync(heroBgName, heroBgBase64);
        nextHeroBgUrl = `/api/public/background/${savedBg.storedFileName}`;
        nextBrandingAssets[savedBg.storedFileName] = {
          mimeType: savedBg.mimeType,
          base64: savedBg.base64,
        };
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan gambar latar belakang.' });
        return;
      }
    }

    const safePortalTitle = sanitizePlainText(portalTitle, 80);
    const safeHeadline = sanitizePlainText(heroHeadline, 140);
    const safeDesc = sanitizePlainText(heroDescription, 320);
    const safeFooterText =
      footerText !== undefined ? sanitizePlainText(footerText, 240) : db.settings.footerText ?? '';
    const safeSchoolName = sanitizePlainText(schoolName, 120);
    const safeTerm = sanitizePlainText(academicTerm, 80);

    const nextHeroBannerStyle =
      heroBannerStyle !== undefined
        ? sanitizeBannerPhotoStyle(heroBannerStyle, db.settings.heroBannerStyle)
        : db.settings.heroBannerStyle;

    db.settings = {
      ...db.settings,
      portalTitle: safePortalTitle || db.settings.portalTitle,
      heroHeadline: safeHeadline || db.settings.heroHeadline,
      heroDescription: heroDescription !== undefined ? safeDesc : db.settings.heroDescription,
      heroBackgroundUrl: nextHeroBgUrl,
      heroBannerStyle: nextHeroBannerStyle,
      footerText: safeFooterText,
      pageBackgroundColor: pageBackgroundColor?.trim() || db.settings.pageBackgroundColor || '#F4F6F9',
      schoolName: safeSchoolName || db.settings.schoolName,
      academicTerm: safeTerm || db.settings.academicTerm,
      primaryColor: primaryColor?.trim() || db.settings.primaryColor,
      sidebarColor: sidebarColor?.trim() || db.settings.sidebarColor,
      logoUrl: nextLogoUrl,
      roleThemes: nextRoleThemes,
      updatedAt: new Date().toISOString(),
      updatedBy: adminUser?.name ?? 'Admin',
    };
    db.brandingAssets = nextBrandingAssets;
    pruneUnusedBrandingAssets(db);
    await saveDbAsync(db);
    res.json({ settings: db.settings, branding: pickPublicBranding(db.settings) });
  }));

  // Notifications for logged-in user
  app.get('/api/notifications', requireAuth(), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const list = db.notifications
      .filter((n) => n.recipientUserId === req.authUser!.userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ notifications: list });
  });

  app.post('/api/notifications/:id/read', requireAuth(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const notif = db.notifications.find(
      (n) => n.id === req.params.id && n.recipientUserId === req.authUser!.userId,
    );
    if (!notif) {
      res.status(404).json({ error: 'Notifikasi tidak ditemukan.' });
      return;
    }
    notif.read = true;
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // File download for uploaded assignments & leave attachments (authenticated, role/ownership checked, path confined)
  app.get('/api/uploads/:filename', requireAuth(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const safeName = path.basename(String(req.params.filename));
    const buf = await readSafeUploadBufferAsync(safeName);
    if (!buf) {
      res.status(404).json({ error: 'Berkas lampiran tidak ditemukan.' });
      return;
    }

    const db = getDb();
    const auth = req.authUser!;
    let allowed = auth.role === 'admin' || auth.role === 'guru';

    if (!allowed && auth.role === 'siswa') {
      const stu = db.students.find((s) => s.userId === auth.userId);
      if (stu) {
        allowed =
          db.leaves.some((l) => l.nis === stu.nis && l.attachmentPath === safeName) ||
          db.submissions.some((s) => s.nis === stu.nis && s.filePath === safeName);
      }
    } else if (!allowed && auth.role === 'orang_tua') {
      const parent = db.parents.find((p) => p.userId === auth.userId);
      if (parent) {
        allowed = db.leaves.some(
          (l) => parent.childNisList.includes(l.nis) && l.attachmentPath === safeName,
        );
      }
    }

    if (!allowed) {
      res.status(403).json({ error: 'Anda tidak memiliki hak akses ke lampiran ini.' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', inferMimeFromFilename(safeName));
    res.setHeader('Content-Disposition', `attachment; filename="${safeName.replace(/"/g, '')}"`);
    res.send(buf);
  }));

  // ---------------- SISWA / MAHASISWA ENDPOINTS ----------------
  app.get('/api/student/dashboard', requireAuth('siswa'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const student = db.students.find((s) => s.userId === req.authUser!.userId);
    if (!student) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }
    const classroom = db.classes.find((c) => c.id === student.classId);
    const schedules = db.schedules
      .filter((sc) => sc.classId === student.classId)
      .map((sc) => {
        const teacher = db.teachers.find((t) => t.id === sc.teacherId);
        const teacherUser = teacher ? db.users.find((u) => u.id === teacher.userId) : undefined;
        return { ...sc, teacherName: teacherUser?.name ?? '-' };
      });
    const attendances = db.attendances
      .filter((a) => a.nis === student.nis)
      .sort((a, b) => b.date.localeCompare(a.date));
    const summary = computeStudentAttendanceSummary(db.attendances, student.nis);
    const leaves = db.leaves
      .filter((l) => l.nis === student.nis)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const tasks = db.tasks
      .filter((t) => t.classId === 'ALL' || t.classId === student.classId)
      .map((t) => {
        const sub = db.submissions.find((s) => s.taskId === t.id && s.nis === student.nis);
        const safeQuestions = t.questions?.map((q) => ({
          id: q.id,
          prompt: q.prompt,
          options: q.options,
          correctIndex: sub ? q.correctIndex : -1,
        }));
        return {
          ...t,
          questions: safeQuestions,
          mySubmission: sub ?? null,
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const notifications = db.notifications
      .filter((n) => n.recipientUserId === req.authUser!.userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const todayYmd = getSchoolTodayYmd();
    const nowMs = Date.now();
    const activeQrScheduleIds: string[] = [];
    for (const sc of schedules) {
      const s = await getQrSessionAsync(makeQrSessionKey(sc.id, todayYmd));
      if (s && nowMs <= s.expiresAt) {
        activeQrScheduleIds.push(sc.id);
      }
    }

    const announcements = (db.announcements ?? [])
      .filter((a) => a.classId === 'ALL' || a.classId === student.classId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    res.json({
      student: { ...student, className: classroom?.name ?? '-' },
      settings: db.settings,
      schedules,
      activeQrScheduleIds,
      attendances,
      summary,
      leaves,
      announcements,
      tasks,
      notifications,
    });
  }));

  // Student check-in attendance within school geofence radius + Teacher's 30s QR / Sandi verification
  app.post('/api/student/attendance/checkin', requireAuth('siswa'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { scheduleId, latitude, longitude, qrOrCode } = req.body as {
      scheduleId?: string;
      latitude?: number;
      longitude?: number;
      qrOrCode?: string;
    };

    const db = getDb();
    const student = db.students.find((s) => s.userId === req.authUser!.userId);
    if (!student) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }

    const parsedQr = typeof qrOrCode === 'string' ? parseQrPayload(qrOrCode) : null;
    const effectiveScheduleId = parsedQr?.scheduleId || scheduleId;

    const schedule = db.schedules.find(
      (sc) => sc.id === effectiveScheduleId && sc.classId === student.classId,
    );
    if (!schedule) {
      res.status(404).json({ error: 'Jadwal pelajaran tidak ditemukan untuk kelas Anda.' });
      return;
    }

    const todayYmd = getSchoolTodayYmd();
    const nowMs = Date.now();
    const activeSession = await getQrSessionAsync(makeQrSessionKey(schedule.id, todayYmd));
    const qrCheck = verifyQrOrCodeInput(
      activeSession,
      {
        scheduleId: schedule.id,
        date: todayYmd,
        qrOrCode: typeof qrOrCode === 'string' ? qrOrCode : '',
      },
      nowMs,
    );
    if (!qrCheck.valid) {
      res.status(403).json({ error: qrCheck.error });
      return;
    }

    const lat = Number(latitude);
    const lon = Number(longitude);
    if (!isValidCoordinate(lat, lon)) {
      res.status(400).json({ error: 'Koordinat lokasi GPS diperlukan untuk presensi.' });
      return;
    }

    const radiusCheck = checkSchoolRadius(lat, lon, db.settings);
    if (db.settings.strictGeofence && !radiusCheck.withinRadius) {
      res.status(403).json({
        error: `Lokasi Anda berjarak ${radiusCheck.distanceMeters} m dari sekolah (batas maksimal ${radiusCheck.maxRadiusMeters} m). Silakan presensi di area lingkungan sekolah.`,
        distanceMeters: radiusCheck.distanceMeters,
        maxRadiusMeters: radiusCheck.maxRadiusMeters,
      });
      return;
    }

    const existing = db.attendances.find(
      (a) => a.nis === student.nis && a.scheduleId === schedule.id && a.date === todayYmd,
    );

    if (existing) {
      res.status(409).json({ error: `Presensi untuk ${schedule.subject} hari ini sudah tercatat (${existing.status}).` });
      return;
    }

    const timeCheck = checkAttendanceScheduleTime(schedule.timeSlot, new Date(), getSchoolTimeZone());
    const methodLabel = qrCheck.method === 'qr' ? 'Scan QR Guru' : 'Sandi / Kode Acak Guru';
    const lateNote = timeCheck.isLate
      ? ` · Terlambat ${timeCheck.lateMinutes} menit (pukul ${timeCheck.serverTimeFormatted})`
      : ` · Tepat waktu (${timeCheck.serverTimeFormatted})`;

    const record = {
      id: makeId('att'),
      nis: student.nis,
      scheduleId: schedule.id,
      date: todayYmd,
      status: 'Hadir' as AttendanceStatus,
      recordedBy: req.authUser!.userId,
      recordedAt: new Date().toISOString(),
      distanceMeters: radiusCheck.distanceMeters,
      latitude: lat,
      longitude: lon,
      verificationMethod: qrCheck.method,
      lateMinutes: timeCheck.isLate ? timeCheck.lateMinutes : 0,
      note: `${methodLabel} · radius ${radiusCheck.distanceMeters} m${lateNote}`,
    };
    db.attendances.push(record);
    await saveDbAsync(db);

    res.json({
      record,
      method: qrCheck.method,
      distanceMeters: radiusCheck.distanceMeters,
      withinRadius: radiusCheck.withinRadius,
      isLate: timeCheck.isLate,
      lateMinutes: timeCheck.lateMinutes,
      serverTime: timeCheck.serverTimeFormatted,
    });
  }));

  // Student submit Izin Keluar (or general leave)
  app.post('/api/student/leaves', requireAuth('siswa'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { category, date, durationDays, reason, exitTime, attachmentName, attachmentBase64 } = req.body as {
      category?: 'Sakit' | 'Keperluan' | 'Izin Keluar';
      date?: string;
      durationDays?: number;
      reason?: string;
      exitTime?: string;
      attachmentName?: string;
      attachmentBase64?: string;
    };

    const db = getDb();
    const student = db.students.find((s) => s.userId === req.authUser!.userId);
    const stuUser = db.users.find((u) => u.id === req.authUser!.userId);
    if (!student || !stuUser) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }

    const chosenCategory: LeaveCategory =
      category === 'Sakit' || category === 'Keperluan' ? category : 'Izin Keluar';
    const days = Number(durationDays ?? 1);
    const cleanReason = sanitizePlainText(reason, 600);
    const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : getSchoolTodayYmd();
    const hasAttachment = Boolean(attachmentName && attachmentBase64);

    const validation = validateLeaveSubmission({
      category: chosenCategory,
      durationDays: days,
      reason: cleanReason,
      hasAttachment,
    });
    if (!validation.valid) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const duplicateRecent = db.leaves.find(
      (l) =>
        l.nis === student.nis &&
        l.category === chosenCategory &&
        l.date === targetDate &&
        l.reason.toLowerCase() === cleanReason.toLowerCase() &&
        Date.now() - Date.parse(l.createdAt) < 60_000,
    );
    if (duplicateRecent) {
      res.status(409).json({
        error: 'Pengajuan izin yang sama baru saja dikirim. Mohon tunggu sebentar agar tidak terkirim ganda.',
      });
      return;
    }

    let storedFileName: string | undefined;
    let safeDisplayName: string | undefined;
    if (attachmentName && attachmentBase64) {
      try {
        const saved = await saveSafeUploadFileAsync(attachmentName, attachmentBase64);
        storedFileName = saved.storedFileName;
        safeDisplayName = saved.safeDisplayName;
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan lampiran.' });
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const safeExitTime = sanitizePlainText(exitTime, 10);
    const leave = {
      id: makeId('iz'),
      nis: student.nis,
      category: chosenCategory,
      date: targetDate,
      durationDays: days,
      reason: cleanReason,
      attachmentName: safeDisplayName,
      attachmentPath: storedFileName,
      status: 'Menunggu' as const,
      exitTime:
        chosenCategory === 'Izin Keluar'
          ? /^\d{2}:\d{2}$/.test(safeExitTime)
            ? safeExitTime
            : new Date().toTimeString().slice(0, 5)
          : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    db.leaves.push(leave);

    const cls = db.classes.find((c) => c.id === student.classId);
    const targetTeacher = db.teachers.find((t) =>
      chosenCategory === 'Izin Keluar' ? t.isPicketOrBk : t.id === cls?.homeroomTeacherId,
    );
    if (targetTeacher) {
      db.notifications.push({
        id: makeId('notif'),
        recipientUserId: targetTeacher.userId,
        title: `Pengajuan ${chosenCategory} Baru`,
        message: `${stuUser.name} (${cls?.name ?? '-'}) mengajukan ${chosenCategory}: ${leave.reason}`,
        type: 'izin',
        read: false,
        createdAt: nowIso,
      });
    }

    for (const parent of findParentsForStudent(db, student)) {
      db.notifications.push({
        id: makeId('notif'),
        recipientUserId: parent.userId,
        title: `Pengajuan ${chosenCategory} Anak (${stuUser.name})`,
        message: `${stuUser.name} mengajukan ${chosenCategory} untuk tanggal ${leave.date}: ${leave.reason}. Status saat ini: Menunggu persetujuan guru.`,
        type: 'izin',
        read: false,
        createdAt: nowIso,
      });
    }

    await saveDbAsync(db);
    res.json({ leave });
  }));

  // Student submit Pre-test or Upload Tugas
  app.post('/api/student/tasks/:taskId/submit', requireAuth('siswa'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const student = db.students.find((s) => s.userId === req.authUser!.userId);
    const stuUser = db.users.find((u) => u.id === req.authUser!.userId);
    if (!student || !stuUser) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }

    const task = db.tasks.find(
      (t) => t.id === req.params.taskId && (t.classId === 'ALL' || t.classId === student.classId),
    );
    if (!task) {
      res.status(404).json({ error: 'Tugas atau Pre-test tidak ditemukan untuk kelas Anda.' });
      return;
    }

    const cls = db.classes.find((c) => c.id === student.classId);
    const nowIso = new Date().toISOString();
    const late = isAssignmentLate(task.deadline, nowIso);

    if (task.type === 'pretest') {
      const { answers, violationCount, violationLog, elapsedSeconds } = req.body as {
        answers?: number[];
        violationCount?: number;
        violationLog?: string[];
        elapsedSeconds?: number;
      };
      if (!Array.isArray(answers) || answers.length !== (task.questions?.length ?? 0)) {
        res.status(400).json({ error: 'Semua soal Pre-test wajib dijawab.' });
        return;
      }
      const graded = gradePretest(task.questions ?? [], answers);
      const safeViolations = Math.max(0, Math.round(Number(violationCount ?? 0)));
      const safeViolationLog = Array.isArray(violationLog)
        ? violationLog.slice(0, 30).map((item) => sanitizePlainText(item, 140)).filter(Boolean)
        : [];
      const safeElapsed = Number.isFinite(Number(elapsedSeconds))
        ? Math.max(0, Math.round(Number(elapsedSeconds)))
        : undefined;

      const existingIdx = db.submissions.findIndex((s) => s.taskId === task.id && s.nis === student.nis);
      const sub: TaskSubmission = {
        id: existingIdx >= 0 ? db.submissions[existingIdx]!.id : makeId('sub'),
        taskId: task.id,
        nis: student.nis,
        studentName: stuUser.name,
        className: cls?.name ?? '-',
        answers,
        score: graded.score,
        totalQuestions: graded.totalQuestions,
        violationCount: safeViolations,
        violationLog: safeViolationLog,
        elapsedSeconds: safeElapsed,
        status: 'Dinilai',
        submittedAt: nowIso,
      };
      if (existingIdx >= 0) db.submissions[existingIdx] = sub;
      else db.submissions.push(sub);

      if (safeViolations > 0) {
        db.notifications.push({
          id: makeId('notif'),
          recipientUserId: task.createdByUserId,
          title: `Peringatan Pengawas Pre-test (${safeViolations}x Keluar Aplikasi)`,
          message: `${stuUser.name} (${cls?.name ?? '-'}) terdeteksi meninggalkan tab/aplikasi sebanyak ${safeViolations} kali saat mengerjakan "${task.title}".`,
          type: 'tugas',
          read: false,
          createdAt: nowIso,
        });
      }

      await saveDbAsync(db);
      res.json({ submission: sub, graded });
      return;
    }

    // Tugas upload
    const { fileName, fileBase64, note } = req.body as {
      fileName?: string;
      fileBase64?: string;
      note?: string;
    };
    const cleanNote = sanitizePlainText(note, 800);
    if ((!fileName || !fileBase64) && !cleanNote) {
      res.status(400).json({ error: 'Unggah berkas tugas atau isi catatan jawaban terlebih dahulu.' });
      return;
    }

    let storedFileName: string | undefined;
    let safeDisplayName: string | undefined;
    if (fileName && fileBase64) {
      try {
        const saved = await saveSafeUploadFileAsync(fileName, fileBase64);
        storedFileName = saved.storedFileName;
        safeDisplayName = saved.safeDisplayName;
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengunggah berkas tugas.' });
        return;
      }
    }

    const existingIdx = db.submissions.findIndex((s) => s.taskId === task.id && s.nis === student.nis);
    const sub: TaskSubmission = {
      id: existingIdx >= 0 ? db.submissions[existingIdx]!.id : makeId('sub'),
      taskId: task.id,
      nis: student.nis,
      studentName: stuUser.name,
      className: cls?.name ?? '-',
      fileName: safeDisplayName,
      filePath: storedFileName,
      note: cleanNote || undefined,
      status: late ? 'Terlambat' : 'Terkumpul',
      submittedAt: nowIso,
    };

    if (existingIdx >= 0) db.submissions[existingIdx] = sub;
    else db.submissions.push(sub);

    db.notifications.push({
      id: makeId('notif'),
      recipientUserId: task.createdByUserId,
      title: 'Pengumpulan Tugas Baru',
      message: `${stuUser.name} (${cls?.name ?? '-'}) mengunggah tugas "${task.title}".`,
      type: 'tugas',
      read: false,
      createdAt: nowIso,
    });

    await saveDbAsync(db);
    res.json({ submission: sub });
  }));

  // ---------------- ORANG TUA / WALI ENDPOINTS ----------------
  app.get('/api/parent/dashboard', requireAuth('orang_tua'), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const parent = db.parents.find((p) => p.userId === req.authUser!.userId);
    if (!parent) {
      res.status(404).json({ error: 'Data orang tua tidak ditemukan.' });
      return;
    }

    const children = parent.childNisList.map((nis) => {
      const stu = db.students.find((s) => s.nis === nis);
      const stuUser = stu ? db.users.find((u) => u.id === stu.userId) : undefined;
      const cls = stu ? db.classes.find((c) => c.id === stu.classId) : undefined;
      const summary = computeStudentAttendanceSummary(db.attendances, nis);
      const attendances = db.attendances
        .filter((a) => a.nis === nis)
        .sort((a, b) => b.date.localeCompare(a.date));
      const leaves = db.leaves
        .filter((l) => l.nis === nis)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return {
        nis,
        name: stuUser?.name ?? nis,
        className: cls?.name ?? '-',
        summary,
        attendances,
        leaves,
      };
    });

    const notifications = db.notifications
      .filter((n) => n.recipientUserId === req.authUser!.userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    res.json({ parent, children, notifications, settings: db.settings });
  });

  app.post('/api/parent/leaves', requireAuth('orang_tua'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { nis, category, date, durationDays, reason, attachmentName, attachmentBase64 } = req.body as {
      nis?: string;
      category?: 'Sakit' | 'Keperluan';
      date?: string;
      durationDays?: number;
      reason?: string;
      attachmentName?: string;
      attachmentBase64?: string;
    };

    const db = getDb();
    const parent = db.parents.find((p) => p.userId === req.authUser!.userId);
    if (!parent || !nis || !parent.childNisList.includes(nis)) {
      res.status(403).json({ error: 'Anda hanya dapat mengajukan izin untuk anak yang terhubung dengan akun Anda.' });
      return;
    }

    const chosenCategory: 'Sakit' | 'Keperluan' = category === 'Sakit' ? 'Sakit' : 'Keperluan';
    const days = Number(durationDays ?? 1);
    const cleanReason = sanitizePlainText(reason, 600);
    const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : getSchoolTodayYmd();
    const hasAttachment = Boolean(attachmentName && attachmentBase64);

    const validation = validateLeaveSubmission({
      category: chosenCategory,
      durationDays: days,
      reason: cleanReason,
      hasAttachment,
    });
    if (!validation.valid) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const duplicateRecent = db.leaves.find(
      (l) =>
        l.nis === nis &&
        l.category === chosenCategory &&
        l.date === targetDate &&
        l.reason.toLowerCase() === cleanReason.toLowerCase() &&
        Date.now() - Date.parse(l.createdAt) < 60_000,
    );
    if (duplicateRecent) {
      res.status(409).json({
        error: 'Pengajuan izin yang sama baru saja dikirim. Mohon tunggu sebentar agar tidak terkirim ganda.',
      });
      return;
    }

    let storedFileName: string | undefined;
    let safeDisplayName: string | undefined;
    if (attachmentName && attachmentBase64) {
      try {
        const saved = await saveSafeUploadFileAsync(attachmentName, attachmentBase64);
        storedFileName = saved.storedFileName;
        safeDisplayName = saved.safeDisplayName;
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan lampiran.' });
        return;
      }
    }

    const stu = db.students.find((s) => s.nis === nis);
    const stuUser = stu ? db.users.find((u) => u.id === stu.userId) : undefined;
    const cls = stu ? db.classes.find((c) => c.id === stu.classId) : undefined;
    const nowIso = new Date().toISOString();

    const leave = {
      id: makeId('iz'),
      nis,
      category: chosenCategory,
      date: targetDate,
      durationDays: days,
      reason: cleanReason,
      attachmentName: safeDisplayName,
      attachmentPath: storedFileName,
      status: 'Menunggu' as const,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    db.leaves.push(leave);

    const homeroom = db.teachers.find((t) => t.id === cls?.homeroomTeacherId);
    if (homeroom) {
      db.notifications.push({
        id: makeId('notif'),
        recipientUserId: homeroom.userId,
        title: `Pengajuan Izin ${chosenCategory} dari Orang Tua`,
        message: `Wali dari ${stuUser?.name ?? nis} (${cls?.name ?? '-'}) mengajukan izin ${chosenCategory} (${days} hari).`,
        type: 'izin',
        read: false,
        createdAt: nowIso,
      });
    }

    await saveDbAsync(db);
    res.json({ leave });
  }));

  // ---------------- GURU (MAPEL, WALI KELAS, PIKET & BK) ENDPOINTS ----------------
  app.get('/api/teacher/dashboard', requireAuth('guru'), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const teacher = db.teachers.find((t) => t.userId === req.authUser!.userId);
    if (!teacher) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }

    const schedules = db.schedules
      .filter((sc) => sc.teacherId === teacher.id)
      .map((sc) => {
        const cls = db.classes.find((c) => c.id === sc.classId);
        return { ...sc, className: cls?.name ?? '-' };
      });

    const homeroomClasses = db.classes.filter((c) => c.homeroomTeacherId === teacher.id);
    const classes = db.classes.map((c) => ({
      ...c,
      studentCount: db.students.filter((s) => s.classId === c.id).length,
    }));

    const students = db.students.map((s) => {
      const u = db.users.find((usr) => usr.id === s.userId);
      const cls = db.classes.find((c) => c.id === s.classId);
      const parent = s.parentId ? db.parents.find((p) => p.id === s.parentId) : undefined;
      const parentUser = parent ? db.users.find((usr) => usr.id === parent.userId) : undefined;
      return {
        nis: s.nis,
        name: u?.name ?? s.nis,
        classId: s.classId,
        className: cls?.name ?? '-',
        parentName: parentUser?.name ?? '-',
      };
    });

    const teachers = db.teachers.map((t) => {
      const u = db.users.find((usr) => usr.id === t.userId);
      const subjects = Array.from(
        new Set(db.schedules.filter((sc) => sc.teacherId === t.id).map((sc) => sc.subject)),
      );
      return {
        id: t.id,
        nip: t.nip,
        name: u?.name ?? t.nip,
        subRole: u?.subRole ?? 'Guru Mapel',
        isHomeroom: t.isHomeroom,
        isPicketOrBk: t.isPicketOrBk,
        subjects,
      };
    });

    const leaves = db.leaves
      .map((l) => {
        const stu = db.students.find((s) => s.nis === l.nis);
        const u = stu ? db.users.find((usr) => usr.id === stu.userId) : undefined;
        const cls = stu ? db.classes.find((c) => c.id === stu.classId) : undefined;
        return {
          ...l,
          studentName: u?.name ?? l.nis,
          classId: stu?.classId ?? '',
          className: cls?.name ?? '-',
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const currentMonth = getSchoolTodayYmd().slice(0, 7);
    const recaps = db.classes.map((c) => ({
      classId: c.id,
      className: c.name,
      rows: computeClassRecap(db.students, db.users, db.attendances, c.id, currentMonth),
    }));

    const counselings = db.counselings
      .map((cn) => {
        const stu = db.students.find((s) => s.nis === cn.nis);
        const u = stu ? db.users.find((usr) => usr.id === stu.userId) : undefined;
        const cls = stu ? db.classes.find((c) => c.id === stu.classId) : undefined;
        return {
          ...cn,
          studentName: u?.name ?? cn.nis,
          className: cls?.name ?? '-',
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const notifications = db.notifications
      .filter((n) => n.recipientUserId === req.authUser!.userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const tasks = db.tasks
      .map((t) => ({
        ...t,
        submissions: db.submissions.filter((sub) => sub.taskId === t.id),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const announcements = [...(db.announcements ?? [])].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );

    const teacherUserAccount = db.users.find((u) => u.id === teacher.userId);
    res.json({
      teacher: {
        ...teacher,
        name: teacherUserAccount?.name ?? teacher.nip,
        subRole: teacherUserAccount?.subRole ?? 'Guru Mapel',
      },
      settings: db.settings,
      schedules,
      homeroomClasses,
      classes,
      students,
      teachers,
      attendances: db.attendances,
      leaves,
      recaps,
      counselings,
      notifications,
      announcements,
      tasks,
    });
  });

  // Guru / Admin: Create announcement visible to students
  app.post('/api/teacher/announcements', requireAuth('guru', 'admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { title, content, category, classId } = req.body as {
      title?: string;
      content?: string;
      category?: AnnouncementCategory;
      classId?: string;
    };

    const cleanTitle = sanitizePlainText(title, 160);
    const cleanContent = sanitizePlainText(content, 2000);
    if (!cleanTitle || !cleanContent) {
      res.status(400).json({ error: 'Judul dan isi informasi pengumuman wajib diisi.' });
      return;
    }

    const validCategory: AnnouncementCategory = ['Umum', 'Penting', 'Jadwal', 'Ujian'].includes(
      String(category),
    )
      ? (category as AnnouncementCategory)
      : 'Umum';

    const db = getDb();
    const author = db.users.find((u) => u.id === req.authUser!.userId);
    const nowIso = new Date().toISOString();
    const targetClassId = classId && classId !== 'ALL' ? classId : 'ALL';

    const item: AnnouncementItem = {
      id: makeId('ann'),
      title: cleanTitle,
      content: cleanContent,
      category: validCategory,
      classId: targetClassId,
      authorUserId: req.authUser!.userId,
      authorName: author?.name ?? 'Guru',
      createdAt: nowIso,
    };

    db.announcements = db.announcements ?? [];
    db.announcements.push(item);

    const targetStudents = db.students.filter((s) => targetClassId === 'ALL' || s.classId === targetClassId);
    for (const stu of targetStudents) {
      db.notifications.push({
        id: makeId('notif'),
        recipientUserId: stu.userId,
        title: `Informasi Guru (${validCategory}): ${item.title}`,
        message: item.content.slice(0, 140),
        type: 'presensi',
        read: false,
        createdAt: nowIso,
      });
    }

    await saveDbAsync(db);
    res.json({ announcement: item });
  }));

  app.delete('/api/teacher/announcements/:id', requireAuth('guru', 'admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const idx = (db.announcements ?? []).findIndex((a) => a.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ error: 'Informasi tidak ditemukan.' });
      return;
    }
    const existing = db.announcements[idx]!;
    if (req.authUser!.role !== 'admin' && existing.authorUserId !== req.authUser!.userId) {
      res.status(403).json({ error: 'Anda hanya dapat menghapus informasi yang Anda buat.' });
      return;
    }
    db.announcements.splice(idx, 1);
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Guru: Start, get, or auto-rotate 30-second QR & random Sandi session for a schedule
  app.post('/api/teacher/qr-session', requireAuth('guru'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { scheduleId, forceRotate } = req.body as {
      scheduleId?: string;
      forceRotate?: boolean;
    };

    const db = getDb();
    const teacher = db.teachers.find((t) => t.userId === req.authUser!.userId);
    if (!teacher) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }

    const schedule = db.schedules.find((sc) => sc.id === scheduleId && sc.teacherId === teacher.id);
    if (!schedule) {
      res.status(403).json({ error: 'Guru hanya dapat membuka sesi QR pada jadwal mengajarnya sendiri.' });
      return;
    }

    const todayYmd = getSchoolTodayYmd();
    const nowMs = Date.now();
    const key = makeQrSessionKey(schedule.id, todayYmd);
    let session = await getQrSessionAsync(key);

    if (!session || forceRotate || nowMs >= session.expiresAt) {
      session = await createFreshQrSession(schedule.id, todayYmd, nowMs);
    }

    const presentCount = db.attendances.filter(
      (a) => a.scheduleId === schedule.id && a.date === todayYmd && a.status === 'Hadir',
    ).length;
    const totalStudents = db.students.filter((s) => s.classId === schedule.classId).length;

    res.json({
      session,
      serverNow: nowMs,
      presentCount,
      totalStudents,
    });
  }));

  // Guru: Close active QR session for a schedule
  app.delete('/api/teacher/qr-session/:scheduleId', requireAuth('guru'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const teacher = db.teachers.find((t) => t.userId === req.authUser!.userId);
    if (!teacher) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }

    const schedule = db.schedules.find(
      (sc) => sc.id === req.params.scheduleId && sc.teacherId === teacher.id,
    );
    if (!schedule) {
      res.status(403).json({ error: 'Jadwal mengajar tidak ditemukan.' });
      return;
    }

    const todayYmd = getSchoolTodayYmd();
    await deleteQrSessionAsync(makeQrSessionKey(schedule.id, todayYmd));
    res.json({ ok: true });
  }));

  // Guru records or corrects attendance for a class session (same-day <= 23:59 rule)
  app.post('/api/teacher/attendance/batch', requireAuth('guru'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { scheduleId, date, entries } = req.body as {
      scheduleId?: string;
      date?: string;
      entries?: Array<{ nis: string; status: AttendanceStatus; note?: string }>;
    };

    const db = getDb();
    const teacher = db.teachers.find((t) => t.userId === req.authUser!.userId);
    const teacherUser = db.users.find((u) => u.id === req.authUser!.userId);
    if (!teacher || !teacherUser) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }

    const schedule = db.schedules.find((sc) => sc.id === scheduleId && sc.teacherId === teacher.id);
    if (!schedule) {
      res.status(403).json({ error: 'Guru hanya dapat mengisi presensi pada jadwal mengajarnya sendiri.' });
      return;
    }

    const schoolToday = getSchoolTodayYmd();
    const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : schoolToday;
    if (targetDate !== schoolToday && !canTeacherEditAttendance(targetDate, new Date())) {
      res.status(403).json({ error: 'Koreksi presensi oleh guru hanya diperbolehkan pada hari yang sama hingga pukul 23:59.' });
      return;
    }

    if (!Array.isArray(entries) || entries.length === 0) {
      res.status(400).json({ error: 'Daftar status kehadiran siswa wajib dikirim.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const monthPrefix = targetDate.slice(0, 7);

    for (const entry of entries) {
      if (!['Hadir', 'Izin', 'Sakit', 'Alpa'].includes(entry.status)) continue;
      const student = db.students.find((s) => s.nis === entry.nis && s.classId === schedule.classId);
      if (!student) continue;

      const existingIdx = db.attendances.findIndex(
        (a) => a.nis === entry.nis && a.scheduleId === schedule.id && a.date === targetDate,
      );

      const previousStatus = existingIdx >= 0 ? db.attendances[existingIdx]!.status : null;
      const rec = {
        id: existingIdx >= 0 ? db.attendances[existingIdx]!.id : makeId('att'),
        nis: entry.nis,
        scheduleId: schedule.id,
        date: targetDate,
        status: entry.status,
        recordedBy: teacherUser.id,
        recordedAt: nowIso,
        note: sanitizePlainText(entry.note, 240) || undefined,
      };

      if (existingIdx >= 0) db.attendances[existingIdx] = rec;
      else db.attendances.push(rec);

      if (entry.status === 'Alpa' && previousStatus !== 'Alpa') {
        const stuUser = db.users.find((u) => u.id === student.userId);
        for (const parent of findParentsForStudent(db, student)) {
          db.notifications.push({
            id: makeId('notif'),
            recipientUserId: parent.userId,
            title: 'Pemberitahuan Ketidakhadiran (Alpa)',
            message: `${stuUser?.name ?? student.nis} tercatat Alpa pada mata pelajaran ${schedule.subject} tanggal ${targetDate}.`,
            type: 'alpa',
            read: false,
            createdAt: nowIso,
          });
        }
        if (countMonthlyAlpa(db.attendances, student.nis, monthPrefix) >= 3) {
          const bkTeachers = db.teachers.filter((t) => t.isPicketOrBk);
          for (const bk of bkTeachers) {
            db.notifications.push({
              id: makeId('notif'),
              recipientUserId: bk.userId,
              title: 'Peringatan Pembinaan BK (>= 3 Alpa)',
              message: `${stuUser?.name ?? student.nis} telah mencapai 3 catatan Alpa pada bulan ${monthPrefix}.`,
              type: 'bk',
              read: false,
              createdAt: nowIso,
            });
          }
        }
      }
    }

    await saveDbAsync(db);
    res.json({ ok: true, date: targetDate });
  }));

  // Guru (Wali Kelas / Guru Piket) approves/rejects leave or logs return time
  app.post('/api/teacher/leaves/:id/decision', requireAuth('guru'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { status, decisionReason, returnTime } = req.body as {
      status?: 'Disetujui' | 'Ditolak';
      decisionReason?: string;
      returnTime?: string;
    };

    const db = getDb();
    const teacher = db.teachers.find((t) => t.userId === req.authUser!.userId);
    const teacherUser = db.users.find((u) => u.id === req.authUser!.userId);
    if (!teacher || !teacherUser) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }

    const leave = db.leaves.find((l) => l.id === req.params.id);
    if (!leave) {
      res.status(404).json({ error: 'Pengajuan izin tidak ditemukan.' });
      return;
    }

    const nowIso = new Date().toISOString();

    if (returnTime && leave.category === 'Izin Keluar') {
      leave.returnTime = returnTime;
      leave.updatedAt = nowIso;
      await saveDbAsync(db);
      res.json({ leave });
      return;
    }

    if (status !== 'Disetujui' && status !== 'Ditolak') {
      res.status(400).json({ error: 'Status keputusan harus Disetujui atau Ditolak.' });
      return;
    }
    const cleanDecisionReason = sanitizePlainText(decisionReason, 400);
    if (status === 'Ditolak' && !cleanDecisionReason) {
      res.status(400).json({ error: 'Wajib menyertakan alasan penolakan izin.' });
      return;
    }

    leave.status = status;
    leave.decisionReason = cleanDecisionReason || undefined;
    leave.approverId = teacher.id;
    leave.approverName = teacherUser.name;
    leave.updatedAt = nowIso;

    const student = db.students.find((s) => s.nis === leave.nis);
    if (student) {
      const stuUser = db.users.find((u) => u.id === student.userId);
      db.notifications.push({
        id: makeId('notif'),
        recipientUserId: student.userId,
        title: `Keputusan ${leave.category}: ${status}`,
        message: `${leave.category} tanggal ${leave.date} telah ${status.toLowerCase()} oleh ${teacherUser.name}.${leave.decisionReason ? ` Catatan: ${leave.decisionReason}` : ''}`,
        type: 'izin',
        read: false,
        createdAt: nowIso,
      });
      for (const parent of findParentsForStudent(db, student)) {
        db.notifications.push({
          id: makeId('notif'),
          recipientUserId: parent.userId,
          title: `Keputusan ${leave.category} (${stuUser?.name ?? student.nis}): ${status}`,
          message: `Pengajuan ${leave.category} tanggal ${leave.date} untuk ${stuUser?.name ?? student.nis} telah ${status.toLowerCase()} oleh ${teacherUser.name}.${leave.decisionReason ? ` Catatan: ${leave.decisionReason}` : ''}`,
          type: 'izin',
          read: false,
          createdAt: nowIso,
        });
      }
    }

    await saveDbAsync(db);
    res.json({ leave });
  }));

  // Guru BK logs counseling record
  app.post('/api/teacher/counselings', requireAuth('guru'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { nis, note, followUpAction } = req.body as {
      nis?: string;
      note?: string;
      followUpAction?: string;
    };
    const db = getDb();
    const teacher = db.teachers.find((t) => t.userId === req.authUser!.userId);
    const teacherUser = db.users.find((u) => u.id === req.authUser!.userId);
    if (!teacher || !teacherUser) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }

    const student = db.students.find((s) => s.nis === nis);
    if (!student) {
      res.status(404).json({ error: 'Siswa tidak ditemukan.' });
      return;
    }
    const cleanNote = sanitizePlainText(note, 800);
    if (cleanNote.length < 5) {
      res.status(400).json({ error: 'Catatan hasil pembinaan minimal 5 karakter.' });
      return;
    }

    const todayYmd = getSchoolTodayYmd();
    const alpaCount = countMonthlyAlpa(db.attendances, student.nis, todayYmd.slice(0, 7));

    const record = {
      id: makeId('bk'),
      nis: student.nis,
      teacherId: teacher.id,
      teacherName: teacherUser.name,
      date: todayYmd,
      alpaCountAtTime: alpaCount,
      note: cleanNote,
      followUpAction: sanitizePlainText(followUpAction, 300) || 'Pemanggilan siswa & konfirmasi wali murid',
      createdAt: new Date().toISOString(),
    };
    db.counselings.push(record);
    await saveDbAsync(db);
    res.json({ counseling: record });
  }));

  // Teacher grades assignment submission
  app.post('/api/teacher/submissions/:id/grade', requireAuth('guru', 'admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { score, teacherFeedback } = req.body as { score?: number; teacherFeedback?: string };
    const db = getDb();
    const sub = db.submissions.find((s) => s.id === req.params.id);
    if (!sub) {
      res.status(404).json({ error: 'Pengumpulan tugas tidak ditemukan.' });
      return;
    }
    const numericScore = Number(score);
    if (!Number.isFinite(numericScore) || numericScore < 0 || numericScore > 100) {
      res.status(400).json({ error: 'Nilai harus berupa angka antara 0 sampai 100.' });
      return;
    }
    sub.score = Math.round(numericScore);
    sub.teacherFeedback = sanitizePlainText(teacherFeedback, 500) || undefined;
    sub.status = 'Dinilai';
    await saveDbAsync(db);
    res.json({ submission: sub });
  }));

  // ---------------- ADMIN & SHARED TASK CREATION ENDPOINTS ----------------
  app.get('/api/admin/dashboard', requireAuth('admin'), (_req, res) => {
    const db = getDb();
    const currentMonth = getSchoolTodayYmd().slice(0, 7);

    const users = db.users.map((u) => toPublicUser(db, u));
    const students = db.students.map((s) => {
      const u = db.users.find((usr) => usr.id === s.userId);
      const cls = db.classes.find((c) => c.id === s.classId);
      const parent = s.parentId ? db.parents.find((p) => p.id === s.parentId) : undefined;
      const parentUser = parent ? db.users.find((usr) => usr.id === parent.userId) : undefined;
      return {
        ...s,
        name: u?.name ?? s.nis,
        className: cls?.name ?? '-',
        parentName: parentUser?.name ?? '-',
        parentUsername: parentUser?.username ?? '',
      };
    });

    const teachers = db.teachers.map((t) => {
      const u = db.users.find((usr) => usr.id === t.userId);
      const subjects = Array.from(
        new Set(db.schedules.filter((sc) => sc.teacherId === t.id).map((sc) => sc.subject)),
      );
      return { ...t, name: u?.name ?? t.nip, subRole: u?.subRole ?? 'Guru', subjects };
    });

    const recaps = db.classes.map((c) => ({
      classId: c.id,
      className: c.name,
      rows: computeClassRecap(db.students, db.users, db.attendances, c.id, currentMonth),
    }));

    const tasks = db.tasks
      .map((t) => ({
        ...t,
        submissions: db.submissions.filter((sub) => sub.taskId === t.id),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const attendances = db.attendances
      .map((a) => {
        const stu = db.students.find((s) => s.nis === a.nis);
        const u = stu ? db.users.find((usr) => usr.id === stu.userId) : undefined;
        const cls = stu ? db.classes.find((c) => c.id === stu.classId) : undefined;
        const sch = db.schedules.find((sc) => sc.id === a.scheduleId);
        return {
          ...a,
          studentName: u?.name ?? a.nis,
          className: cls?.name ?? '-',
          subject: sch?.subject ?? '-',
        };
      })
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));

    const leaves = db.leaves
      .map((l) => {
        const stu = db.students.find((s) => s.nis === l.nis);
        const u = stu ? db.users.find((usr) => usr.id === stu.userId) : undefined;
        const cls = stu ? db.classes.find((c) => c.id === stu.classId) : undefined;
        return {
          ...l,
          studentName: u?.name ?? l.nis,
          className: cls?.name ?? '-',
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const counselings = db.counselings
      .map((c) => {
        const stu = db.students.find((s) => s.nis === c.nis);
        const u = stu ? db.users.find((usr) => usr.id === stu.userId) : undefined;
        const cls = stu ? db.classes.find((cl) => cl.id === stu.classId) : undefined;
        return {
          ...c,
          studentName: u?.name ?? c.nis,
          className: cls?.name ?? '-',
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    res.json({
      persistenceMode: getPersistenceMode(),
      settings: db.settings,
      users,
      classes: db.classes,
      students,
      teachers,
      parents: db.parents,
      schedules: db.schedules,
      attendances,
      leaves,
      counselings,
      notificationsCount: db.notifications.length,
      recaps,
      announcements: [...(db.announcements ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      tasks,
      passwordResetRequests: [...(db.passwordResetRequests ?? [])].sort((a, b) =>
        b.requestedAt.localeCompare(a.requestedAt),
      ),
    });
  });

  // Admin: credentials & parent-link bundle for owner-isolated Firestore sync (salted scrypt hashes only)
  app.get('/api/admin/cloud-bundle', requireAuth('admin'), (_req, res) => {
    const db = getDb();
    reconcileAuthUsers(db);
    res.json({
      users: db.users,
      parents: db.parents,
    });
  });

  // Admin: create Teacher (Guru / Wali Kelas / Piket & BK)
  app.post('/api/admin/teachers', requireAuth('admin'), asyncHandler(async (req, res) => {
    const { nip, name, password, subRole, isHomeroom, isPicketOrBk } = req.body as {
      nip?: string;
      name?: string;
      password?: string;
      subRole?: string;
      isHomeroom?: boolean;
      isPicketOrBk?: boolean;
    };

    const cleanNip = sanitizePlainText(nip, 40);
    const cleanName = sanitizePlainText(name, 120);
    if (!cleanNip || !cleanName) {
      res.status(400).json({ error: 'NIP / ID Guru dan nama lengkap wajib diisi.' });
      return;
    }
    if (!password || password.trim().length < 6) {
      res.status(400).json({ error: 'Kata sandi guru wajib diisi (minimal 6 karakter).' });
      return;
    }

    const db = getDb();

    if (
      db.teachers.some((t) => t.nip.toLowerCase() === cleanNip.toLowerCase()) ||
      db.users.some((u) => u.username.toLowerCase() === cleanNip.toLowerCase() || u.nisnOrNip.toLowerCase() === cleanNip.toLowerCase())
    ) {
      res.status(409).json({ error: `NIP / ID Guru ${cleanNip} sudah terdaftar.` });
      return;
    }

    const nowIso = new Date().toISOString();
    const userId = makeId('u-guru');
    const teacherId = makeId('g');
    const homeroomFlag = Boolean(isHomeroom);
    const picketFlag = Boolean(isPicketOrBk);
    const computedSubRole =
      sanitizePlainText(subRole, 120) ||
      [
        'Guru Mapel',
        homeroomFlag ? 'Wali Kelas' : null,
        picketFlag ? 'Guru Piket & BK' : null,
      ]
        .filter(Boolean)
        .join(' · ');

    db.users.push({
      id: userId,
      username: cleanNip,
      nisnOrNip: cleanNip,
      name: cleanName,
      role: 'guru',
      subRole: computedSubRole,
      passwordHash: hashPassword(password.trim()),
      active: true,
      createdAt: nowIso,
    });

    const teacher = {
      id: teacherId,
      userId,
      nip: cleanNip,
      isHomeroom: homeroomFlag,
      isPicketOrBk: picketFlag,
    };
    db.teachers.push(teacher);
    await saveDbAsync(db);

    res.json({ ok: true, teacher: { ...teacher, name: cleanName, subRole: computedSubRole } });
  }));

  // Admin: update Teacher
  app.put('/api/admin/teachers/:id', requireAuth('admin'), asyncHandler(async (req, res) => {
    const { nip, name, isHomeroom, isPicketOrBk } = (req.body ?? {}) as {
      nip?: string;
      name?: string;
      isHomeroom?: boolean;
      isPicketOrBk?: boolean;
    };
    const db = getDb();
    const teacher = db.teachers.find((t) => t.id === req.params.id);
    if (!teacher) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }
    const user = db.users.find((u) => u.id === teacher.userId);
    if (!user) {
      res.status(404).json({ error: 'Akun guru tidak ditemukan.' });
      return;
    }

    const nextName = sanitizePlainText(name, 120) || user.name;
    const nextNip = sanitizePlainText(nip, 40) || teacher.nip;
    if (
      nextNip.toLowerCase() !== teacher.nip.toLowerCase() &&
      (db.teachers.some((t) => t.id !== teacher.id && t.nip.toLowerCase() === nextNip.toLowerCase()) ||
        db.users.some((u) => u.id !== user.id && (u.username.toLowerCase() === nextNip.toLowerCase() || u.nisnOrNip.toLowerCase() === nextNip.toLowerCase())))
    ) {
      res.status(409).json({ error: `NIP / ID Guru ${nextNip} sudah digunakan akun lain.` });
      return;
    }

    const homeroomFlag = isHomeroom !== undefined ? Boolean(isHomeroom) : teacher.isHomeroom;
    const picketFlag = isPicketOrBk !== undefined ? Boolean(isPicketOrBk) : teacher.isPicketOrBk;
    const computedSubRole = [
      'Guru Mapel',
      homeroomFlag ? 'Wali Kelas' : null,
      picketFlag ? 'Guru Piket & BK' : null,
    ]
      .filter(Boolean)
      .join(' · ');

    teacher.nip = nextNip;
    teacher.isHomeroom = homeroomFlag;
    teacher.isPicketOrBk = picketFlag;
    user.name = nextName;
    user.username = nextNip;
    user.nisnOrNip = nextNip;
    user.subRole = computedSubRole;

    await saveDbAsync(db);
    res.json({ ok: true, teacher: { ...teacher, name: nextName, subRole: computedSubRole } });
  }));

  // Admin: delete Teacher
  app.delete('/api/admin/teachers/:id', requireAuth('admin'), asyncHandler(async (req, res) => {
    const db = getDb();
    const idx = db.teachers.findIndex((t) => t.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }
    const teacher = db.teachers[idx]!;
    db.teachers.splice(idx, 1);
    db.users = db.users.filter((u) => u.id !== teacher.userId);
    for (const cls of db.classes) {
      if (cls.homeroomTeacherId === teacher.id) {
        cls.homeroomTeacherId = '';
      }
    }
    db.schedules = db.schedules.filter((sc) => sc.teacherId !== teacher.id);
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Admin: create Student (reject duplicate NIS/NISN per UC01, require explicit strong passwords)
  app.post('/api/admin/students', requireAuth('admin'), asyncHandler(async (req, res) => {
    const { nis, name, classId, password, parentName, parentUsername, parentPassword, parentPhone } = req.body as {
      nis?: string;
      name?: string;
      classId?: string;
      password?: string;
      parentName?: string;
      parentUsername?: string;
      parentPassword?: string;
      parentPhone?: string;
    };

    const cleanNis = sanitizePlainText(nis, 40);
    const cleanStuName = sanitizePlainText(name, 120);
    if (!cleanNis || !cleanStuName || !classId) {
      res.status(400).json({ error: 'NISN, nama lengkap siswa, dan kelas wajib diisi.' });
      return;
    }
    if (!password || password.trim().length < 6) {
      res.status(400).json({ error: 'Kata sandi siswa wajib diisi (minimal 6 karakter).' });
      return;
    }

    const db = getDb();

    if (
      db.students.some((s) => s.nis.toLowerCase() === cleanNis.toLowerCase()) ||
      db.users.some((u) => u.username.toLowerCase() === cleanNis.toLowerCase() || u.nisnOrNip.toLowerCase() === cleanNis.toLowerCase())
    ) {
      res.status(409).json({ error: `NIS/NISN ${cleanNis} sudah terdaftar. Sistem menolak NIS ganda.` });
      return;
    }

    const cls = db.classes.find((c) => c.id === classId);
    if (!cls) {
      res.status(400).json({ error: 'Kelas yang dipilih tidak valid.' });
      return;
    }

    let parentId: string | undefined;
    const cleanParentName = sanitizePlainText(parentName, 120);
    const cleanParentUsername = sanitizePlainText(parentUsername, 64).toLowerCase();
    const hasParentInput = Boolean(cleanParentName || cleanParentUsername);
    if (hasParentInput) {
      if (!cleanParentName || !cleanParentUsername) {
        res.status(400).json({ error: 'Nama orang tua dan ID login orang tua wajib diisi lengkap.' });
        return;
      }
      const cleanParentUser = cleanParentUsername;
      const existingParentUser = db.users.find((u) => u.username.toLowerCase() === cleanParentUser);
      if (existingParentUser) {
        if (existingParentUser.role !== 'orang_tua') {
          res.status(409).json({ error: `ID login ${cleanParentUser} sudah digunakan oleh peran lain.` });
          return;
        }
        const existingParent = db.parents.find((p) => p.userId === existingParentUser.id);
        if (existingParent) {
          existingParent.childNisList.push(cleanNis);
          parentId = existingParent.id;
        }
      } else {
        if (!parentPassword || parentPassword.trim().length < 6) {
          res.status(400).json({ error: 'Kata sandi akun orang tua baru wajib diisi (minimal 6 karakter).' });
          return;
        }
        const nowIsoParent = new Date().toISOString();
        const pUserId = makeId('u-ortu');
        parentId = makeId('p');
        db.users.push({
          id: pUserId,
          username: cleanParentUser,
          nisnOrNip: cleanParentUser,
          name: cleanParentName,
          role: 'orang_tua',
          subRole: `Orang Tua / Wali ${cleanStuName}`,
          passwordHash: hashPassword(parentPassword.trim()),
          active: true,
          createdAt: nowIsoParent,
        });
        db.parents.push({
          id: parentId,
          userId: pUserId,
          phone: parentPhone?.trim() || '-',
          childNisList: [cleanNis],
        });
      }
    }

    const nowIso = new Date().toISOString();
    const userId = makeId('u-siswa');
    db.users.push({
      id: userId,
      username: cleanNis,
      nisnOrNip: cleanNis,
      name: cleanStuName,
      role: 'siswa',
      passwordHash: hashPassword(password.trim()),
      active: true,
      createdAt: nowIso,
    });

    db.students.push({
      nis: cleanNis,
      userId,
      classId,
      parentId,
    });

    await saveDbAsync(db);
    res.json({ ok: true, nis: cleanNis });
  }));

  // Admin: update Student
  app.put('/api/admin/students/:nis', requireAuth('admin'), asyncHandler(async (req, res) => {
    const { name, classId, parentName } = (req.body ?? {}) as {
      name?: string;
      classId?: string;
      parentName?: string;
    };
    const db = getDb();
    const student = db.students.find((s) => s.nis === req.params.nis);
    if (!student) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }
    if (classId && !db.classes.some((c) => c.id === classId)) {
      res.status(400).json({ error: 'Kelas yang dipilih tidak valid.' });
      return;
    }
    const user = db.users.find((u) => u.id === student.userId);
    const cleanStuName = sanitizePlainText(name, 120);
    if (user && cleanStuName) {
      user.name = cleanStuName;
    }
    if (classId) {
      student.classId = classId;
    }
    const cleanParentName = sanitizePlainText(parentName, 120);
    if (student.parentId && cleanParentName) {
      const parent = db.parents.find((p) => p.id === student.parentId);
      const parentUser = parent ? db.users.find((u) => u.id === parent.userId) : undefined;
      if (parentUser) {
        parentUser.name = cleanParentName;
      }
    }
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Admin: delete Student
  app.delete('/api/admin/students/:nis', requireAuth('admin'), asyncHandler(async (req, res) => {
    const db = getDb();
    const idx = db.students.findIndex((s) => s.nis === req.params.nis);
    if (idx === -1) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }
    const student = db.students[idx]!;
    db.students.splice(idx, 1);
    db.users = db.users.filter((u) => u.id !== student.userId);
    db.attendances = db.attendances.filter((a) => a.nis !== student.nis);
    db.leaves = db.leaves.filter((l) => l.nis !== student.nis);
    db.counselings = db.counselings.filter((c) => c.nis !== student.nis);
    db.submissions = db.submissions.filter((sub) => sub.nis !== student.nis);

    if (student.parentId) {
      const parent = db.parents.find((p) => p.id === student.parentId);
      if (parent) {
        parent.childNisList = parent.childNisList.filter((n) => n !== student.nis);
        if (parent.childNisList.length === 0) {
          db.parents = db.parents.filter((p) => p.id !== parent.id);
          db.users = db.users.filter((u) => u.id !== parent.userId);
        }
      }
    }

    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Admin: create Class
  app.post('/api/admin/classes', requireAuth('admin'), asyncHandler(async (req, res) => {
    const { name, homeroomTeacherId } = req.body as { name?: string; homeroomTeacherId?: string };
    const cleanName = sanitizePlainText(name, 80);
    if (!cleanName) {
      res.status(400).json({ error: 'Nama kelas wajib diisi.' });
      return;
    }
    const db = getDb();
    if (homeroomTeacherId && !db.teachers.some((t) => t.id === homeroomTeacherId)) {
      res.status(400).json({ error: 'Wali kelas yang dipilih tidak ditemukan.' });
      return;
    }
    const cls = {
      id: makeId('k'),
      name: cleanName,
      homeroomTeacherId: homeroomTeacherId || '',
    };
    db.classes.push(cls);
    await saveDbAsync(db);
    res.json({ classroom: cls });
  }));

  // Admin: update Class
  app.put('/api/admin/classes/:id', requireAuth('admin'), asyncHandler(async (req, res) => {
    const { name, homeroomTeacherId } = (req.body ?? {}) as { name?: string; homeroomTeacherId?: string };
    const db = getDb();
    const cls = db.classes.find((c) => c.id === req.params.id);
    if (!cls) {
      res.status(404).json({ error: 'Kelas tidak ditemukan.' });
      return;
    }
    const cleanName = sanitizePlainText(name, 80);
    if (!cleanName) {
      res.status(400).json({ error: 'Nama kelas wajib diisi.' });
      return;
    }
    if (homeroomTeacherId && !db.teachers.some((t) => t.id === homeroomTeacherId)) {
      res.status(400).json({ error: 'Wali kelas yang dipilih tidak ditemukan.' });
      return;
    }
    cls.name = cleanName;
    cls.homeroomTeacherId = homeroomTeacherId || '';
    await saveDbAsync(db);
    res.json({ classroom: cls });
  }));

  // Admin: delete Class
  app.delete('/api/admin/classes/:id', requireAuth('admin'), asyncHandler(async (req, res) => {
    const db = getDb();
    const idx = db.classes.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Kelas tidak ditemukan.' });
      return;
    }
    const cls = db.classes[idx]!;
    if (db.students.some((s) => s.classId === cls.id)) {
      res.status(400).json({ error: 'Masih ada siswa terdaftar di kelas ini. Pindahkan atau hapus siswa terlebih dahulu.' });
      return;
    }
    db.classes.splice(idx, 1);
    db.schedules = db.schedules.filter((sc) => sc.classId !== cls.id);
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Admin: create Schedule
  app.post('/api/admin/schedules', requireAuth('admin'), asyncHandler(async (req, res) => {
    const { classId, teacherId, subject, dayOfWeek, timeSlot, room } = req.body as {
      classId?: string;
      teacherId?: string;
      subject?: string;
      dayOfWeek?: string;
      timeSlot?: string;
      room?: string;
    };
    const cleanSubject = sanitizePlainText(subject, 100);
    const cleanTimeSlot = sanitizePlainText(timeSlot, 40);
    const cleanDay = sanitizePlainText(dayOfWeek, 20);
    if (!classId || !teacherId || !cleanSubject || !cleanDay || !cleanTimeSlot) {
      res.status(400).json({ error: 'Semua data jadwal pelajaran wajib diisi.' });
      return;
    }
    const db = getDb();
    if (!db.classes.some((c) => c.id === classId)) {
      res.status(400).json({ error: 'Kelas jadwal tidak ditemukan.' });
      return;
    }
    if (!db.teachers.some((t) => t.id === teacherId)) {
      res.status(400).json({ error: 'Guru pengampu tidak ditemukan.' });
      return;
    }
    const schedule = {
      id: makeId('j'),
      classId,
      teacherId,
      subject: cleanSubject,
      dayOfWeek: cleanDay,
      timeSlot: cleanTimeSlot,
      room: sanitizePlainText(room, 60) || 'Ruang Kelas',
    };
    db.schedules.push(schedule);
    await saveDbAsync(db);
    res.json({ schedule });
  }));

  // Admin: delete Schedule
  app.delete('/api/admin/schedules/:id', requireAuth('admin'), asyncHandler(async (req, res) => {
    const db = getDb();
    const idx = db.schedules.findIndex((sc) => sc.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Jadwal pelajaran tidak ditemukan.' });
      return;
    }
    db.schedules.splice(idx, 1);
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Admin: update/override an attendance status
  app.put('/api/admin/attendance/:id', requireAuth('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { status, note, latitude, longitude } = req.body as {
      status?: AttendanceStatus;
      note?: string;
      latitude?: number;
      longitude?: number;
    };
    if (!status || !['Hadir', 'Izin', 'Sakit', 'Alpa'].includes(status)) {
      res.status(400).json({ error: 'Status kehadiran tidak valid.' });
      return;
    }

    const db = getDb();
    const record = db.attendances.find((a) => a.id === req.params.id);
    if (!record) {
      res.status(404).json({ error: 'Riwayat presensi tidak ditemukan.' });
      return;
    }

    if (latitude !== undefined && longitude !== undefined) {
      const lat = Number(latitude);
      const lon = Number(longitude);
      if (!isValidCoordinate(lat, lon)) {
        res.status(400).json({ error: 'Koordinat lokasi tidak valid.' });
        return;
      }
      const radiusCheck = checkSchoolRadius(lat, lon, db.settings);
      if (db.settings.strictGeofence && !radiusCheck.withinRadius) {
        res.status(403).json({
          error: `Perubahan presensi ditolak: jarak lokasi ${radiusCheck.distanceMeters} m berada di luar radius sekolah (${radiusCheck.maxRadiusMeters} m).`,
        });
        return;
      }
      record.distanceMeters = radiusCheck.distanceMeters;
      record.latitude = lat;
      record.longitude = lon;
    }

    const previousStatus = record.status;
    record.status = status;
    record.editedByAdmin = true;
    record.note =
      sanitizePlainText(note, 240) || `Diperbarui Admin (${new Date().toLocaleTimeString('id-ID')})`;

    if (status === 'Alpa' && previousStatus !== 'Alpa') {
      const student = db.students.find((s) => s.nis === record.nis);
      const stuUser = student ? db.users.find((u) => u.id === student.userId) : undefined;
      const sch = db.schedules.find((sc) => sc.id === record.scheduleId);
      if (student) {
        const nowIso = new Date().toISOString();
        for (const parent of findParentsForStudent(db, student)) {
          db.notifications.push({
            id: makeId('notif'),
            recipientUserId: parent.userId,
            title: 'Pemberitahuan Ketidakhadiran (Alpa)',
            message: `${stuUser?.name ?? student.nis} tercatat Alpa pada mata pelajaran ${sch?.subject ?? '-'} tanggal ${record.date}.`,
            type: 'alpa',
            read: false,
            createdAt: nowIso,
          });
        }
      }
    }

    await saveDbAsync(db);
    res.json({ record });
  }));

  // Admin: delete attendance record
  app.delete('/api/admin/attendance/:id', requireAuth('admin'), asyncHandler(async (req, res) => {
    const db = getDb();
    const idx = db.attendances.findIndex((a) => a.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Riwayat presensi tidak ditemukan.' });
      return;
    }
    db.attendances.splice(idx, 1);
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Admin: record/create new attendance within school radius
  app.post('/api/admin/attendance', requireAuth('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { nis, scheduleId, date, status, latitude, longitude, note } = req.body as {
      nis?: string;
      scheduleId?: string;
      date?: string;
      status?: AttendanceStatus;
      latitude?: number;
      longitude?: number;
      note?: string;
    };

    const db = getDb();
    if (!nis || !scheduleId || !status || !['Hadir', 'Izin', 'Sakit', 'Alpa'].includes(status)) {
      res.status(400).json({ error: 'Siswa, jadwal, dan status presensi wajib dipilih.' });
      return;
    }

    let distanceMeters: number | undefined;
    if (latitude !== undefined && longitude !== undefined) {
      const lat = Number(latitude);
      const lon = Number(longitude);
      if (!isValidCoordinate(lat, lon)) {
        res.status(400).json({ error: 'Koordinat tidak valid.' });
        return;
      }
      const check = checkSchoolRadius(lat, lon, db.settings);
      if (db.settings.strictGeofence && !check.withinRadius) {
        res.status(403).json({
          error: `Jarak ${check.distanceMeters} m melebihi batas radius sekolah (${check.maxRadiusMeters} m).`,
        });
        return;
      }
      distanceMeters = check.distanceMeters;
    }

    const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : getSchoolTodayYmd();
    const existing = db.attendances.find(
      (a) => a.nis === nis && a.scheduleId === scheduleId && a.date === targetDate,
    );
    const nowIso = new Date().toISOString();
    const cleanNote = sanitizePlainText(note, 240);
    const student = db.students.find((s) => s.nis === nis);
    const stuUser = student ? db.users.find((u) => u.id === student.userId) : undefined;
    const sch = db.schedules.find((sc) => sc.id === scheduleId);

    if (existing) {
      const previousStatus = existing.status;
      existing.status = status;
      existing.editedByAdmin = true;
      existing.distanceMeters = distanceMeters ?? existing.distanceMeters;
      existing.note = cleanNote || 'Penyesuaian presensi oleh Admin';
      if (status === 'Alpa' && previousStatus !== 'Alpa' && student) {
        for (const parent of findParentsForStudent(db, student)) {
          db.notifications.push({
            id: makeId('notif'),
            recipientUserId: parent.userId,
            title: 'Pemberitahuan Ketidakhadiran (Alpa)',
            message: `${stuUser?.name ?? student.nis} tercatat Alpa pada mata pelajaran ${sch?.subject ?? '-'} tanggal ${targetDate}.`,
            type: 'alpa',
            read: false,
            createdAt: nowIso,
          });
        }
      }
      await saveDbAsync(db);
      res.json({ record: existing });
      return;
    }

    const record = {
      id: makeId('att'),
      nis,
      scheduleId,
      date: targetDate,
      status,
      recordedBy: req.authUser!.userId,
      recordedAt: nowIso,
      distanceMeters,
      editedByAdmin: true,
      note: cleanNote || 'Dicatat Admin',
    };
    db.attendances.push(record);

    if (status === 'Alpa' && student) {
      for (const parent of findParentsForStudent(db, student)) {
        db.notifications.push({
          id: makeId('notif'),
          recipientUserId: parent.userId,
          title: 'Pemberitahuan Ketidakhadiran (Alpa)',
          message: `${stuUser?.name ?? student.nis} tercatat Alpa pada mata pelajaran ${sch?.subject ?? '-'} tanggal ${targetDate}.`,
          type: 'alpa',
          read: false,
          createdAt: nowIso,
        });
      }
    }

    await saveDbAsync(db);
    res.json({ record });
  }));

  // Guru or Admin: Generate multiple-choice pretest questions from uploaded material file via Gemini
  app.post('/api/teacher/pretests/generate-from-file', requireAuth('guru', 'admin'), asyncHandler(async (req, res) => {
    const { fileName, mimeType, fileBase64, questionCount, subject } = req.body as {
      fileName?: string;
      mimeType?: string;
      fileBase64?: string;
      questionCount?: number;
      subject?: string;
    };

    if (!fileName || !fileBase64) {
      res.status(400).json({ error: 'Pilih file materi terlebih dahulu.' });
      return;
    }

    try {
      const generated = await generatePretestFromMaterial({
        fileName,
        mimeType: mimeType || '',
        fileBase64,
        questionCount,
        subject,
      });
      res.json(generated);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal membuat soal dari file materi.',
      });
    }
  }));

  // Admin or Guru: Create Pre-test or Kirim Tugas
  app.post('/api/tasks', requireAuth('admin', 'guru'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { type, title, subject, classId, description, deadline, durationMinutes, sourceMaterialName, questions } =
      req.body as {
        type?: 'tugas' | 'pretest';
        title?: string;
        subject?: string;
        classId?: string;
        description?: string;
        deadline?: string;
        durationMinutes?: number;
        sourceMaterialName?: string;
        questions?: PretestQuestion[];
      };

    if (!type || (type !== 'tugas' && type !== 'pretest')) {
      res.status(400).json({ error: 'Jenis aktivitas harus Tugas atau Pre-test.' });
      return;
    }
    const cleanTitle = sanitizePlainText(title, 160);
    const cleanSubject = sanitizePlainText(subject, 100);
    if (!cleanTitle || !cleanSubject || !classId || !deadline) {
      res.status(400).json({ error: 'Judul, mata pelajaran, kelas target, dan tenggat waktu wajib diisi.' });
      return;
    }

    let validDuration: number | undefined;
    let sanitizedQuestions: PretestQuestion[] | undefined;
    if (type === 'pretest') {
      if (!Array.isArray(questions) || questions.length === 0) {
        res.status(400).json({ error: 'Pre-test wajib memiliki minimal 1 soal pilihan ganda.' });
        return;
      }
      sanitizedQuestions = questions.map((q, idx) => ({
        id: sanitizePlainText(q.id, 30) || `q${idx + 1}`,
        prompt: sanitizePlainText(q.prompt, 500),
        options: Array.isArray(q.options)
          ? q.options.map((opt) => sanitizePlainText(opt, 240)).filter(Boolean)
          : [],
        correctIndex: Math.max(0, Math.round(Number(q.correctIndex ?? 0))),
      }));
      for (const q of sanitizedQuestions) {
        if (!q.prompt || q.options.length < 2) {
          res.status(400).json({ error: 'Setiap soal Pre-test harus memiliki pertanyaan dan minimal 2 pilihan jawaban.' });
          return;
        }
      }
      const rawDur = Number(durationMinutes ?? 15);
      if (!Number.isFinite(rawDur) || rawDur < 1 || rawDur > 180) {
        res.status(400).json({ error: 'Timer pengerjaan Pre-test harus antara 1 sampai 180 menit.' });
        return;
      }
      validDuration = Math.round(rawDur);
    }

    const db = getDb();
    const creator = db.users.find((u) => u.id === req.authUser!.userId);
    const nowIso = new Date().toISOString();

    const task: LearningTask = {
      id: makeId(type === 'pretest' ? 'pt' : 'tg'),
      type,
      title: cleanTitle,
      subject: cleanSubject,
      classId,
      description: sanitizePlainText(description, 1500) || '-',
      deadline,
      durationMinutes: validDuration,
      sourceMaterialName: sanitizePlainText(sourceMaterialName, 120) || undefined,
      createdByUserId: req.authUser!.userId,
      createdByName: creator?.name ?? 'Admin',
      createdByRole: req.authUser!.role as UserRole,
      questions: type === 'pretest' ? sanitizedQuestions : undefined,
      createdAt: nowIso,
    };

    db.tasks.push(task);

    const targetStudents = db.students.filter((s) => classId === 'ALL' || s.classId === classId);
    for (const stu of targetStudents) {
      db.notifications.push({
        id: makeId('notif'),
        recipientUserId: stu.userId,
        title: type === 'pretest' ? `Pre-test Baru: ${task.title}` : `Tugas Baru: ${task.title}`,
        message: `${task.subject}${validDuration ? ` (Timer ${validDuration} menit)` : ''} — Tenggat: ${task.deadline.replace('T', ' ')}`,
        type: 'tugas',
        read: false,
        createdAt: nowIso,
      });
    }

    await saveDbAsync(db);
    res.json({ task });
  }));

  // Admin or creator Guru: Delete Pre-test or Tugas
  app.delete('/api/tasks/:id', requireAuth('admin', 'guru'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const idx = db.tasks.findIndex((t) => t.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Tugas atau Pre-test tidak ditemukan.' });
      return;
    }
    const task = db.tasks[idx]!;
    if (req.authUser!.role === 'guru' && task.createdByUserId !== req.authUser!.userId) {
      res.status(403).json({ error: 'Anda hanya dapat menghapus tugas/pre-test yang Anda buat.' });
      return;
    }
    db.tasks.splice(idx, 1);
    db.submissions = db.submissions.filter((sub) => sub.taskId !== task.id);
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Admin: reset non-admin user password & resolve pending forgot-password requests
  app.post('/api/admin/users/:id/reset-password', requireAuth('admin'), asyncHandler(async (req, res) => {
    const { newPassword } = req.body as { newPassword?: string };
    if (!newPassword || newPassword.trim().length < 6) {
      res.status(400).json({ error: 'Kata sandi baru minimal 6 karakter.' });
      return;
    }
    const db = getDb();
    const user = db.users.find((u) => u.id === req.params.id);
    if (!user) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }
    user.passwordHash = hashPassword(newPassword.trim());
    user.active = true;

    const nowIso = new Date().toISOString();
    for (const resetReq of db.passwordResetRequests ?? []) {
      if (
        resetReq.status === 'Menunggu' &&
        (resetReq.identifier.toLowerCase() === user.username.toLowerCase() ||
          resetReq.identifier.toLowerCase() === user.nisnOrNip.toLowerCase())
      ) {
        resetReq.status = 'Selesai';
        resetReq.resolvedAt = nowIso;
      }
    }

    loginRateLimiter.clearAll();
    await saveDbAsync(db);
    res.json({ ok: true });
  }));

  // Admin: export & restore full database JSON backup (includes uploaded logo & banner images)
  app.get('/api/admin/backup', requireAuth('admin'), asyncHandler(async (_req, res) => {
    const db = getDb();
    const embeddedAssets: Record<string, { mimeType: string; base64: string }> = {
      ...(db.brandingAssets ?? {}),
    };
    const activeUrls: Array<string | undefined> = [
      db.settings.logoUrl,
      db.settings.heroBackgroundUrl,
      ...(db.settings.roleThemes
        ? Object.values(db.settings.roleThemes).map((t) => t?.bannerBackgroundUrl)
        : []),
    ];
    for (const url of activeUrls) {
      if (!url) continue;
      if (!url.startsWith('/api/public/logo/') && !url.startsWith('/api/public/background/')) {
        continue;
      }
      const filename = path.basename(url);
      if (!embeddedAssets[filename]) {
        const buf = await readSafeUploadBufferAsync(filename);
        if (buf && buf.length > 0) {
          embeddedAssets[filename] = {
            mimeType: inferMimeFromFilename(filename),
            base64: buf.toString('base64'),
          };
        }
      }
    }

    const exportPayload: SchoolDatabase = {
      ...db,
      ...(Object.keys(embeddedAssets).length > 0 ? { brandingAssets: embeddedAssets } : {}),
    };

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="siakad-database-${getSchoolTodayYmd()}.json"`,
    );
    res.send(JSON.stringify(exportPayload, null, 2));
  }));

  app.post('/api/admin/backup/restore', requireAuth('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const bodyObj = req.body as { backup?: unknown } & Record<string, unknown>;
    const rawCandidate =
      bodyObj && typeof bodyObj === 'object' && 'backup' in bodyObj && bodyObj.backup !== undefined
        ? bodyObj.backup
        : bodyObj;

    if (!rawCandidate || typeof rawCandidate !== 'object' || Array.isArray(rawCandidate)) {
      res.status(400).json({ error: 'Format berkas database JSON tidak valid.' });
      return;
    }

    const candidateRecord = rawCandidate as Record<string, unknown>;
    const hasKnownDatabaseShape =
      Boolean(candidateRecord.settings && typeof candidateRecord.settings === 'object') ||
      Array.isArray(candidateRecord.users) ||
      Array.isArray(candidateRecord.classes) ||
      Array.isArray(candidateRecord.teachers) ||
      Array.isArray(candidateRecord.students);
    if (!hasKnownDatabaseShape) {
      res.status(400).json({ error: 'Isi file JSON bukan cadangan database SIAKAD yang valid.' });
      return;
    }

    const restored = normalizeDb(candidateRecord as Parameters<typeof normalizeDb>[0]);
    pruneUnusedBrandingAssets(restored);
    await restoreBrandingAssetsToUploadsAsync(restored);
    loginRateLimiter.clearAll();
    await saveDbAsync(restored);

    // Ensure the currently signed-in admin keeps a valid session token even if imported DB has a different admin ID
    const currentAdminStillExists = restored.users.find(
      (u) => u.id === req.authUser!.userId && u.role === 'admin' && u.active,
    );
    const activeAdmin =
      currentAdminStillExists ?? restored.users.find((u) => u.role === 'admin' && u.active);
    let refreshedToken: string | undefined;
    if (activeAdmin) {
      refreshedToken = signSessionToken({
        userId: activeAdmin.id,
        username: activeAdmin.username,
        role: activeAdmin.role,
      });
      setSessionCookie(req, res, refreshedToken);
    }

    res.json({
      ok: true,
      ...(refreshedToken ? { token: refreshedToken } : {}),
      counts: {
        classes: restored.classes.length,
        teachers: restored.teachers.length,
        students: restored.students.length,
        parents: restored.parents.length,
        schedules: restored.schedules.length,
        attendances: restored.attendances.length,
        leaves: restored.leaves.length,
        counselings: restored.counselings.length,
        tasks: restored.tasks.length,
        announcements: restored.announcements.length,
      },
      branding: pickPublicBranding(restored.settings),
      settings: restored.settings,
    });
  }));

  // Admin: hydrate/restore normalized admin records from Firebase Firestore
  app.post('/api/admin/sync-firestore', requireAuth('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = req.body as {
      settings?: Partial<SchoolDatabase['settings']>;
      users?: Array<{
        id?: string;
        username?: string;
        nisnOrNip?: string;
        name?: string;
        role?: UserRole;
        subRole?: string;
        passwordHash?: string;
        active?: boolean;
        createdAt?: string;
      }>;
      parents?: Array<{
        id?: string;
        userId?: string;
        phone?: string;
        childNisList?: string[];
      }>;
      classes?: Array<{ id?: string; name?: string; homeroomTeacherId?: string }>;
      teachers?: Array<{
        id?: string;
        userId?: string;
        nip?: string;
        name?: string;
        subRole?: string;
        isHomeroom?: boolean;
        isPicketOrBk?: boolean;
      }>;
      students?: Array<{
        nis?: string;
        userId?: string;
        classId?: string;
        name?: string;
        parentName?: string;
        parentUsername?: string;
      }>;
      schedules?: Array<{
        id?: string;
        classId?: string;
        teacherId?: string;
        subject?: string;
        dayOfWeek?: string;
        timeSlot?: string;
        room?: string;
      }>;
      announcements?: Array<{
        id?: string;
        title?: string;
        content?: string;
        category?: AnnouncementCategory;
        classId?: string;
        authorName?: string;
        createdAt?: string;
      }>;
      tasks?: Array<{
        id?: string;
        type?: string;
        title?: string;
        subject?: string;
        classId?: string;
        description?: string;
        deadline?: string;
        durationMinutes?: number;
        createdByName?: string;
        createdByRole?: UserRole;
        questions?: PretestQuestion[];
      }>;
      attendances?: Array<{
        id?: string;
        nis?: string;
        scheduleId?: string;
        date?: string;
        status?: AttendanceStatus;
        recordedBy?: string;
        recordedAt?: string;
        note?: string;
        verificationMethod?: 'qr' | 'sandi' | 'guru' | 'admin';
        editedByAdmin?: boolean;
      }>;
    };

    const db = getDb();
    const nowIso = new Date().toISOString();

    if (body.settings && typeof body.settings === 'object') {
      const s = body.settings;
      if (s.schoolName) db.settings.schoolName = sanitizePlainText(s.schoolName, 160);
      if (s.academicTerm) db.settings.academicTerm = sanitizePlainText(s.academicTerm, 100);
      if (s.portalTitle) db.settings.portalTitle = sanitizePlainText(s.portalTitle, 120);
      if (s.heroHeadline) db.settings.heroHeadline = sanitizePlainText(s.heroHeadline, 200);
      if (typeof s.heroDescription === 'string') {
        db.settings.heroDescription = sanitizePlainText(s.heroDescription, 600);
      }
      if (typeof s.footerText === 'string') {
        db.settings.footerText = sanitizePlainText(s.footerText, 240);
      }
      if (typeof s.heroBackgroundUrl === 'string' && !s.heroBackgroundUrl.startsWith('data:')) {
        db.settings.heroBackgroundUrl = s.heroBackgroundUrl.slice(0, 500);
      }
      if (s.heroBannerStyle && typeof s.heroBannerStyle === 'object') {
        db.settings.heroBannerStyle = sanitizeBannerPhotoStyle(s.heroBannerStyle, db.settings.heroBannerStyle);
      }
      if (typeof s.logoUrl === 'string' && !s.logoUrl.startsWith('data:')) {
        db.settings.logoUrl = s.logoUrl.slice(0, 500);
      }
      if (s.pageBackgroundColor && isHexColor(s.pageBackgroundColor)) {
        db.settings.pageBackgroundColor = s.pageBackgroundColor;
      }
      if (s.primaryColor && isHexColor(s.primaryColor)) {
        db.settings.primaryColor = s.primaryColor;
      }
      if (s.sidebarColor && isHexColor(s.sidebarColor)) {
        db.settings.sidebarColor = s.sidebarColor;
      }
      if (s.roleThemes && typeof s.roleThemes === 'object') {
        const syncedRoles = sanitizeRoleThemesInput(s.roleThemes, db.settings.roleThemes);
        if (!syncedRoles.error) {
          db.settings.roleThemes = syncedRoles.value;
        }
      }
      if (
        typeof s.latitude === 'number' &&
        typeof s.longitude === 'number' &&
        isValidCoordinate(s.latitude, s.longitude)
      ) {
        db.settings.latitude = s.latitude;
        db.settings.longitude = s.longitude;
      }
      if (typeof s.radiusMeters === 'number' && Number.isFinite(s.radiusMeters)) {
        db.settings.radiusMeters = Math.max(20, Math.min(50000, Math.round(s.radiusMeters)));
      }
      if (typeof s.strictGeofence === 'boolean') {
        db.settings.strictGeofence = s.strictGeofence;
      }
      db.settings.updatedAt = nowIso;
      db.settings.updatedBy = req.authUser?.username ?? 'Admin Firestore Sync';
    }

    if (Array.isArray(body.users)) {
      for (const rawU of body.users) {
        if (!rawU || typeof rawU !== 'object') continue;
        const cleanId = sanitizePlainText(rawU.id, 128);
        const cleanUsername = sanitizePlainText(rawU.username ?? rawU.nisnOrNip ?? cleanId, 80);
        const cleanNisnOrNip = sanitizePlainText(rawU.nisnOrNip ?? cleanUsername, 80);
        const cleanName = sanitizePlainText(rawU.name ?? cleanUsername, 140);
        const role = rawU.role;
        if (!cleanId || !cleanUsername || !cleanName) continue;
        if (role !== 'admin' && role !== 'guru' && role !== 'siswa' && role !== 'orang_tua') continue;
        const subRole = sanitizePlainText(rawU.subRole ?? '', 160);
        const validHash = isValidPasswordHash(rawU.passwordHash) ? rawU.passwordHash : '';
        const isActive = rawU.active !== false;

        let existing = db.users.find((x) => x.id === cleanId);
        if (!existing) {
          existing = db.users.find(
            (x) =>
              x.role === role &&
              (x.username.trim().toLowerCase() === cleanUsername.toLowerCase() ||
                x.nisnOrNip.trim().toLowerCase() === cleanNisnOrNip.toLowerCase()),
          );
        }

        if (existing) {
          const oldId = existing.id;
          if (oldId !== cleanId && !db.users.some((x) => x.id === cleanId)) {
            existing.id = cleanId;
            for (const t of db.teachers) if (t.userId === oldId) t.userId = cleanId;
            for (const s of db.students) if (s.userId === oldId) s.userId = cleanId;
            for (const p of db.parents) if (p.userId === oldId) p.userId = cleanId;
          }
          existing.username = cleanUsername;
          existing.nisnOrNip = cleanNisnOrNip;
          existing.name = cleanName;
          existing.role = role;
          if (subRole) existing.subRole = subRole;
          if (validHash) existing.passwordHash = validHash;
          existing.active = existing.id === req.authUser?.userId ? true : isActive;
        } else {
          const fallbackSeed = cleanNisnOrNip || cleanUsername || cleanId;
          db.users.push({
            id: cleanId,
            username: cleanUsername,
            nisnOrNip: cleanNisnOrNip,
            name: cleanName,
            role,
            ...(subRole ? { subRole } : {}),
            passwordHash:
              validHash ||
              hashPassword(fallbackSeed.length >= 6 ? fallbackSeed : `${fallbackSeed}123456`),
            active: isActive,
            createdAt: typeof rawU.createdAt === 'string' && rawU.createdAt ? rawU.createdAt : nowIso,
          });
        }
      }
    }

    if (Array.isArray(body.parents)) {
      for (const rawP of body.parents) {
        if (!rawP || typeof rawP !== 'object') continue;
        const cleanId = sanitizePlainText(rawP.id, 128);
        const cleanUserId = sanitizePlainText(rawP.userId, 128);
        const cleanPhone = sanitizePlainText(rawP.phone ?? '-', 40) || '-';
        const childNisList = Array.isArray(rawP.childNisList)
          ? Array.from(
              new Set(rawP.childNisList.map((n) => sanitizePlainText(n, 64)).filter(Boolean)),
            ).slice(0, 20)
          : [];
        if (!cleanId || !cleanUserId) continue;
        const existing = db.parents.find((p) => p.id === cleanId || p.userId === cleanUserId);
        if (existing) {
          existing.userId = cleanUserId;
          existing.phone = cleanPhone;
          for (const nisItem of childNisList) {
            if (!existing.childNisList.some((c) => c.toLowerCase() === nisItem.toLowerCase())) {
              existing.childNisList.push(nisItem);
            }
          }
        } else {
          db.parents.push({
            id: cleanId,
            userId: cleanUserId,
            phone: cleanPhone,
            childNisList,
          });
        }
      }
    }

    if (Array.isArray(body.classes)) {
      for (const cls of body.classes) {
        const id = sanitizePlainText(cls.id, 128);
        const name = sanitizePlainText(cls.name, 100);
        if (!id || !name) continue;
        const homeroomTeacherId = sanitizePlainText(cls.homeroomTeacherId ?? '', 128);
        const existing = db.classes.find((c) => c.id === id);
        if (existing) {
          existing.name = name;
          existing.homeroomTeacherId = homeroomTeacherId;
        } else {
          db.classes.push({ id, name, homeroomTeacherId });
        }
      }
    }

    if (Array.isArray(body.teachers)) {
      for (const t of body.teachers) {
        const id = sanitizePlainText(t.id, 128);
        const nip = sanitizePlainText(t.nip, 64);
        const name = sanitizePlainText(t.name, 140);
        if (!id || !nip || !name) continue;
        const userId = sanitizePlainText(t.userId || makeId('u'), 128);
        const subRole = sanitizePlainText(t.subRole ?? 'Guru Mapel', 160);
        let usr = db.users.find(
          (u) =>
            u.id === userId ||
            (u.role === 'guru' &&
              (u.username.trim().toLowerCase() === nip.toLowerCase() ||
                u.nisnOrNip.trim().toLowerCase() === nip.toLowerCase())),
        );
        if (!usr) {
          const passwordHash = hashPassword(nip.length >= 6 ? nip : `${nip}123456`);
          usr = {
            id: userId,
            username: nip,
            nisnOrNip: nip,
            name,
            role: 'guru',
            subRole,
            passwordHash,
            active: true,
            createdAt: nowIso,
          };
          db.users.push(usr);
        } else {
          usr.name = name;
          usr.nisnOrNip = nip;
          usr.username = nip;
          usr.subRole = subRole;
          usr.active = true;
          if (!isValidPasswordHash(usr.passwordHash)) {
            usr.passwordHash = hashPassword(nip.length >= 6 ? nip : `${nip}123456`);
          }
        }
        const existing = db.teachers.find((row) => row.id === id);
        if (existing) {
          existing.userId = usr.id;
          existing.nip = nip;
          existing.isHomeroom = Boolean(t.isHomeroom);
          existing.isPicketOrBk = Boolean(t.isPicketOrBk);
        } else {
          db.teachers.push({
            id,
            userId: usr.id,
            nip,
            isHomeroom: Boolean(t.isHomeroom),
            isPicketOrBk: Boolean(t.isPicketOrBk),
          });
        }
      }
    }

    if (Array.isArray(body.students)) {
      for (const st of body.students) {
        const nis = sanitizePlainText(st.nis, 64);
        const name = sanitizePlainText(st.name, 140);
        const classId = sanitizePlainText(st.classId, 128);
        if (!nis || !name || !classId) continue;
        const userId = sanitizePlainText(st.userId || makeId('u'), 128);
        let stuUser = db.users.find(
          (u) =>
            u.id === userId ||
            (u.role === 'siswa' &&
              (u.username.trim().toLowerCase() === nis.toLowerCase() ||
                u.nisnOrNip.trim().toLowerCase() === nis.toLowerCase())),
        );
        if (!stuUser) {
          const passwordHash = hashPassword(nis.length >= 6 ? nis : `${nis}123456`);
          stuUser = {
            id: userId,
            username: nis,
            nisnOrNip: nis,
            name,
            role: 'siswa',
            subRole: 'Siswa',
            passwordHash,
            active: true,
            createdAt: nowIso,
          };
          db.users.push(stuUser);
        } else {
          stuUser.name = name;
          stuUser.nisnOrNip = nis;
          stuUser.username = nis;
          stuUser.active = true;
          if (!isValidPasswordHash(stuUser.passwordHash)) {
            stuUser.passwordHash = hashPassword(nis.length >= 6 ? nis : `${nis}123456`);
          }
        }

        let parentId: string | undefined;
        const existingParentLink = db.parents.find((p) =>
          p.childNisList.some((c) => c.toLowerCase() === nis.toLowerCase()),
        );
        const parentName = sanitizePlainText(st.parentName ?? '', 140);
        const parentUsername = sanitizePlainText(st.parentUsername ?? `ortu.${nis}`, 80);

        if (existingParentLink) {
          parentId = existingParentLink.id;
          const existingParentUser = db.users.find((u) => u.id === existingParentLink.userId);
          if (existingParentUser) {
            if (parentName && parentName !== '-') existingParentUser.name = parentName;
            existingParentUser.active = true;
          }
        } else if (parentName && parentName !== '-') {
          let parentUser = db.users.find(
            (u) =>
              u.role === 'orang_tua' &&
              (u.username.trim().toLowerCase() === parentUsername.toLowerCase() ||
                u.nisnOrNip.trim().toLowerCase() === parentUsername.toLowerCase()),
          );
          if (!parentUser) {
            const pHash = hashPassword(nis.length >= 6 ? nis : `${nis}123456`);
            parentUser = {
              id: makeId('u'),
              username: parentUsername,
              nisnOrNip: parentUsername,
              name: parentName,
              role: 'orang_tua',
              subRole: 'Orang Tua / Wali',
              passwordHash: pHash,
              active: true,
              createdAt: nowIso,
            };
            db.users.push(parentUser);
          } else {
            parentUser.name = parentName;
            parentUser.active = true;
          }
          let parentRec = db.parents.find((p) => p.userId === parentUser.id);
          if (!parentRec) {
            parentRec = {
              id: makeId('p'),
              userId: parentUser.id,
              phone: '',
              childNisList: [nis],
            };
            db.parents.push(parentRec);
          } else if (!parentRec.childNisList.some((c) => c.toLowerCase() === nis.toLowerCase())) {
            parentRec.childNisList.push(nis);
          }
          parentId = parentRec.id;
        }

        const existing = db.students.find(
          (row) => row.nis.toLowerCase() === nis.toLowerCase() || row.userId === stuUser.id,
        );
        if (existing) {
          existing.userId = stuUser.id;
          existing.nis = nis;
          existing.classId = classId;
          if (parentId) existing.parentId = parentId;
        } else {
          db.students.push({
            nis,
            userId: stuUser.id,
            classId,
            parentId,
          });
        }
      }
    }

    if (Array.isArray(body.schedules)) {
      for (const sc of body.schedules) {
        const id = sanitizePlainText(sc.id, 128);
        const classId = sanitizePlainText(sc.classId, 128);
        const teacherId = sanitizePlainText(sc.teacherId, 128);
        const subject = sanitizePlainText(sc.subject, 120);
        if (!id || !classId || !teacherId || !subject) continue;
        const item: ScheduleItem = {
          id,
          classId,
          teacherId,
          subject,
          dayOfWeek: sanitizePlainText(sc.dayOfWeek ?? 'Senin', 32) || 'Senin',
          timeSlot: sanitizePlainText(sc.timeSlot ?? '07:30 - 09:00', 60) || '07:30 - 09:00',
          room: sanitizePlainText(sc.room ?? 'Ruang Kelas', 100) || 'Ruang Kelas',
        };
        const idx = db.schedules.findIndex((row) => row.id === id);
        if (idx >= 0) db.schedules[idx] = item;
        else db.schedules.push(item);
      }
    }

    if (Array.isArray(body.announcements)) {
      for (const ann of body.announcements) {
        const id = sanitizePlainText(ann.id, 128);
        const title = sanitizePlainText(ann.title, 180);
        const content = sanitizePlainText(ann.content, 2000);
        if (!id || !title || !content) continue;
        const item: AnnouncementItem = {
          id,
          title,
          content,
          category: ann.category ?? 'Umum',
          classId: sanitizePlainText(ann.classId ?? 'ALL', 128) || 'ALL',
          authorUserId: req.authUser?.userId ?? 'u-admin',
          authorName: sanitizePlainText(ann.authorName ?? 'Admin', 140) || 'Admin',
          createdAt: ann.createdAt ?? nowIso,
        };
        const idx = db.announcements.findIndex((row) => row.id === id);
        if (idx >= 0) db.announcements[idx] = item;
        else db.announcements.push(item);
      }
    }

    if (Array.isArray(body.tasks)) {
      for (const tk of body.tasks) {
        const id = sanitizePlainText(tk.id, 128);
        const title = sanitizePlainText(tk.title, 180);
        const subject = sanitizePlainText(tk.subject, 120);
        if (!id || !title || !subject) continue;
        const item: LearningTask = {
          id,
          type: tk.type === 'pretest' ? 'pretest' : 'tugas',
          title,
          subject,
          classId: sanitizePlainText(tk.classId ?? 'ALL', 128) || 'ALL',
          description: sanitizePlainText(tk.description ?? '', 2000),
          deadline: sanitizePlainText(tk.deadline ?? nowIso.slice(0, 16), 64),
          durationMinutes: typeof tk.durationMinutes === 'number' ? tk.durationMinutes : undefined,
          createdByUserId: req.authUser?.userId ?? 'u-admin',
          createdByName: sanitizePlainText(tk.createdByName ?? 'Admin', 140) || 'Admin',
          createdByRole: tk.createdByRole ?? 'admin',
          questions: Array.isArray(tk.questions) ? tk.questions.slice(0, 50) : undefined,
          createdAt: nowIso,
        };
        const idx = db.tasks.findIndex((row) => row.id === id);
        if (idx >= 0) db.tasks[idx] = item;
        else db.tasks.push(item);
      }
    }

    if (Array.isArray(body.attendances)) {
      for (const att of body.attendances) {
        const id = sanitizePlainText(att.id, 128);
        const nis = sanitizePlainText(att.nis, 64);
        const scheduleId = sanitizePlainText(att.scheduleId, 128);
        const date = sanitizePlainText(att.date, 32);
        if (!id || !nis || !scheduleId || !date) continue;
        const idx = db.attendances.findIndex((row) => row.id === id);
        const item = {
          id,
          nis,
          scheduleId,
          date,
          status: att.status ?? 'Hadir',
          recordedBy: sanitizePlainText(att.recordedBy ?? 'Admin', 140) || 'Admin',
          recordedAt: sanitizePlainText(att.recordedAt ?? nowIso, 64) || nowIso,
          note: att.note ? sanitizePlainText(att.note, 500) : undefined,
          verificationMethod: att.verificationMethod ?? 'admin',
          editedByAdmin: Boolean(att.editedByAdmin),
        };
        if (idx >= 0) db.attendances[idx] = item;
        else db.attendances.push(item);
      }
    }

    reconcileAuthUsers(db);
    loginRateLimiter.clearAll();
    await saveDbAsync(db);
    res.json({
      ok: true,
      counts: {
        users: db.users.length,
        parents: db.parents.length,
        classes: db.classes.length,
        teachers: db.teachers.length,
        students: db.students.length,
        schedules: db.schedules.length,
        tasks: db.tasks.length,
        attendances: db.attendances.length,
      },
    });
  }));

  // Fallback 404 for unknown /api routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
  });

  // Error handler for API routes
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API Error:', err);
    if (res.headersSent) return;
    res.status(500).json({ error: 'Terjadi kesalahan internal pada server.' });
  });

  return app;
}
