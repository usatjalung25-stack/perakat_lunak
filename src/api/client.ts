let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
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
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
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
      url.includes('/api/auth/logout');
    if (res.status === 401 && !isAuthProbe) {
      let recoveredToken: string | null = null;
      let stillAuthenticated = false;
      try {
        const probeRes = await fetch('/api/auth/session', { credentials: 'include' });
        if (probeRes.ok) {
          const probeJson = (await probeRes.json()) as {
            authenticated?: boolean;
            token?: string;
          };
          stillAuthenticated = Boolean(probeJson.authenticated);
          recoveredToken = probeJson.token ?? null;
        }
      } catch {
        stillAuthenticated = false;
      }

      if (stillAuthenticated && recoveredToken) {
        authToken = recoveredToken;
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

      if (!stillAuthenticated) {
        authToken = null;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('siakad-unauthorized'));
        }
      }
    }
    throw new ApiError(errMsg, res.status);
  }

  return data as T;
}

export function readFileAsBase64(
  file: File,
  maxBytes: number = 2 * 1024 * 1024,
): Promise<{ name: string; mimeType: string; base64: string }> {
  return new Promise((resolve, reject) => {
    if (file.size > maxBytes) {
      const mb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
      reject(new Error(`Ukuran berkas maksimal ${mb} MB.`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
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
