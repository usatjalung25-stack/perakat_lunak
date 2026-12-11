import React, { createContext, useContext } from 'react';
import type { PortalBranding, RolePortalTheme, RoleThemesConfig, UserRole } from '../shared/types.ts';

export const DEFAULT_ROLE_THEMES: RoleThemesConfig = {
  siswa: {
    portalLabel: 'Portal Siswa / Mahasiswa',
    welcomeTitle: 'Ruang Belajar & Presensi Siswa',
    welcomeSubtitle:
      'Masuk dengan NISN untuk presensi QR & radius sekolah, pengajuan izin, pre-test ber-timer, unggah tugas, dan pengumuman guru.',
    primaryColor: '#0F2A4A',
    sidebarColor: '#0F2A4A',
    pageBackgroundColor: '#F4F6F9',
    bannerBackgroundUrl: '',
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
  },
};

export function resolveRoleTheme(branding: PortalBranding, role: UserRole): RolePortalTheme {
  const base = DEFAULT_ROLE_THEMES[role];
  const custom = branding.roleThemes?.[role];
  return {
    portalLabel: custom?.portalLabel?.trim() || base.portalLabel,
    welcomeTitle: custom?.welcomeTitle !== undefined ? custom.welcomeTitle : base.welcomeTitle,
    welcomeSubtitle: custom?.welcomeSubtitle !== undefined ? custom.welcomeSubtitle : base.welcomeSubtitle,
    primaryColor: custom?.primaryColor?.trim() || branding.primaryColor || base.primaryColor,
    sidebarColor: custom?.sidebarColor?.trim() || branding.sidebarColor || base.sidebarColor,
    pageBackgroundColor:
      custom?.pageBackgroundColor?.trim() || branding.pageBackgroundColor || base.pageBackgroundColor,
    bannerBackgroundUrl: custom?.bannerBackgroundUrl ?? base.bannerBackgroundUrl ?? '',
  };
}

export const DEFAULT_BRANDING: PortalBranding = {
  schoolName: 'SMK Teknologi Informatika UTDI',
  academicTerm: 'Semester Gasal 2026/2027',
  portalTitle: 'SIAKAD E-Learning',
  heroHeadline: 'Portal Presensi, Perizinan & Pembelajaran Digital',
  heroDescription:
    'Sistem terpadu bergaya E-Learning untuk presensi QR & radius lokasi sekolah, pengajuan izin digital, notifikasi orang tua, pembinaan BK, serta pre-test dan pengumpulan tugas.',
  heroBackgroundUrl: '',
  footerText: '',
  pageBackgroundColor: '#F4F6F9',
  primaryColor: '#0F2A4A',
  sidebarColor: '#0F2A4A',
  logoUrl: '',
  roleThemes: DEFAULT_ROLE_THEMES,
};

interface BrandContextValue {
  branding: PortalBranding;
  refreshBranding: () => Promise<void>;
}

const BrandContext = createContext<BrandContextValue>({
  branding: DEFAULT_BRANDING,
  refreshBranding: async () => {},
});

export function BrandProvider({
  branding,
  refreshBranding,
  children,
}: BrandContextValue & { children: React.ReactNode }) {
  return (
    <BrandContext.Provider value={{ branding, refreshBranding }}>
      {children}
    </BrandContext.Provider>
  );
}

export function useBranding(): BrandContextValue {
  return useContext(BrandContext);
}
