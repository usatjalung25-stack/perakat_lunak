import React, { useState } from 'react';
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
import { useBranding } from './BrandContext.tsx';

interface LoginResponse {
  token: string;
  user: PublicUser;
}

interface LoginPortalProps {
  onAuthenticated: (user: PublicUser) => void;
  sessionNotice?: string;
}

export function LoginPortal({ onAuthenticated, sessionNotice }: LoginPortalProps) {
  const { branding } = useBranding();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!identifier.trim() || !password) {
      setError('Masukkan NISN / NIP / ID Pengguna dan kata sandi.');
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

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F6F9]">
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

          <div className="text-xs text-slate-300 whitespace-nowrap shrink-0">
            {branding.academicTerm}
          </div>
        </div>
      </header>

      {/* Main Split Academic Portal */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Campus Banner & Role Architecture */}
        <div className="lg:col-span-7 space-y-6">
          <div className="relative rounded-lg overflow-hidden border border-slate-200 bg-slate-900">
            <img
              src="/src/assets/images/campus_portal_hero_1796636306839.jpg"
              alt="Gedung Kampus dan Lingkungan Sekolah"
              referrerPolicy="no-referrer"
              className="w-full h-64 sm:h-80 object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/95 via-slate-950/65 to-slate-950/15 flex flex-col justify-end p-6">
              <div className="text-xs font-medium text-amber-300 mb-1.5">
                {branding.schoolName} · Portal Akademik Terpadu
              </div>
              <h1 className="font-display font-bold text-2xl sm:text-3xl text-white leading-tight max-w-2xl">
                {branding.heroHeadline}
              </h1>
              <p className="text-sm text-slate-200 mt-2 max-w-xl leading-relaxed">
                Sistem terpadu bergaya E-Learning untuk presensi QR &amp; radius lokasi sekolah,
                pengajuan izin digital, notifikasi orang tua, pembinaan BK, serta pre-test dan pengumpulan tugas.
              </p>
            </div>
          </div>

          <section id="tentang-portal" className="bg-white border border-slate-200 rounded-lg p-6">
            <h2 className="font-display font-semibold text-base text-slate-900 mb-4">
              Hak Akses Portal Berdasarkan Peran
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div className="p-4 rounded-md bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2 font-semibold text-slate-900 mb-1">
                  <BookOpen className="w-4 h-4 text-[var(--brand-primary,#1D4ED8)]" aria-hidden="true" />
                  <span>Siswa / Mahasiswa</span>
                </div>
                <p className="text-slate-600 text-xs leading-relaxed">
                  Masuk dengan NISN. Mengakses presensi QR &amp; radius sekolah, pengajuan izin,
                  pengerjaan pre-test ber-timer, unggah tugas, serta pengumuman guru.
                </p>
              </div>

              <div className="p-4 rounded-md bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2 font-semibold text-slate-900 mb-1">
                  <UserCheck className="w-4 h-4 text-[var(--brand-primary,#1D4ED8)]" aria-hidden="true" />
                  <span>Guru, Wali Kelas &amp; Piket/BK</span>
                </div>
                <p className="text-slate-600 text-xs leading-relaxed">
                  Sesi QR Code dinamis 30 detik &amp; sandi acak, presensi kelas, persetujuan izin,
                  catatan BK, informasi siswa, serta pembuat soal pre-test dari file materi.
                </p>
              </div>

              <div className="p-4 rounded-md bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2 font-semibold text-slate-900 mb-1">
                  <Users className="w-4 h-4 text-[var(--brand-primary,#1D4ED8)]" aria-hidden="true" />
                  <span>Orang Tua / Wali</span>
                </div>
                <p className="text-slate-600 text-xs leading-relaxed">
                  Menerima pemberitahuan ketidakhadiran siswa secara langsung, memantau rekap kehadiran anak,
                  dan mengajukan izin sakit/keperluan dengan lampiran surat.
                </p>
              </div>

              <div className="p-4 rounded-md bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2 font-semibold text-slate-900 mb-1">
                  <ShieldCheck className="w-4 h-4 text-[var(--brand-primary,#1D4ED8)]" aria-hidden="true" />
                  <span>Admin Sekolah</span>
                </div>
                <p className="text-slate-600 text-xs leading-relaxed">
                  Pengaturan lokasi realtime Google Maps &amp; radius sekolah, kustomisasi tampilan &amp; logo,
                  kelola akun guru/siswa/kelas, serta laporan bulanan.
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
                1. Presensi siswa memvalidasi QR / sandi acak 30 detik dan batas radius sekolah.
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
                <p className="text-xs text-slate-500 mt-0.5">
                  Gunakan NISN, NIP, atau ID Pengguna terdaftar
                </p>
              </div>
              <Lock className="w-5 h-5 text-[var(--brand-primary,#1D4ED8)] shrink-0" aria-hidden="true" />
            </div>

            {(error || sessionNotice) && (
              <div
                role="alert"
                className={`mb-4 p-3 rounded-md border text-xs ${
                  error
                    ? 'bg-red-50 border-red-200 text-red-800'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                {error || sessionNotice}
              </div>
            )}

            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="login-identifier"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  NISN / NIP / ID Pengguna
                </label>
                <input
                  id="login-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="Masukkan NISN, NIP, atau ID Pengguna"
                  className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#1D4ED8)]"
                  autoComplete="username"
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Kata Sandi
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Masukkan kata sandi"
                    className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#1D4ED8)]"
                    autoComplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-700"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-sm font-semibold rounded-md transition-colors disabled:opacity-60"
              >
                {loading ? 'Memverifikasi...' : 'Masuk ke Portal'}
              </button>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-200 text-xs text-slate-500 leading-relaxed">
              Akses akun siswa, guru, dan orang tua dikelola langsung oleh Administrator sekolah melalui portal manajemen data induk.
            </div>
          </div>
        </div>
      </main>

      <footer className="bg-white border-t border-slate-200 py-4 px-4 sm:px-6 text-center text-xs text-slate-500">
        {branding.portalTitle} · {branding.schoolName}
      </footer>
    </div>
  );
}
