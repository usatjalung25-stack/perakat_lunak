import { useCallback, useEffect, useState } from 'react';
import { apiRequest, setAuthToken } from './api/client.ts';
import { AdminWorkspace } from './components/AdminWorkspace.tsx';
import { BrandProvider, DEFAULT_BRANDING } from './components/BrandContext.tsx';
import { LoginPortal } from './components/LoginPortal.tsx';
import { ParentWorkspace } from './components/ParentWorkspace.tsx';
import { StudentWorkspace } from './components/StudentWorkspace.tsx';
import { TeacherWorkspace } from './components/TeacherWorkspace.tsx';
import type { PortalBranding, PublicUser } from './shared/types.ts';

export default function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [branding, setBranding] = useState<PortalBranding>(DEFAULT_BRANDING);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);
  const [sessionNotice, setSessionNotice] = useState('');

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
    refreshBranding();
  }, [refreshBranding]);

  useEffect(() => {
    let cancelled = false;
    async function restoreSession() {
      try {
        const res = await apiRequest<{ authenticated: boolean; user: PublicUser | null }>(
          '/api/auth/session',
        );
        if (!cancelled && res.authenticated && res.user) {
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
    document.documentElement.style.setProperty('--brand-primary', branding.primaryColor || '#1D4ED8');
    document.documentElement.style.setProperty('--brand-sidebar', branding.sidebarColor || '#0F2A4A');
    document.title = `${branding.portalTitle} — ${branding.schoolName}`;
  }, [branding]);

  useEffect(() => {
    const onQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  useEffect(() => {
    const onUnauthorized = (ev: Event) => {
      const customEv = ev as CustomEvent<{ message?: string }>;
      setAuthToken(null);
      setUser(null);
      setSessionNotice(
        customEv.detail?.message || 'Sesi masuk Anda telah berakhir. Silakan masuk kembali.',
      );
    };
    window.addEventListener('siakad-unauthorized', onUnauthorized);
    return () => window.removeEventListener('siakad-unauthorized', onUnauthorized);
  }, []);

  function handleAuthenticated(nextUser: PublicUser) {
    setSessionNotice('');
    setUser(nextUser);
  }

  async function handleLogout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    setAuthToken(null);
    setSessionNotice('');
    setUser(null);
  }

  let content = <LoginPortal onAuthenticated={handleAuthenticated} sessionNotice={sessionNotice} />;
  if (checkingSession) {
    content = (
      <div className="min-h-screen bg-[#F4F6F9] flex items-center justify-center p-6">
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
  );
}
