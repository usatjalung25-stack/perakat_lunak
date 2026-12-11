import React, { createContext, useContext } from 'react';
import type {
  BannerHeightPreset,
  BannerOverlayTone,
  BannerPhotoFit,
  BannerPhotoPosition,
  BannerPhotoStyle,
  PortalBranding,
  RolePortalTheme,
  RoleThemesConfig,
  UserRole,
} from '../shared/types.ts';

export const DEFAULT_BANNER_STYLE: Required<BannerPhotoStyle> = {
  fit: 'cover',
  position: 'center',
  overlayTone: 'theme',
  overlayOpacity: 70,
  height: 'normal',
};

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
    bannerFit: 'cover',
    bannerPosition: 'center',
    bannerOverlayTone: 'theme',
    bannerOverlayOpacity: 70,
    bannerHeight: 'normal',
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
    bannerFit: 'cover',
    bannerPosition: 'center',
    bannerOverlayTone: 'theme',
    bannerOverlayOpacity: 70,
    bannerHeight: 'normal',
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
    bannerFit: 'cover',
    bannerPosition: 'center',
    bannerOverlayTone: 'theme',
    bannerOverlayOpacity: 70,
    bannerHeight: 'normal',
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
    bannerFit: 'cover',
    bannerPosition: 'center',
    bannerOverlayTone: 'theme',
    bannerOverlayOpacity: 70,
    bannerHeight: 'normal',
  },
};

export function resolveRoleTheme(branding: PortalBranding, role: UserRole): RolePortalTheme {
  const base = DEFAULT_ROLE_THEMES[role];
  const custom = branding.roleThemes?.[role];
  const opacityRaw = custom?.bannerOverlayOpacity;
  const normalizedOpacity =
    typeof opacityRaw === 'number' && Number.isFinite(opacityRaw)
      ? Math.max(0, Math.min(90, Math.round(opacityRaw)))
      : base.bannerOverlayOpacity ?? 70;

  return {
    portalLabel: custom?.portalLabel?.trim() || base.portalLabel,
    welcomeTitle: custom?.welcomeTitle !== undefined ? custom.welcomeTitle : base.welcomeTitle,
    welcomeSubtitle: custom?.welcomeSubtitle !== undefined ? custom.welcomeSubtitle : base.welcomeSubtitle,
    primaryColor: custom?.primaryColor?.trim() || branding.primaryColor || base.primaryColor,
    sidebarColor: custom?.sidebarColor?.trim() || branding.sidebarColor || base.sidebarColor,
    pageBackgroundColor:
      custom?.pageBackgroundColor?.trim() || branding.pageBackgroundColor || base.pageBackgroundColor,
    bannerBackgroundUrl: custom?.bannerBackgroundUrl ?? base.bannerBackgroundUrl ?? '',
    bannerFit: custom?.bannerFit === 'contain' ? 'contain' : 'cover',
    bannerPosition:
      custom?.bannerPosition === 'top' ||
      custom?.bannerPosition === 'bottom' ||
      custom?.bannerPosition === 'left' ||
      custom?.bannerPosition === 'right'
        ? custom.bannerPosition
        : 'center',
    bannerOverlayTone:
      custom?.bannerOverlayTone === 'dark' ||
      custom?.bannerOverlayTone === 'light' ||
      custom?.bannerOverlayTone === 'none'
        ? custom.bannerOverlayTone
        : 'theme',
    bannerOverlayOpacity: normalizedOpacity,
    bannerHeight:
      custom?.bannerHeight === 'compact' || custom?.bannerHeight === 'tall'
        ? custom.bannerHeight
        : 'normal',
  };
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const cleaned = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [15, 42, 74];
  }
  return [
    parseInt(cleaned.slice(0, 2), 16),
    parseInt(cleaned.slice(2, 4), 16),
    parseInt(cleaned.slice(4, 6), 16),
  ];
}

function isLightHexColor(hex: string): boolean {
  const [r, g, b] = hexToRgbTuple(hex);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62;
}

const OBJECT_POSITION_MAP: Record<BannerPhotoPosition, string> = {
  center: 'center center',
  top: 'center top',
  bottom: 'center bottom',
  left: 'left center',
  right: 'right center',
};

