import type {
  AttendanceRecord,
  LeaveCategory,
  PretestQuestion,
  QrAttendanceSession,
  SchoolGeofenceSettings,
  StudentRecord,
  UserAccount,
} from './types.ts';

const EARTH_RADIUS_METERS = 6371000;

export function isValidCoordinate(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function calculateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  if (!isValidCoordinate(lat1, lon1) || !isValidCoordinate(lat2, lon2)) {
    throw new Error('Koordinat lokasi tidak valid.');
  }

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_METERS * c);
}

export function checkSchoolRadius(
  userLat: number,
  userLon: number,
  settings: Pick<SchoolGeofenceSettings, 'latitude' | 'longitude' | 'radiusMeters'>,
): { withinRadius: boolean; distanceMeters: number; maxRadiusMeters: number } {
  const distanceMeters = calculateDistanceMeters(
    userLat,
    userLon,
    settings.latitude,
    settings.longitude,
  );
  return {
    withinRadius: distanceMeters <= settings.radiusMeters,
    distanceMeters,
    maxRadiusMeters: settings.radiusMeters,
  };
}

/**
 * Business Rule 2 (§3.4.4):
 * Guru can edit attendance only on the same calendar date until 23:59 local time.
 */
export function canTeacherEditAttendance(
  recordDateYmd: string,
  now: Date = new Date(),
): boolean {
  const todayYmd = formatLocalYmd(now);
  return recordDateYmd === todayYmd;
}

export const DEFAULT_SCHOOL_TIMEZONE = 'Asia/Jakarta';

export function formatLocalYmd(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatSchoolYmd(
  date: Date = new Date(),
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return formatLocalYmd(date);
  }
}

export function canTeacherEditAttendanceInSchoolTz(
  recordDateYmd: string,
  now: Date = new Date(),
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): boolean {
  return recordDateYmd === formatSchoolYmd(now, timeZone);
}

export function getIndonesianDayName(date: Date = new Date()): string {
  const names = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  return names[date.getDay()] ?? 'Senin';
}

/**
 * Business Rule 3 (§3.4.4):
 * Sick leave longer than 2 days requires a medical certificate attachment.
 */
export function validateLeaveSubmission(input: {
  category: LeaveCategory;
  durationDays: number;
  reason: string;
  hasAttachment: boolean;
}): { valid: boolean; error?: string } {
  if (!input.reason || input.reason.trim().length < 5) {
    return { valid: false, error: 'Alasan perizinan minimal 5 karakter.' };
  }
  if (!Number.isInteger(input.durationDays) || input.durationDays < 1 || input.durationDays > 30) {
    return { valid: false, error: 'Durasi izin harus antara 1 sampai 30 hari.' };
  }
  if (input.category === 'Sakit' && input.durationDays > 2 && !input.hasAttachment) {
    return {
      valid: false,
      error: 'Izin sakit lebih dari 2 hari wajib melampirkan surat dokter.',
    };
  }
  return { valid: true };
}

/**
 * Business Rule 4 (§3.4.4):
 * Students with >= 3 Alpa statuses in the same month are flagged for BK counseling.
 */
export function countMonthlyAlpa(
  records: AttendanceRecord[],
  nis: string,
  monthPrefix: string, // YYYY-MM
): number {
  return records.filter(
    (r) => r.nis === nis && r.status === 'Alpa' && r.date.startsWith(monthPrefix),
  ).length;
}

export function needsBkCounseling(
  records: AttendanceRecord[],
  nis: string,
  monthPrefix: string,
): boolean {
  return countMonthlyAlpa(records, nis, monthPrefix) >= 3;
}

export interface StudentAttendanceSummary {
  hadir: number;
  izin: number;
  sakit: number;
  alpa: number;
  total: number;
  attendanceRate: number;
}

export function computeStudentAttendanceSummary(
  records: AttendanceRecord[],
  nis: string,
  monthPrefix?: string,
): StudentAttendanceSummary {
  const filtered = records.filter(
    (r) => r.nis === nis && (!monthPrefix || r.date.startsWith(monthPrefix)),
  );
  let hadir = 0;
  let izin = 0;
  let sakit = 0;
  let alpa = 0;

  for (const rec of filtered) {
    if (rec.status === 'Hadir') hadir++;
    else if (rec.status === 'Izin') izin++;
    else if (rec.status === 'Sakit') sakit++;
    else if (rec.status === 'Alpa') alpa++;
  }

  const total = filtered.length;
  const attendanceRate = total > 0 ? Math.round((hadir / total) * 100) : 100;
  return { hadir, izin, sakit, alpa, total, attendanceRate };
}

export interface ClassRecapRow {
  nis: string;
  studentName: string;
  hadir: number;
  izin: number;
  sakit: number;
  alpa: number;
  total: number;
  attendanceRate: number;
  needsBk: boolean;
}

