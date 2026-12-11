const LEGACY_TOKEN_STORAGE_KEY = 'siakad_auth_token';
const TAB_STORAGE_PREFIX = 'siakad_active_tab_';
const PRETEST_DRAFT_PREFIX = 'siakad_pretest_draft_';

// Keep session token strictly in memory (never persisted in localStorage/sessionStorage).
// Refresh persistence relies on HttpOnly cookie + GET /api/auth/session.
let authToken: string | null = null;

function clearLegacyStoredTokens(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY);
    window.sessionStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function setAuthToken(token: string | null): void {
  authToken = token;
  if (!token) {
    clearLegacyStoredTokens();
  }
}

export function getAuthToken(): string | null {
  return authToken;
}

export interface PretestDraftData {
  answers: number[];
  startedAtMs: number;
  violationCount: number;
  violationLog: string[];
  updatedAtIso: string;
}

export function readPretestDraft(userId: string, taskId: string): PretestDraftData | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${PRETEST_DRAFT_PREFIX}${userId}_${taskId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PretestDraftData>;
    if (!Array.isArray(parsed.answers) || typeof parsed.startedAtMs !== 'number') {
      return null;
    }
    return {
      answers: parsed.answers,
      startedAtMs: parsed.startedAtMs,
      violationCount: Number(parsed.violationCount ?? 0),
      violationLog: Array.isArray(parsed.violationLog) ? parsed.violationLog : [],
      updatedAtIso: typeof parsed.updatedAtIso === 'string' ? parsed.updatedAtIso : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function writePretestDraft(userId: string, taskId: string, draft: PretestDraftData): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${PRETEST_DRAFT_PREFIX}${userId}_${taskId}`, JSON.stringify(draft));
  } catch {
    // Ignore storage quota or restriction errors
  }
}

export function clearPretestDraft(userId: string, taskId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`${PRETEST_DRAFT_PREFIX}${userId}_${taskId}`);
  } catch {
    // Ignore storage errors
  }
}

const GENERIC_DRAFT_PREFIX = 'siakad_draft_';

export function readDraft<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${GENERIC_DRAFT_PREFIX}${key}`);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeDraft<T>(key: string, value: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${GENERIC_DRAFT_PREFIX}${key}`, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearDraft(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`${GENERIC_DRAFT_PREFIX}${key}`);
  } catch {
    // Ignore storage errors
  }
}

const ADMIN_AUTO_SNAPSHOT_KEY = 'siakad_admin_auto_snapshot_v1';

export interface AdminBrowserSnapshot<T = unknown> {
  savedAt: string;
  payload: T;
}

export function readAdminBrowserSnapshot<T = unknown>(): AdminBrowserSnapshot<T> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ADMIN_AUTO_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AdminBrowserSnapshot<T>>;
    if (!parsed || typeof parsed.savedAt !== 'string' || !parsed.payload) {
      return null;
    }
    return {
      savedAt: parsed.savedAt,
      payload: parsed.payload,
    };
  } catch {
    return null;
  }
}

export function writeAdminBrowserSnapshot<T = unknown>(payload: T): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const savedAt = new Date().toISOString();
    const record: AdminBrowserSnapshot<T> = { savedAt, payload };
    window.localStorage.setItem(ADMIN_AUTO_SNAPSHOT_KEY, JSON.stringify(record));
    return savedAt;
  } catch {
    return null;
  }
}

export function readStoredTab(userId: string, validTabs: readonly string[], fallbackTab: string): string {
  if (typeof window === 'undefined') return fallbackTab;
  try {
    const key = `${TAB_STORAGE_PREFIX}${userId}`;
    const saved = window.localStorage.getItem(key) || window.sessionStorage.getItem(key);
    if (saved && validTabs.includes(saved)) {
      return saved;
    }
  } catch {
    // Ignore storage access failures
  }
  return fallbackTab;
}

export function writeStoredTab(userId: string, tab: string): void {
  if (typeof window === 'undefined') return;
  try {
    const key = `${TAB_STORAGE_PREFIX}${userId}`;
    window.localStorage.setItem(key, tab);
    window.sessionStorage.setItem(key, tab);
  } catch {
    // Ignore storage access failures
  }
}

export function clearStoredTabs(): void {
  if (typeof window === 'undefined') return;
  try {
    clearLegacyStoredTokens();
    for (const storage of [window.localStorage, window.sessionStorage]) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k && k.startsWith(TAB_STORAGE_PREFIX)) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        storage.removeItem(k);
      }
    }
  } catch {
    // Ignore storage access failures
  }
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers ?? {});
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const activeToken = getAuthToken();
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');

  const res = await fetch(url, {
    credentials: 'include',
    ...options,
    headers,
  });

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      const looksLikeHtml = text.trim().startsWith('<');
      data = {
        error: looksLikeHtml
          ? `Layanan server tidak merespons sebagaimana mestinya (${res.status}).`
          : text,
      };
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Permintaan gagal (${res.status})`;
    const isAuthProbe =
      url.includes('/api/auth/login') ||
      url.includes('/api/auth/me') ||
      url.includes('/api/auth/session') ||
      url.includes('/api/auth/logout') ||
      url.includes('/api/auth/forgot-password');
    if (res.status === 401 && !isAuthProbe) {
      let recoveredToken: string | null = null;
      let stillAuthenticated = false;
      let definitiveUnauthenticated = false;
      try {
        const probeHeaders = new Headers();
        if (activeToken) {
          probeHeaders.set('Authorization', `Bearer ${activeToken}`);
        }
        const probeRes = await fetch('/api/auth/session', {
          credentials: 'include',
          headers: probeHeaders,
        });
        if (probeRes.ok) {
          const probeJson = (await probeRes.json()) as {
            authenticated?: boolean;
            token?: string;
          };
          stillAuthenticated = Boolean(probeJson.authenticated);
          recoveredToken = probeJson.token ?? null;
          definitiveUnauthenticated = !stillAuthenticated;
        }
      } catch {
        // Do not kick the user out on transient network errors
      }

      if (stillAuthenticated && recoveredToken) {
        setAuthToken(recoveredToken);
        headers.set('Authorization', `Bearer ${recoveredToken}`);
        const retryRes = await fetch(url, {
          credentials: 'include',
          ...options,
          headers,
        });
        if (retryRes.ok) {
          const retryText = await retryRes.text();
          return (retryText ? JSON.parse(retryText) : {}) as T;
        }
      }

      if (definitiveUnauthenticated) {
        setAuthToken(null);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('siakad-unauthorized'));
        }
      }
    }
    throw new ApiError(errMsg, res.status);
  }

  return data as T;
}

