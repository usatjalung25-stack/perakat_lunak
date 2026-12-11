import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  LogOut,
  Menu,
  X,
  XCircle,
} from 'lucide-react';
import type { PublicUser } from '../shared/types.ts';
import { resolveBannerVisuals, resolveRoleTheme, useBranding } from './BrandContext.tsx';

export function AcademicCrest({
  className = 'w-9 h-9',
  logoUrl,
}: {
  className?: string;
  logoUrl?: string;
}) {
  const { branding } = useBranding();
  const effectiveLogo = logoUrl !== undefined ? logoUrl : branding.logoUrl;

  if (effectiveLogo) {
    return (
      <img
        src={effectiveLogo}
        alt={`Logo ${branding.schoolName}`}
        className={`${className} rounded-md object-contain bg-white/95 p-0.5 shrink-0`}
      />
    );
  }

  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect x="2" y="2" width="36" height="36" rx="6" fill="#0F2A4A" />
      <path
        d="M20 7L31 11.5V20.5C31 26.8 26.3 31.7 20 33.5C13.7 31.7 9 26.8 9 20.5V11.5L20 7Z"
        stroke="#F59E0B"
        strokeWidth="1.75"
        fill="#163A66"
      />
      <path
        d="M14 16.5C16.2 15.6 18.2 15.8 20 17C21.8 15.8 23.8 15.6 26 16.5V24.5C23.8 23.7 21.8 23.9 20 25C18.2 23.9 16.2 23.7 14 24.5V16.5Z"
        fill="#FFFFFF"
      />
      <path d="M20 17V25" stroke="#0F2A4A" strokeWidth="1.5" />
    </svg>
  );
}

export interface PasswordInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  wrapperClassName?: string;
}

export function PasswordInput({
  className = 'w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0F2A4A]',
  wrapperClassName = '',
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className={`relative ${wrapperClassName}`}>
      <input
        {...props}
        type={visible ? 'text' : 'password'}
        className={`${className} pr-10 focus:outline-none focus:ring-2 focus:ring-[#0F2A4A]`}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
        className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 focus:outline-none"
      >
        {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  );
}

export function StatusTag({
  status,
}: {
  status: string;
}) {
  const normalized = status.toLowerCase();
  if (
    normalized === 'hadir' ||
    normalized === 'disetujui' ||
    normalized === 'selesai' ||
    normalized.startsWith('dinilai') ||
    normalized === 'terkumpul' ||
    normalized.startsWith('dalam radius')
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-semibold rounded border border-emerald-200 bg-emerald-50 text-emerald-800 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }
  if (
    normalized === 'izin' ||
    normalized === 'sakit' ||
    normalized === 'menunggu' ||
    normalized === 'terlambat' ||
    normalized.includes('terlambat')
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-semibold rounded border border-amber-200 bg-amber-50 text-amber-800 whitespace-nowrap">
        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }
  if (
    normalized === 'alpa' ||
    normalized === 'ditolak' ||
    normalized === 'perlu pembinaan' ||
    normalized.startsWith('di luar radius')
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-semibold rounded border border-red-200 bg-red-50 text-red-800 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-semibold rounded border border-slate-200 bg-slate-100 text-slate-800 whitespace-nowrap">
      <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{status}</span>
    </span>
  );
}

export interface NavItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  badgeCount?: number;
}