export function computeClassRecap(
  students: StudentRecord[],
  users: UserAccount[],
  records: AttendanceRecord[],
  classId: string,
  monthPrefix?: string,
): ClassRecapRow[] {
  const classStudents = students.filter((s) => s.classId === classId);
  return classStudents.map((s) => {
    const user = users.find((u) => u.id === s.userId);
    const summary = computeStudentAttendanceSummary(records, s.nis, monthPrefix);
    return {
      nis: s.nis,
      studentName: user?.name ?? s.nis,
      ...summary,
      needsBk: summary.alpa >= 3,
    };
  });
}

export function gradePretest(
  questions: PretestQuestion[],
  answers: number[],
): { score: number; correctCount: number; totalQuestions: number } {
  const totalQuestions = questions.length;
  if (totalQuestions === 0) {
    return { score: 0, correctCount: 0, totalQuestions: 0 };
  }
  let correctCount = 0;
  questions.forEach((q, idx) => {
    if (answers[idx] === q.correctIndex) {
      correctCount++;
    }
  });
  const score = Math.round((correctCount / totalQuestions) * 100);
  return { score, correctCount, totalQuestions };
}

export function isAssignmentLate(deadlineIso: string, submittedIso: string): boolean {
  const deadlineTime = Date.parse(deadlineIso);
  const submittedTime = Date.parse(submittedIso);
  if (Number.isNaN(deadlineTime) || Number.isNaN(submittedTime)) {
    return false;
  }
  return submittedTime > deadlineTime;
}

export const QR_ROTATION_INTERVAL_MS = 30_000;

const QR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars (unambiguous)

export function generateRandomAccessCode(length = 6): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += QR_CODE_ALPHABET[bytes[i]! & 31]!;
  }
  return out;
}

export function buildQrPayload(
  scheduleId: string,
  date: string,
  code: string,
  signature: string,
): string {
  return `SIAKAD-QR|${scheduleId}|${date}|${code.toUpperCase()}|${signature}`;
}

export function parseQrPayload(raw: string): {
  scheduleId: string;
  date: string;
  code: string;
  signature: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('SIAKAD-QR|')) return null;
  const parts = trimmed.split('|');
  if (parts.length !== 5) return null;
  const [, scheduleId, date, code, signature] = parts;
  if (!scheduleId || !date || !code || !signature) return null;
  return {
    scheduleId,
    date,
    code: code.toUpperCase(),
    signature,
  };
}

export function verifyQrOrCodeInput(
  session: QrAttendanceSession | undefined,
  input: {
    scheduleId: string;
    date: string;
    qrOrCode: string;
  },
  nowMs: number = Date.now(),
): { valid: boolean; method?: 'qr' | 'sandi'; error?: string } {
  const raw = (input.qrOrCode ?? '').trim();
  if (!raw) {
    return {
      valid: false,
      error: 'Wajib memindai QR Code atau memasukkan Sandi / Kode Acak dari Guru.',
    };
  }

  if (!session || session.scheduleId !== input.scheduleId || session.date !== input.date) {
    return {
      valid: false,
      error: 'Guru belum mengaktifkan sesi QR / Sandi Presensi untuk jadwal pelajaran ini.',
    };
  }

  if (raw.startsWith('SIAKAD-QR|')) {
    const parsed = parseQrPayload(raw);
    if (!parsed) {
      return { valid: false, error: 'Format QR Code presensi tidak valid.' };
    }
    if (parsed.scheduleId !== input.scheduleId || parsed.date !== input.date) {
      return {
        valid: false,
        error: 'QR Code bukan untuk mata pelajaran atau tanggal hari ini.',
      };
    }
    if (raw !== session.qrPayload) {
      return {
        valid: false,
        error: 'QR Code sudah diganti atau tidak sesuai dengan sesi aktif guru.',
      };
    }
    if (nowMs > session.expiresAt) {
      return {
        valid: false,
        error: 'QR Code sudah kedaluwarsa (batas 30 detik). Pindai QR terbaru dari layar guru.',
      };
    }
    return { valid: true, method: 'qr' };
  }

  const normalizedCode = raw.toUpperCase();
  if (normalizedCode !== session.code) {
    return {
      valid: false,
      error: 'Sandi / Kode Acak presensi salah atau sudah berganti.',
    };
  }
  if (nowMs > session.expiresAt) {
    return {
      valid: false,
      error: 'Sandi / Kode Acak sudah kedaluwarsa (batas 30 detik). Masukkan kode terbaru dari guru.',
    };
  }
  return { valid: true, method: 'sandi' };
}

export function isHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

const PLACEHOLDER_MAPS_KEY_PATTERNS = [
  /^(my|your|placeholder|replace|example|sample|test|demo|change|insert|enter|put)[_-]/i,
  /^(undefined|null|none|empty|false|true|api[_-]?key|google[_-]?maps[_-]?api[_-]?key)$/i,
  /^<.*>$/,
  /\$\{.*\}/,
];

export function isUsableMapsApiKey(rawKey: unknown): boolean {
  if (typeof rawKey !== 'string') return false;
  const trimmed = rawKey.trim();
  if (trimmed.length < 20 || trimmed.length > 128) return false;
  if (PLACEHOLDER_MAPS_KEY_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return false;
  }
  return /^[A-Za-z0-9_-]+$/.test(trimmed);
}

