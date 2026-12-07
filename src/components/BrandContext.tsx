import React, { createContext, useContext } from 'react';
import type { PortalBranding } from '../shared/types.ts';

export const DEFAULT_BRANDING: PortalBranding = {
  schoolName: 'SMK Teknologi Informatika UTDI',
  academicTerm: 'Semester Gasal 2026/2027',
  portalTitle: 'SIAKAD E-Learning',
  heroHeadline: 'Portal Presensi, Perizinan & Pembelajaran Digital',
  heroDescription:
    'Sistem terpadu bergaya E-Learning untuk presensi QR & radius lokasi sekolah, pengajuan izin digital, notifikasi orang tua, pembinaan BK, serta pre-test dan pengumpulan tugas.',
  heroBackgroundUrl: '',
  pageBackgroundColor: '#F4F6F9',
  primaryColor: '#0F2A4A',
  sidebarColor: '#0F2A4A',
  logoUrl: '',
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