export function resolveBannerVisuals(options: {
  fit?: BannerPhotoFit;
  position?: BannerPhotoPosition;
  overlayTone?: BannerOverlayTone;
  overlayOpacity?: number;
  height?: BannerHeightPreset;
  sidebarColor?: string;
  primaryColor?: string;
  hasImage?: boolean;
}) {
  const fit: BannerPhotoFit = options.fit === 'contain' ? 'contain' : 'cover';
  const position: BannerPhotoPosition = options.position ?? 'center';
  const overlayTone: BannerOverlayTone = options.overlayTone ?? 'theme';
  const opacityPct =
    typeof options.overlayOpacity === 'number' && Number.isFinite(options.overlayOpacity)
      ? Math.max(0, Math.min(90, Math.round(options.overlayOpacity)))
      : 70;
  const height: BannerHeightPreset = options.height ?? 'normal';
  const sidebarHex = options.sidebarColor || '#0F2A4A';
  const primaryHex = options.primaryColor || '#0F2A4A';
  const hasImage = Boolean(options.hasImage);

  const [sr, sg, sb] = hexToRgbTuple(sidebarHex);
  const [pr, pg, pb] = hexToRgbTuple(primaryHex);
  const alpha = opacityPct / 100;

  let overlayBackground: string;
  let isLightText = true;

  if (!hasImage) {
    // Pure gradient banner without image: preserve crisp contrast based on theme color
    isLightText = !isLightHexColor(sidebarHex);
    overlayBackground =
      overlayTone === 'dark'
        ? `linear-gradient(135deg, rgba(15, 23, 42, ${Math.max(0.35, alpha * 0.6)}) 0%, rgba(15, 23, 42, ${alpha * 0.25}) 100%)`
        : overlayTone === 'light'
          ? 'linear-gradient(135deg, rgba(248, 250, 252, 0.85) 0%, rgba(241, 245, 249, 0.72) 100%)'
          : 'linear-gradient(135deg, rgba(15, 23, 42, 0.14) 0%, rgba(15, 23, 42, 0.04) 100%)';
    if (overlayTone === 'light') isLightText = false;
    if (overlayTone === 'dark') isLightText = true;
  } else if (overlayTone === 'theme') {
    const startAlpha = Math.min(0.96, alpha + 0.18);
    const midAlpha = Math.max(0.2, alpha * 0.82);
    const endAlpha = Math.max(0.08, alpha * 0.42);
    overlayBackground = `linear-gradient(95deg, rgba(${sr}, ${sg}, ${sb}, ${startAlpha.toFixed(2)}) 0%, rgba(${pr}, ${pg}, ${pb}, ${midAlpha.toFixed(2)}) 58%, rgba(${pr}, ${pg}, ${pb}, ${endAlpha.toFixed(2)}) 100%)`;
    isLightText = !(alpha >= 0.45 && isLightHexColor(sidebarHex));
  } else if (overlayTone === 'light') {
    const startAlpha = Math.min(0.95, alpha + 0.15);
    const endAlpha = Math.max(0.2, alpha * 0.55);
    overlayBackground = `linear-gradient(95deg, rgba(248, 250, 252, ${startAlpha.toFixed(2)}) 0%, rgba(241, 245, 249, ${endAlpha.toFixed(2)}) 100%)`;
    isLightText = false;
  } else if (overlayTone === 'none') {
    const bottomFade = Math.min(0.55, Math.max(0.18, alpha * 0.45));
    overlayBackground = `linear-gradient(180deg, rgba(15, 23, 42, 0.04) 0%, rgba(15, 23, 42, ${bottomFade.toFixed(2)}) 100%)`;
    isLightText = true;
  } else {
    // 'dark'
    const startAlpha = Math.min(0.96, alpha + 0.18);
    const midAlpha = Math.max(0.2, alpha * 0.78);
    const endAlpha = Math.max(0.1, alpha * 0.4);
    overlayBackground = `linear-gradient(95deg, rgba(15, 23, 42, ${startAlpha.toFixed(2)}) 0%, rgba(15, 23, 42, ${midAlpha.toFixed(2)}) 58%, rgba(15, 23, 42, ${endAlpha.toFixed(2)}) 100%)`;
    isLightText = true;
  }

  const roleMinHeightClass =
    height === 'compact'
      ? 'min-h-[104px]'
      : height === 'tall'
        ? 'min-h-[196px]'
        : 'min-h-[136px]';

  const heroHeightClass =
    height === 'compact'
      ? 'h-52 sm:h-60'
      : height === 'tall'
        ? 'h-72 sm:h-96'
        : 'h-64 sm:h-80';

  const previewRoleMinHeightClass =
    height === 'compact'
      ? 'min-h-[84px]'
      : height === 'tall'
        ? 'min-h-[144px]'
        : 'min-h-[108px]';

  const previewHeroHeightClass =
    height === 'compact'
      ? 'h-32'
      : height === 'tall'
        ? 'h-52'
        : 'h-40';

  return {
    fit,
    objectFitClass: fit === 'contain' ? 'object-contain' : 'object-cover',
    objectPosition: OBJECT_POSITION_MAP[position] ?? 'center center',
    overlayBackground,
    isLightText,
    roleMinHeightClass,
    heroHeightClass,
    previewRoleMinHeightClass,
    previewHeroHeightClass,
    containerBackground: `linear-gradient(135deg, ${sidebarHex} 0%, ${primaryHex} 100%)`,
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
  heroBannerStyle: {
    fit: 'cover',
    position: 'center',
    overlayTone: 'dark',
    overlayOpacity: 70,
    height: 'normal',
  },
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