export interface ReadFileOptions {
  allowedExtensions?: string[];
  onProgress?: (percent: number) => void;
}

export function readFileAsBase64(
  file: File,
  maxBytes: number = 2 * 1024 * 1024,
  options?: ReadFileOptions,
): Promise<{ name: string; mimeType: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const allowed = options?.allowedExtensions;
    if (allowed && allowed.length > 0) {
      const lower = file.name.toLowerCase();
      const matched = allowed.some((ext) => lower.endsWith(ext.toLowerCase()));
      if (!matched) {
        reject(
          new Error(
            `Format berkas tidak didukung. Gunakan: ${allowed.join(', ').toUpperCase()}.`,
          ),
        );
        return;
      }
    }
    if (file.size === 0) {
      reject(new Error('Berkas kosong dan tidak dapat diunggah.'));
      return;
    }
    if (file.size > maxBytes) {
      const mb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
      reject(new Error(`Ukuran berkas maksimal ${mb} MB.`));
      return;
    }

    const reader = new FileReader();
    options?.onProgress?.(10);
    reader.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(95, Math.max(15, Math.round((evt.loaded / evt.total) * 90)));
        options?.onProgress?.(pct);
      }
    };
    reader.onload = () => {
      options?.onProgress?.(100);
      resolve({
        name: file.name,
        mimeType: file.type || '',
        base64: String(reader.result ?? ''),
      });
    };
    reader.onerror = () => reject(new Error('Gagal membaca berkas.'));
    reader.readAsDataURL(file);
  });
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
  const escape = (val: string | number) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function downloadAuthenticatedUpload(storedPath: string, displayName: string): Promise<void> {
  const headers = new Headers();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(`/api/uploads/${encodeURIComponent(storedPath)}`, {
    credentials: 'include',
    headers,
  });
  if (!res.ok) {
    throw new Error('Gagal mengunduh lampiran.');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = displayName || storedPath;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function downloadAdminBackup(): Promise<void> {
  const headers = new Headers();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch('/api/admin/backup', {
    credentials: 'include',
    headers,
  });
  if (!res.ok) {
    throw new Error('Gagal mengunduh cadangan data sekolah.');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `siakad-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