interface PortalShellProps {
  user: PublicUser;
  schoolName: string;
  academicTerm: string;
  roleTitle: string;
  navItems: NavItem[];
  activeTab: string;
  onSelectTab: (id: string) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export function PortalShell({
  user,
  schoolName,
  academicTerm,
  roleTitle,
  navItems,
  activeTab,
  onSelectTab,
  onLogout,
  children,
}: PortalShellProps) {
  const { branding } = useBranding();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [bannerImgFailed, setBannerImgFailed] = useState(false);
  const currentNav = navItems.find((n) => n.id === activeTab);
  const roleTheme = resolveRoleTheme(branding, user.role);
  const effectiveRoleTitle = roleTheme.portalLabel || roleTitle;
  const effectiveFooter = branding.footerText?.trim() || schoolName;
  const rawBannerUrl = roleTheme.bannerBackgroundUrl ?? '';
  const hasBannerImage = Boolean(rawBannerUrl) && rawBannerUrl !== 'none' && !bannerImgFailed;
  const bannerVisuals = resolveBannerVisuals({
    fit: roleTheme.bannerFit,
    position: roleTheme.bannerPosition,
    overlayTone: roleTheme.bannerOverlayTone,
    overlayOpacity: roleTheme.bannerOverlayOpacity,
    height: roleTheme.bannerHeight,
    sidebarColor: roleTheme.sidebarColor,
    primaryColor: roleTheme.primaryColor,
    hasImage: hasBannerImage,
  });

  useEffect(() => {
    setBannerImgFailed(false);
  }, [rawBannerUrl]);

  return (
    <div className="min-h-screen flex bg-[var(--brand-bg,#F4F6F9)] text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 bg-[var(--brand-sidebar,#0F2A4A)] text-slate-100 border-r border-slate-800 no-print">
        <div className="px-5 py-4 border-b border-white/10 flex items-center gap-3">
          <AcademicCrest className="w-9 h-9 shrink-0" />
          <div className="min-w-0">
            <div className="font-display font-bold text-sm tracking-tight text-white truncate">
              {branding.portalTitle}
            </div>
            <div className="text-xs text-slate-300 truncate">{effectiveRoleTitle}</div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Menu utama portal">
          {navItems.map((item) => {
            const active = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-md text-sm font-medium transition-colors text-left ${
                  active
                    ? 'bg-[var(--brand-primary,#0F2A4A)] text-white'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span className="shrink-0">{item.icon}</span>
                  <span className="truncate">{item.label}</span>
                </span>
                {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                  <span className="px-1.5 py-0.5 text-xs font-mono tabular-nums bg-amber-400 text-slate-950 font-semibold rounded">
                    {item.badgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10 text-xs text-slate-300 space-y-1">
          <div className="font-medium text-white truncate">{effectiveFooter}</div>
          <div className="text-slate-400 truncate">{academicTerm}</div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[80vw] bg-[var(--brand-sidebar,#0F2A4A)] text-slate-100 flex flex-col">
            <div className="px-4 py-4 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                <AcademicCrest className="w-8 h-8" />
                <span className="font-display font-bold text-sm text-white truncate">{branding.portalTitle}</span>
              </div>
              <button
                type="button"
                aria-label="Tutup menu"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 rounded text-slate-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const active = item.id === activeTab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onSelectTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-md text-sm font-medium ${
                      active ? 'bg-[var(--brand-primary,#0F2A4A)] text-white' : 'text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                      <span className="px-1.5 py-0.5 text-xs font-mono tabular-nums bg-amber-400 text-slate-950 font-semibold rounded">
                        {item.badgeCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb left, user + 1 primary action right */}
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Buka menu navigasi"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline font-display font-semibold text-slate-900 whitespace-nowrap shrink-0">
                {effectiveRoleTitle}
              </span>
              <span className="hidden sm:inline text-slate-400" aria-hidden="true">/</span>
              <span className="font-display sm:font-sans font-semibold sm:font-normal text-slate-900 sm:text-slate-600 truncate">
                {currentNav?.label ?? 'Beranda'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <div className="hidden sm:block text-right">
              <div className="text-sm font-medium text-slate-900 leading-tight">{user.name}</div>
              <div className="text-xs text-slate-500 font-mono tabular-nums">
                {user.role === 'siswa' ? `NISN ${user.nisnOrNip}` : user.nisnOrNip}
                {user.className ? ` · ${user.className}` : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Keluar</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 pb-24 lg:pb-8 max-w-6xl w-full mx-auto space-y-5">
          {(roleTheme.welcomeTitle || roleTheme.welcomeSubtitle) && (
            <section
              className={`relative rounded-lg overflow-hidden border border-slate-200 no-print flex ${bannerVisuals.roleMinHeightClass} ${
                bannerVisuals.isLightText ? 'text-white' : 'text-slate-900'
              }`}
              style={{
                background: bannerVisuals.containerBackground,
              }}
            >
              {hasBannerImage && (
                <img
                  src={rawBannerUrl}
                  alt={roleTheme.welcomeTitle || effectiveRoleTitle}
                  referrerPolicy="no-referrer"
                  onError={() => setBannerImgFailed(true)}
                  className={`absolute inset-0 w-full h-full ${bannerVisuals.objectFitClass}`}
                  style={{ objectPosition: bannerVisuals.objectPosition }}
                />
              )}
              <div
                className="relative w-full px-5 py-4 flex flex-wrap items-end sm:items-center justify-between gap-4"
                style={{ background: bannerVisuals.overlayBackground }}
              >
                <div className="min-w-0 max-w-2xl space-y-1">
                  <div
                    className={`text-xs font-semibold ${
                      bannerVisuals.isLightText ? 'text-amber-300' : 'text-slate-700'
                    }`}
                  >
                    {schoolName} · {effectiveRoleTitle}
                  </div>
                  {roleTheme.welcomeTitle && (
                    <h1
                      className={`font-display font-bold text-base sm:text-xl leading-snug ${
                        bannerVisuals.isLightText ? 'text-white' : 'text-slate-950'
                      }`}
                    >
                      {roleTheme.welcomeTitle}
                    </h1>
                  )}
                  {roleTheme.welcomeSubtitle && (
                    <p
                      className={`text-xs leading-relaxed ${
                        bannerVisuals.isLightText ? 'text-slate-100' : 'text-slate-700'
                      }`}
                    >
                      {roleTheme.welcomeSubtitle}
                    </p>
                  )}
                </div>
                <div
                  className={`text-left sm:text-right text-xs shrink-0 space-y-0.5 ${
                    bannerVisuals.isLightText ? 'text-slate-200' : 'text-slate-700'
                  }`}
                >
                  <div
                    className={`font-semibold ${
                      bannerVisuals.isLightText ? 'text-white' : 'text-slate-950'
                    }`}
                  >
                    Selamat datang, {user.name}
                  </div>
                  <div className="font-mono tabular-nums">
                    {user.role === 'siswa' ? `NISN ${user.nisnOrNip}` : user.nisnOrNip}
                    {user.className ? ` · Kelas ${user.className}` : ''}
                  </div>
                  <div>{academicTerm}</div>
                </div>
              </div>
            </section>
          )}
          {children}
        </main>

        {/* Mobile Fixed Bottom Navigation Bar */}
        <nav
          aria-label="Navigasi cepat bawah"
          className="fixed bottom-0 inset-x-0 z-40 lg:hidden bg-white border-t border-slate-200 shadow-lg no-print"
        >
          <div className="flex items-stretch justify-around overflow-x-auto">
            {navItems.slice(0, 5).map((item) => {
              const active = item.id === activeTab;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`relative flex-1 min-w-[64px] flex flex-col items-center justify-center gap-1 py-2 px-1.5 text-[11px] font-semibold transition-colors ${
                    active
                      ? 'text-[var(--brand-primary,#0F2A4A)] bg-blue-50/70 border-t-2 border-[var(--brand-primary,#0F2A4A)]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span className="relative">
                    {item.icon}
                    {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                      <span className="absolute -top-1.5 -right-2 px-1 min-w-[16px] h-4 flex items-center justify-center rounded-full bg-amber-400 text-slate-950 text-[10px] font-mono font-bold">
                        {item.badgeCount}
                      </span>
                    )}
                  </span>
                  <span className="truncate max-w-[76px] leading-tight">
                    {item.label.split(' ')[0]}
                  </span>
                </button>
              );
            })}
            {navItems.length > 5 && (
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="flex-1 min-w-[56px] flex flex-col items-center justify-center gap-1 py-2 px-1.5 text-[11px] font-semibold text-slate-600 hover:text-slate-900"
              >
                <Menu className="w-4 h-4" />
                <span>Menu</span>
              </button>
            )}
          </div>
        </nav>
      </div>
    </div>
  );
}