export function formatTimerSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function computePretestRemainingSeconds(
  startedAtMs: number,
  durationMinutes: number,
  nowMs: number = Date.now(),
): number {
  const safeDuration = Math.max(1, durationMinutes);
  const deadlineMs = startedAtMs + safeDuration * 60_000;
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
}

export function parseGeminiQuestionsPayload(rawText: string): {
  titleSuggestion?: string;
  descriptionSuggestion?: string;
  questions: PretestQuestion[];
} {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) {
    throw new Error('Respons AI kosong.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('Format JSON soal dari AI tidak valid.');
  }

  const rawQuestions = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null && 'questions' in parsed
      ? (parsed as { questions: unknown }).questions
      : null;

  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error('AI tidak menghasilkan daftar soal pilihan ganda.');
  }

  const questions: PretestQuestion[] = rawQuestions
    .map((item, idx): PretestQuestion | null => {
      if (typeof item !== 'object' || item === null) return null;
      const obj = item as { prompt?: unknown; options?: unknown; correctIndex?: unknown };
      const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
      const rawOptions = Array.isArray(obj.options)
        ? obj.options.map((o) => String(o ?? '').trim()).filter(Boolean)
        : [];
      if (!prompt || rawOptions.length < 2) return null;

      const options = rawOptions.slice(0, 4);
      while (options.length < 4) {
        options.push(`Pilihan ${String.fromCharCode(65 + options.length)}`);
      }
      const rawIdx = typeof obj.correctIndex === 'number' ? Math.round(obj.correctIndex) : 0;
      const correctIndex = Math.max(0, Math.min(options.length - 1, rawIdx));

      return {
        id: `q${idx + 1}`,
        prompt,
        options,
        correctIndex,
      };
    })
    .filter((q): q is PretestQuestion => q !== null);

  if (questions.length === 0) {
    throw new Error('Tidak ada soal valid yang dapat diekstrak dari materi.');
  }

  const meta =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as { titleSuggestion?: unknown; descriptionSuggestion?: unknown })
      : {};

  return {
    titleSuggestion:
      typeof meta.titleSuggestion === 'string' && meta.titleSuggestion.trim()
        ? meta.titleSuggestion.trim()
        : undefined,
    descriptionSuggestion:
      typeof meta.descriptionSuggestion === 'string' && meta.descriptionSuggestion.trim()
        ? meta.descriptionSuggestion.trim()
        : undefined,
    questions,
  };
}

/**
 * Strips control characters, script blocks, inline HTML tags, and dangerous URL protocols
 * from plain-text inputs stored and returned by the API.
 */
export function sanitizePlainText(input: unknown, maxLength = 500): string {
  if (typeof input !== 'string') return '';
  let out = input
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/\b(?:javascript|vbscript|data)\s*:/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLength > 0 && out.length > maxLength) {
    out = out.slice(0, maxLength).trim();
  }
  return out;
}

export interface AttendanceScheduleTimeCheck {
  isLate: boolean;
  lateMinutes: number;
  beforeWindow: boolean;
  serverTimeFormatted: string;
  windowLabel: string;
}

/**
 * Evaluates server clock against a schedule time slot (e.g. "07:30 - 09:00").
 * Marks attendance as late if recorded more than graceMinutes (default 15m) past slot start.
 */
export function checkAttendanceScheduleTime(
  timeSlot: string,
  now: Date = new Date(),
  timeZone = 'Asia/Jakarta',
  graceMinutes = 15,
): AttendanceScheduleTimeCheck {
  let hours = now.getHours();
  let minutes = now.getMinutes();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const hPart = parts.find((p) => p.type === 'hour')?.value;
    const mPart = parts.find((p) => p.type === 'minute')?.value;
    if (hPart && mPart) {
      const parsedH = Number(hPart);
      const parsedM = Number(mPart);
      if (Number.isFinite(parsedH) && Number.isFinite(parsedM)) {
        hours = parsedH === 24 ? 0 : parsedH;
        minutes = parsedM;
      }
    }
  } catch {
    // Keep Date local hours/minutes fallback
  }

  const serverTimeFormatted = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  const currentTotalMin = hours * 60 + minutes;
  const match = String(timeSlot || '').match(/(\d{1,2})[:.](\d{2})\s*[-–]\s*(\d{1,2})[:.](\d{2})/);

  if (!match) {
    return {
      isLate: false,
      lateMinutes: 0,
      beforeWindow: false,
      serverTimeFormatted,
      windowLabel: timeSlot || '-',
    };
  }

  const startMin = Number(match[1]) * 60 + Number(match[2]);
  const windowLabel = `${String(Number(match[1])).padStart(2, '0')}:${match[2]} - ${String(Number(match[3])).padStart(2, '0')}:${match[4]}`;
  const graceDeadline = startMin + graceMinutes;

  const beforeWindow = currentTotalMin < startMin - 30;
  const isLate = currentTotalMin > graceDeadline;
  const lateMinutes = isLate ? Math.max(1, currentTotalMin - startMin) : 0;

  return {
    isLate,
    lateMinutes,
    beforeWindow,
    serverTimeFormatted,
    windowLabel,
  };
}

