import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import { apiRequest, setAuthToken } from '../api/client.ts';
import type { PublicUser } from '../shared/types.ts';
import { AcademicCrest } from './AcademicLogo.tsx';
import defaultHeroCampusImg from '../assets/images/campus_portal_hero_1796636306839.jpg';
import {
  DEFAULT_BRANDING,
  resolveBannerVisuals,
  resolveRoleTheme,
  useBranding,
} from './BrandContext.tsx';

interface LoginResponse {
  token: string;
  user: PublicUser;
}

interface LoginPortalProps {
  onAuthenticated: (user: PublicUser) => void;
}

export function LoginPortal({ onAuthenticated }: LoginPortalProps) {
  const { branding } = useBranding();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Forgot password state
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [forgotRole, setForgotRole] = useState('Siswa');
  const [forgotNote, setForgotNote] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotFeedback, setForgotFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError('');
    if (!identifier.trim() || !password) {
      setError('Masukkan NISN / NIP / Nama Lengkap / ID Pengguna dan kata sandi.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: identifier.trim(), password }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal masuk ke portal.');
    } finally {
      setLoading(false);
    }
  }

  async function handleForgotSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (forgotLoading) return;
    setForgotFeedback(null);
    if (forgotIdentifier.trim().length < 3) {
      setForgotFeedback({
        type: 'err',
        text: 'Masukkan NISN, NIP, atau ID Pengguna Anda (minimal 3 karakter).',
      });
      return;
    }
    setForgotLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({
          identifier: forgotIdentifier.trim(),
          roleHint: forgotRole,
          note: forgotNote.trim(),
        }),
      });
      setForgotFeedback({ type: 'ok', text: res.message });
      setForgotNote('');
    } catch (err) {
      setForgotFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengirim permintaan reset kata sandi.',
      });
    } finally {
      setForgotLoading(false);
    }
  }

  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const heroBgUrl = branding.heroBackgroundUrl ?? '';
  const isGradientHeroBg = heroBgUrl === 'none' || heroImgFailed;
  const resolvedHeroImgSrc =
    heroBgUrl && heroBgUrl !== 'none'
      ? heroBgUrl
      : defaultHeroCampusImg;
  const heroVisuals = resolveBannerVisuals({
    fit: branding.heroBannerStyle?.fit,
    position: branding.heroBannerStyle?.position,
    overlayTone: branding.heroBannerStyle?.overlayTone ?? 'dark',
    overlayOpacity: branding.heroBannerStyle?.overlayOpacity ?? 70,
    height: branding.heroBannerStyle?.height,
    sidebarColor: branding.sidebarColor,
    primaryColor: branding.primaryColor,
    hasImage: !isGradientHeroBg,
  });

  useEffect(() => {
    setHeroImgFailed(false);
  }, [heroBgUrl]);

  const heroDescriptionText =
    branding.heroDescription !== undefined
      ? branding.heroDescription
      : DEFAULT_BRANDING.heroDescription ?? '';
  const studentTheme = resolveRoleTheme(branding, 'siswa');
  const teacherTheme = resolveRoleTheme(branding, 'guru');
  const parentTheme = resolveRoleTheme(branding, 'orang_tua');
  const adminTheme = resolveRoleTheme(branding, 'admin');

  return (
    <div className="min-h-screen flex flex-col bg-[var(--brand-bg,#F4F6F9)]">
      {/* Top Academic Bar (3-zone contract) */}
      <header className="bg-[var(--brand-sidebar,#0F2A4A)] text-white border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 shrink-0">
            <AcademicCrest className="w-9 h-9" />
            <span className="font-display font-bold text-base tracking-tight whitespace-nowrap">
              {branding.portalTitle}
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-6 text-sm text-slate-200">
            <a href="#tentang-portal" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Panduan Peran
            </a>
            <a href="#aturan-akademik" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Aturan Presensi
            </a>
          </nav>

          <div className="text-xs text-slate-200 whitespace-nowrap shrink-0">
            {branding.academicTerm}
          </div>
        </div>
      </header>

      {/* Main Split Academic Portal */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Campus Banner & Role Architecture */}
        <div className="lg:col-span-7 space-y-6">
          <div
            className="relative rounded-lg overflow-hidden border border-slate-200"
            style={{ background: heroVisuals.containerBackground }}
          >
            {isGradientHeroBg ? (
              <div className={`w-full ${heroVisuals.heroHeightClass}`} aria-hidden="true" />
            ) : (
              <img
                src={resolvedHeroImgSrc}
                alt={`Latar Belakang ${branding.schoolName}`}
                referrerPolicy="no-referrer"
                onError={() => setHeroImgFailed(true)}
                className={`w-full ${heroVisuals.heroHeightClass} ${heroVisuals.objectFitClass}`}
                style={{ objectPosition: heroVisuals.objectPosition }}
              />
            )}
            <div
              className="absolute inset-0 flex flex-col justify-end p-6"
              style={{ background: heroVisuals.overlayBackground }}
            >
              <div
                className={`text-xs font-semibold mb-1.5 ${
                  heroVisuals.isLightText ? 'text-amber-300' : 'text-slate-700'
                }`}
              >
                {branding.schoolName} · Portal Akademik Terpadu
              </div>
              <h1
                className={`font-display font-bold text-2xl sm:text-3xl leading-tight max-w-2xl ${
                  heroVisuals.isLightText ? 'text-white' : 'text-slate-950'
                }`}
              >
                {branding.heroHeadline}
              </h1>
              {heroDescriptionText.trim() && (
                <p
                  className={`text-sm mt-2 max-w-xl leading-relaxed ${
                    heroVisuals.isLightText ? 'text-slate-100' : 'text-slate-700'
                  }`}
                >
                  {heroDescriptionText}
                </p>
              )}
            </div>
          </div>

          <section id="tentang-portal" className="bg-white border border-slate-200 rounded-lg p-6">
            <h2 className="font-display font-semibold text-base text-slate-900 mb-4">
              Hak Akses Portal Berdasarkan Peran
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div className="p-4 rounded-md bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2 font-semibold text-slate-900 mb-1">
                  <BookOpen className="w-4 h-4 shrink-0" style={{ color: studentTheme.primaryColor }} aria-hidden="true" />
                  <span>{studentTheme.portalLabel}</span>
                </div>
                <p className="text-slate-600 text-xs leading-relaxed">
                  {studentTheme.welcomeSubtitle}
                </p>
              </div>

              <div className="p-4 rounded-md bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2 font-semibold text-slate-900 mb-1">
                  <UserCheck className="w-4 h-4 shrink-0" style={{ color: teacherTheme.primaryColor }} aria-hidden="true" />
                  <span>{teacherTheme.portalLabel}</span>
                </div>
                <p className="text-slate-600 text-xs leading-relaxed">
                  {teacherTheme.welcomeSubtitle}
                </p>
              </div>

              <div className="p-4 rounded-md bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2 font-semibold text-slate-900 mb-1">
                  <Users className="w-4 h-4 shrink-0" style={{ color: parentTheme.primaryColor }} aria-hidden="true" />
                  <span>{parentTheme.portalLabel}</span>
                </div>
                <p className="text-slate-600 text-xs leading-relaxed">
                  {parentTheme.welcomeSubtitle}
                </p>
              </div>

              <div className="p-4 rounded-md bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2 font-semibold text-slate-900 mb-1">
                  <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: adminTheme.primaryColor }} aria-hidden="true" />
                  <span>{adminTheme.portalLabel}</span>
                </div>
                <p className="text-slate-600 text-xs leading-relaxed">
                  {adminTheme.welcomeSubtitle}
                </p>
              </div>
            </div>
          </section>

          <section id="aturan-akademik" className="bg-white border border-slate-200 rounded-lg p-6">
            <h2 className="font-display font-semibold text-base text-slate-900 mb-3">
              Aturan Bisnis &amp; Validasi Sistem
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                1. Presensi siswa memvalidasi QR / sandi acak 30 detik, jam jadwal, dan batas radius sekolah.
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                2. Koreksi presensi guru berlaku sampai pukul 23:59 hari yang sama.
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                3. Izin sakit lebih dari 2 hari wajib melampirkan surat keterangan dokter.
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                4. Siswa dengan 3 kali Alpa dalam sebulan ditandai untuk pembinaan BK.
              </div>
            </div>
          </section>
        </div>

        {/* Right: Production Login Card */}
        <div className="lg:col-span-5">
          <div className="bg-white border border-slate-200 rounded-lg p-6 shadow-sm">
            <div className="flex items-center justify-between gap-2 pb-4 mb-5 border-b border-slate-200">
              <div>
                <h2 className="font-display font-bold text-lg text-slate-900">
                  Masuk Portal Akademik
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Gunakan NISN / NIP / Kode, Nama Lengkap, atau ID Pengguna terdaftar
                </p>
              </div>
              <Lock className="w-5 h-5 text-[var(--brand-primary,#0F2A4A)] shrink-0" aria-hidden="true" />
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-md border text-xs bg-red-50 border-red-200 text-red-800"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="login-identifier"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  NISN / NIP / Nama Lengkap / ID Pengguna
                </label>
                <input
                  id="login-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="Masukkan NISN, NIP, Nama Lengkap, atau ID Pengguna"
                  className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#0F2A4A)]"
                  autoComplete="username"
                  required
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="login-password"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Kata Sandi
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotOpen((prev) => !prev);
                      setForgotFeedback(null);
                      if (!forgotIdentifier && identifier.trim()) {
                        setForgotIdentifier(identifier.trim());
                      }
                    }}
                    className="text-xs font-semibold text-[var(--brand-primary,#0F2A4A)] hover:underline"
                  >
                    {forgotOpen ? 'Tutup Lupa Sandi' : 'Lupa Kata Sandi?'}
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Masukkan kata sandi"
                    className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#0F2A4A)]"
                    autoComplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-600 hover:text-slate-900"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md transition-colors disabled:opacity-60"
              >
                {loading ? 'Memverifikasi...' : 'Masuk ke Portal'}
              </button>
            </form>

            {forgotOpen && (
              <div className="mt-5 pt-4 border-t border-slate-200 space-y-3">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    Ajukan Reset Kata Sandi ke Admin Sekolah
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Permintaan Anda akan muncul di panel Administrator agar kata sandi segera diatur ulang.
                  </p>
                </div>

                {forgotFeedback && (
                  <div
                    role="status"
                    className={`p-3 rounded-md border text-xs ${
                      forgotFeedback.type === 'ok'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-800'
                    }`}
                  >
                    {forgotFeedback.text}
                  </div>
                )}

                <form onSubmit={handleForgotSubmit} className="space-y-3">
                  <div>
                    <label
                      htmlFor="forgot-identifier"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      NISN / NIP / ID Pengguna
                    </label>
                    <input
                      id="forgot-identifier"
                      type="text"
                      value={forgotIdentifier}
                      onChange={(e) => setForgotIdentifier(e.target.value)}
                      placeholder="Contoh: 20261001"
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                      required
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="forgot-role"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        Peran Akun
                      </label>
                      <select
                        id="forgot-role"
                        value={forgotRole}
                        onChange={(e) => setForgotRole(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="Siswa">Siswa</option>
                        <option value="Guru">Guru / Wali Kelas / BK</option>
                        <option value="Orang Tua">Orang Tua / Wali</option>
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="forgot-note"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        Keterangan Singkat
                      </label>
                      <input
                        id="forgot-note"
                        type="text"
                        value={forgotNote}
                        onChange={(e) => setForgotNote(e.target.value)}
                        placeholder="Kelas / kontak wali"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={forgotLoading}
                    className="w-full py-2 px-3 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-md disabled:opacity-60"
                  >
                    {forgotLoading ? 'Mengirim Permintaan...' : 'Kirim Permintaan Reset Sandi'}
                  </button>
                </form>
              </div>
            )}

            <div className="mt-5 pt-4 border-t border-slate-200 text-xs text-slate-600 leading-relaxed">
              Siswa/Mahasiswa, Guru, dan Orang Tua dapat masuk bersamaan dari perangkat masing-masing menggunakan Kode (NISN/NIP) atau Nama Lengkap beserta kata sandi yang dibuat Administrator.
            </div>
          </div>
        </div>
      </main>

      <footer className="bg-white border-t border-slate-200 py-4 px-4 sm:px-6 text-center text-xs text-slate-600">
        {branding.footerText?.trim() || `${branding.portalTitle} · ${branding.schoolName}`}
      </footer>
    </div>
  );
}
