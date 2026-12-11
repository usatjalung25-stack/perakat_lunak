import React, { Component, useCallback, useEffect, useState } from 'react';
import { apiRequest, clearStoredTabs, setAuthToken } from './api/client.ts';
import { AdminWorkspace } from './components/AdminWorkspace.tsx';
import { BrandProvider, DEFAULT_BRANDING, resolveRoleTheme } from './components/BrandContext.tsx';
import { LoginPortal } from './components/LoginPortal.tsx';
import { ParentWorkspace } from './components/ParentWorkspace.tsx';
import { StudentWorkspace } from './components/StudentWorkspace.tsx';
import { TeacherWorkspace } from './components/TeacherWorkspace.tsx';
import { testFirestoreConnection } from './firebase/client.ts';
import type { PortalBranding, PublicUser } from './shared/types.ts';

class PortalErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): { hasError: boolean; message: string } {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F4F6F9] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-red-200 rounded-lg p-6 shadow-xs space-y-3">
            <h1 className="font-display font-bold text-base text-red-900">
              Terjadi Gangguan Koneksi atau Tampilan Portal
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Aplikasi mengalami kesalahan saat memproses data. Silakan muat ulang halaman atau periksa izin akun Firebase Anda.
            </p>
            {this.state.message && (
              <pre className="text-[11px] bg-slate-50 border border-slate-200 rounded p-2.5 overflow-x-auto text-slate-700">
                {this.state.message}
              </pre>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[#0F2A4A] text-white hover:opacity-90"
            >
              Muat Ulang Portal
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [branding, setBranding] = useState<PortalBranding>(DEFAULT_BRANDING);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);

  const refreshBranding = useCallback(async () => {
    try {
      const res = await apiRequest<{ branding: PortalBranding }>('/api/branding');
      if (res.branding) {
        setBranding(res.branding);
      }
    } catch {
      // Keep current branding fallback
    }
  }, []);

  useEffect(() => {
    void testFirestoreConnection();
    refreshBranding();
  }, [refreshBranding]);

  useEffect(() => {
    let cancelled = false;
    async function restoreSession() {
      try {
        const res = await apiRequest<{ authenticated: boolean; token?: string; user: PublicUser | null }>(
          '/api/auth/session',
        );
        if (!cancelled && res.authenticated && res.user) {
          if (res.token) setAuthToken(res.token);
          setUser(res.user);
        }
      } catch {
        // No active session cookie
      } finally {
        if (!cancelled) {
          setCheckingSession(false);
        }
      }
    }
    restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const activeTheme = user ? resolveRoleTheme(branding, user.role) : null;
    const primary = activeTheme?.primaryColor || branding.primaryColor || '#0F2A4A';
    const sidebar = activeTheme?.sidebarColor || branding.sidebarColor || '#0F2A4A';
    const pageBg = activeTheme?.pageBackgroundColor || branding.pageBackgroundColor || '#F4F6F9';
    document.documentElement.style.setProperty('--brand-primary', primary);
    document.documentElement.style.setProperty('--brand-sidebar', sidebar);
    document.documentElement.style.setProperty('--brand-bg', pageBg);
    document.title = `${branding.portalTitle} — ${branding.schoolName}`;
  }, [branding, user]);

  useEffect(() => {
    const onQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setAuthToken(null);
      setUser(null);
    };
    window.addEventListener('siakad-unauthorized', onUnauthorized);
    return () => window.removeEventListener('siakad-unauthorized', onUnauthorized);
  }, []);

  function handleAuthenticated(nextUser: PublicUser) {
    setUser(nextUser);
  }

  async function handleLogout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    setAuthToken(null);
    clearStoredTabs();
    setUser(null);
  }

  let content = <LoginPortal onAuthenticated={handleAuthenticated} />;
  if (checkingSession) {
    content = (
      <div className="min-h-screen bg-[var(--brand-bg,#F4F6F9)] flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-lg px-6 py-4 text-sm text-slate-600 shadow-xs">
          Memulihkan sesi portal akademik...
        </div>
      </div>
    );
  } else if (user?.role === 'admin') {
    content = <AdminWorkspace user={user} onLogout={handleLogout} />;
  } else if (user?.role === 'guru') {
    content = <TeacherWorkspace user={user} onLogout={handleLogout} />;
  } else if (user?.role === 'orang_tua') {
    content = <ParentWorkspace user={user} onLogout={handleLogout} />;
  } else if (user?.role === 'siswa') {
    content = <StudentWorkspace user={user} onLogout={handleLogout} />;
  }

  return (
    <PortalErrorBoundary>
      <BrandProvider branding={branding} refreshBranding={refreshBranding}>
        {gmpQuotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}
        {content}
      </BrandProvider>
    </PortalErrorBoundary>
  );
}
