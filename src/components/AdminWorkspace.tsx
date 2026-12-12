import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  AlertTriangle,
  BookOpenCheck,
  Check,
  Clock,
  Database,
  Download,
  FileText,
  HardDrive,
  ImagePlus,
  KeyRound,
  LayoutDashboard,
  MapPin,
  Palette,
  Pencil,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  apiRequest,
  clearLegacyAdminDeviceSnapshots,
  downloadAdminDatabaseBackup,
  downloadAuthenticatedUpload,
  downloadCsv,
  readFileAsBase64,
  readStoredTab,
  setAuthToken,
  writeStoredTab,
} from '../api/client.ts';
import defaultHeroCampusImg from '../assets/images/campus_portal_hero_1796636306839.jpg';
import {
  signInWithGoogleForFirebase,
  signOutFromFirebase,
  subscribeFirebaseAuth,
} from '../firebase/client.ts';
import {
  computeAdminSyncFingerprint,
  loadAdminDataFromFirestore,
  syncAdminDataToFirestore,
  type AdminSyncPayload,
} from '../firebase/adminSync.ts';
import { formatSchoolYmd, type ClassRecapRow } from '../shared/domain.ts';
import type {
  AnnouncementItem,
  AttendanceRecord,
  AttendanceStatus,
  BannerHeightPreset,
  BannerOverlayTone,
  BannerPhotoFit,
  BannerPhotoPosition,
  BannerPhotoStyle,
  Classroom,
  CounselingRecord,
  LearningTask,
  LeaveRequest,
  ParentRecord,
  PasswordResetRequest,
  PublicUser,
  RolePortalTheme,
  RoleThemesConfig,
  ScheduleItem,
  SchoolGeofenceSettings,
  TaskSubmission,
  UserAccount,
  UserRole,
} from '../shared/types.ts';
import { AcademicCrest, PasswordInput, PortalShell, StatusTag, type NavItem } from './AcademicLogo.tsx';
import {
  DEFAULT_BANNER_STYLE,
  DEFAULT_BRANDING,
  DEFAULT_ROLE_THEMES,
  resolveBannerVisuals,
  useBranding,
} from './BrandContext.tsx';
import { PretestBuilderPanel } from './PretestBuilderPanel.tsx';
import { SchoolLocationMap } from './SchoolLocationMap.tsx';

interface AdminStudent {
  nis: string;
  userId: string;
  classId: string;
  name: string;
  className: string;
  parentName: string;
  parentUsername?: string;
}

interface AdminTeacher {
  id: string;
  userId: string;
  nip: string;
  name: string;
  subRole: string;
  isHomeroom?: boolean;
  isPicketOrBk?: boolean;
  subjects?: string[];
}

interface AdminAttendanceRow extends AttendanceRecord {
  studentName: string;
  className: string;
  subject: string;
}

interface AdminTask extends LearningTask {
  submissions: TaskSubmission[];
}

interface AdminLeaveRow extends LeaveRequest {
  studentName: string;
  className: string;
}

interface AdminCounselingRow extends CounselingRecord {
  studentName: string;
  className: string;
}

interface AdminDashboardData {
  persistenceMode?: 'postgres' | 'redis' | 'local-file' | 'tmp-ephemeral';
  settings: SchoolGeofenceSettings;
  users: PublicUser[];
  classes: Classroom[];
  students: AdminStudent[];
  teachers: AdminTeacher[];
  parents?: ParentRecord[];
  schedules: ScheduleItem[];
  attendances: AdminAttendanceRow[];
  leaves?: AdminLeaveRow[];
  counselings?: AdminCounselingRow[];
  notificationsCount?: number;
  recaps: Array<{ classId: string; className: string; rows: ClassRecapRow[] }>;
  announcements?: AnnouncementItem[];
  tasks: AdminTask[];
  passwordResetRequests?: PasswordResetRequest[];
}

interface AdminWorkspaceProps {
  user: PublicUser;
  onLogout: () => void;
}

type DbTableKey =
  | 'all'
  | 'settings'
  | 'classes'
  | 'teachers'
  | 'students'
  | 'schedules'
  | 'attendances'
  | 'leaves'
  | 'counselings'
  | 'tasks'
  | 'announcements'
  | 'resets';

const ADMIN_TABS = ['ringkasan', 'database', 'radius', 'tampilan', 'tugas', 'master', 'laporan'] as const;

export function AdminWorkspace({ user, onLogout }: AdminWorkspaceProps) {
  const { branding, refreshBranding } = useBranding();
  const [activeTab, setActiveTabState] = useState(() => readStoredTab(user.id, ADMIN_TABS, 'ringkasan'));
  const setActiveTab = (tab: string) => {
    setActiveTabState(tab);
    writeStoredTab(user.id, tab);
  };
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const feedbackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (feedback && feedbackRef.current) {
      feedbackRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [feedback]);

  // Geofencing settings state
  const [schoolName, setSchoolName] = useState('');
  const [academicTerm, setAcademicTerm] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [radiusMeters, setRadiusMeters] = useState('150');
  const [strictGeofence, setStrictGeofence] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // Appearance, background, per-role themes & logo customization state
  const [appearanceScope, setAppearanceScope] = useState<'global' | UserRole>('global');
  const [portalTitle, setPortalTitle] = useState('');
  const [heroHeadline, setHeroHeadline] = useState('');
  const [heroDescription, setHeroDescription] = useState('');
  const [footerText, setFooterText] = useState('');
  const [primaryColor, setPrimaryColor] = useState('#0F2A4A');
  const [sidebarColor, setSidebarColor] = useState('#0F2A4A');
  const [pageBackgroundColor, setPageBackgroundColor] = useState('#F4F6F9');
  const [logoFile, setLogoFile] = useState<{ name: string; base64: string } | null>(null);
  const [heroBgFile, setHeroBgFile] = useState<{ name: string; base64: string } | null>(null);
  const [heroBgMode, setHeroBgMode] = useState<'default' | 'gradient' | 'custom'>('default');
  const [heroBannerStyle, setHeroBannerStyle] = useState<BannerPhotoStyle>(() => ({
    ...DEFAULT_BANNER_STYLE,
    overlayTone: 'dark',
  }));
  const [roleThemes, setRoleThemes] = useState<RoleThemesConfig>(() => ({
    siswa: { ...DEFAULT_ROLE_THEMES.siswa },
    guru: { ...DEFAULT_ROLE_THEMES.guru },
    orang_tua: { ...DEFAULT_ROLE_THEMES.orang_tua },
    admin: { ...DEFAULT_ROLE_THEMES.admin },
  }));
  const [roleBannerFiles, setRoleBannerFiles] = useState<
    Partial<Record<UserRole, { name: string; base64: string }>>
  >({});
  const [savingAppearance, setSavingAppearance] = useState(false);

  // Admin attendance entry within radius
  const [attNis, setAttNis] = useState('');
  const [attScheduleId, setAttScheduleId] = useState('');
  const [attDate, setAttDate] = useState(formatSchoolYmd());
  const [attStatus, setAttStatus] = useState<AttendanceStatus>('Hadir');
  const [attNote, setAttNote] = useState('');
  const [savingAtt, setSavingAtt] = useState(false);

  // Pretest & Tugas expanded state
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  // Master data forms
  const [newTeacherNip, setNewTeacherNip] = useState('');
  const [newTeacherName, setNewTeacherName] = useState('');
  const [newTeacherPass, setNewTeacherPass] = useState('');
  const [newTeacherHomeroom, setNewTeacherHomeroom] = useState(true);
  const [newTeacherPicket, setNewTeacherPicket] = useState(false);

  const [newNis, setNewNis] = useState('');
  const [newStuName, setNewStuName] = useState('');
  const [newStuClassId, setNewStuClassId] = useState('');
  const [newStuPass, setNewStuPass] = useState('');
  const [newParentName, setNewParentName] = useState('');
  const [newParentUsername, setNewParentUsername] = useState('');
  const [newParentPass, setNewParentPass] = useState('');

  const [newClassName, setNewClassName] = useState('');
  const [newClassHomeroom, setNewClassHomeroom] = useState('');

  const [newSchClassId, setNewSchClassId] = useState('');
  const [newSchTeacherId, setNewSchTeacherId] = useState('');
  const [newSchSubject, setNewSchSubject] = useState('');
  const [newSchDay, setNewSchDay] = useState('Senin');
  const [newSchTime, setNewSchTime] = useState('07:30 - 09:00');
  const [newSchRoom, setNewSchRoom] = useState('Lab Komputer 1');

  const [resetUserId, setResetUserId] = useState('');
  const [resetPassValue, setResetPassValue] = useState('');

  const [adminCurrentPass, setAdminCurrentPass] = useState('');
  const [adminNewPass, setAdminNewPass] = useState('');
  const [adminConfirmPass, setAdminConfirmPass] = useState('');

  // Recap filter & inline edit/delete states
  const [recapClassId, setRecapClassId] = useState('');
  const settingsHydratedRef = useRef(false);

  const [savingTeacher, setSavingTeacher] = useState(false);
  const [savingStudent, setSavingStudent] = useState(false);
  const [savingClass, setSavingClass] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [savingReset, setSavingReset] = useState(false);
  const [savingAdminPass, setSavingAdminPass] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const [editingClassId, setEditingClassId] = useState<string | null>(null);
  const [editClassName, setEditClassName] = useState('');
  const [editClassHomeroom, setEditClassHomeroom] = useState('');

  const [editingTeacherId, setEditingTeacherId] = useState<string | null>(null);
  const [editTeacherNip, setEditTeacherNip] = useState('');
  const [editTeacherName, setEditTeacherName] = useState('');
  const [editTeacherHomeroom, setEditTeacherHomeroom] = useState(true);
  const [editTeacherPicket, setEditTeacherPicket] = useState(false);

  const [editingStudentNis, setEditingStudentNis] = useState<string | null>(null);
  const [editStudentName, setEditStudentName] = useState('');
  const [editStudentClassId, setEditStudentClassId] = useState('');
  const [editStudentParentName, setEditStudentParentName] = useState('');

  // Directory search & inspection state
  const [teacherSearch, setTeacherSearch] = useState('');
  const [inspectedTeacherId, setInspectedTeacherId] = useState<string | null>(null);
  const [studentSearch, setStudentSearch] = useState('');
  const [studentClassFilter, setStudentClassFilter] = useState('ALL');
  const [inspectedStudentNis, setInspectedStudentNis] = useState<string | null>(null);

  // Live database viewer state
  const [dbTable, setDbTable] = useState<DbTableKey>('all');
  const [dbSearch, setDbSearch] = useState('');
  const [dbLastRefreshedAt, setDbLastRefreshedAt] = useState<string>('');

  // Firebase Firestore cloud persistence & Laptop JSON database state
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [firebaseReady, setFirebaseReady] = useState(false);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudLastSyncAt, setCloudLastSyncAt] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [downloadingDbFile, setDownloadingDbFile] = useState(false);
  const [importingDbFile, setImportingDbFile] = useState(false);
  const [dbFileError, setDbFileError] = useState<string | null>(null);
  const [cloudBundle, setCloudBundle] = useState<{ users: UserAccount[]; parents: ParentRecord[] }>({
    users: [],
    parents: [],
  });
  const lastSyncedFingerprintRef = useRef<string>('');
  const cloudHydratedRef = useRef<boolean>(false);

  const loadData = useCallback(async (options?: { syncForms?: boolean }) => {
    setLoadError(null);
    try {
      const [res, bundle] = await Promise.all([
        apiRequest<AdminDashboardData>('/api/admin/dashboard'),
        apiRequest<{ users: UserAccount[]; parents: ParentRecord[] }>('/api/admin/cloud-bundle').catch(
          () => ({ users: [], parents: [] }),
        ),
      ]);
      setData(res);
      setCloudBundle(bundle);
      setDbLastRefreshedAt(new Date().toLocaleTimeString('id-ID'));

      if (!settingsHydratedRef.current || options?.syncForms) {
        setSchoolName(res.settings.schoolName);
        setAcademicTerm(res.settings.academicTerm);
        setLatitude(String(res.settings.latitude));
        setLongitude(String(res.settings.longitude));
        setRadiusMeters(String(res.settings.radiusMeters));
        setStrictGeofence(res.settings.strictGeofence);
        setPortalTitle(res.settings.portalTitle || 'SIAKAD E-Learning');
        setHeroHeadline(res.settings.heroHeadline || '');
        setHeroDescription(
          res.settings.heroDescription !== undefined
            ? res.settings.heroDescription
            : (DEFAULT_BRANDING.heroDescription ?? ''),
        );
        setFooterText(res.settings.footerText || '');
        setPrimaryColor(res.settings.primaryColor || '#0F2A4A');
        setSidebarColor(res.settings.sidebarColor || '#0F2A4A');
        setPageBackgroundColor(res.settings.pageBackgroundColor || '#F4F6F9');
        setHeroBgMode(
          res.settings.heroBackgroundUrl === 'none'
            ? 'gradient'
            : res.settings.heroBackgroundUrl
              ? 'custom'
              : 'default',
        );
        setHeroBannerStyle({
          ...DEFAULT_BANNER_STYLE,
          overlayTone: 'dark',
          ...(res.settings.heroBannerStyle ?? {}),
        });
        const mergedRoles: RoleThemesConfig = {
          siswa: { ...DEFAULT_ROLE_THEMES.siswa, ...(res.settings.roleThemes?.siswa ?? {}) },
          guru: { ...DEFAULT_ROLE_THEMES.guru, ...(res.settings.roleThemes?.guru ?? {}) },
          orang_tua: { ...DEFAULT_ROLE_THEMES.orang_tua, ...(res.settings.roleThemes?.orang_tua ?? {}) },
          admin: { ...DEFAULT_ROLE_THEMES.admin, ...(res.settings.roleThemes?.admin ?? {}) },
        };
        setRoleThemes(mergedRoles);
        settingsHydratedRef.current = true;
      }

      setAttNis((prev) =>
        prev && res.students.some((s) => s.nis === prev) ? prev : (res.students[0]?.nis ?? ''),
      );
      setAttScheduleId((prev) =>
        prev && res.schedules.some((sc) => sc.id === prev) ? prev : (res.schedules[0]?.id ?? ''),
      );
      setNewStuClassId((prev) =>
        prev && res.classes.some((c) => c.id === prev) ? prev : (res.classes[0]?.id ?? ''),
      );
      setNewClassHomeroom((prev) =>
        prev && res.teachers.some((t) => t.id === prev) ? prev : '',
      );
      setNewSchClassId((prev) =>
        prev && res.classes.some((c) => c.id === prev) ? prev : (res.classes[0]?.id ?? ''),
      );
      setNewSchTeacherId((prev) =>
        prev && res.teachers.some((t) => t.id === prev) ? prev : (res.teachers[0]?.id ?? ''),
      );
      setRecapClassId((prev) =>
        prev && res.recaps.some((r) => r.classId === prev) ? prev : (res.recaps[0]?.classId ?? ''),
      );
      const nonAdminUsers = res.users.filter((u) => u.role !== 'admin');
      setResetUserId((prev) =>
        prev && nonAdminUsers.some((u) => u.id === prev) ? prev : (nonAdminUsers[0]?.id ?? ''),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat dasbor Admin.';
      setLoadError(msg);
      setFeedback({ type: 'err', text: msg });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    clearLegacyAdminDeviceSnapshots();
    loadData();
  }, [loadData]);

  useEffect(() => {
    const unsub = subscribeFirebaseAuth((fbUser) => {
      setFirebaseUser(fbUser);
      setFirebaseReady(true);
      if (!fbUser) {
        cloudHydratedRef.current = false;
        lastSyncedFingerprintRef.current = '';
      }
    });
    return unsub;
  }, []);

  const buildSyncPayload = useCallback(
    (
      d: AdminDashboardData,
      bundle?: { users: UserAccount[]; parents: ParentRecord[] },
    ): AdminSyncPayload => {
      const activeBundle = bundle ?? cloudBundle;
      return {
        settings: d.settings,
        users: activeBundle.users,
        parents: activeBundle.parents.length > 0 ? activeBundle.parents : (d.parents ?? []),
        classes: d.classes,
        teachers: d.teachers,
        students: d.students,
        schedules: d.schedules,
        announcements: d.announcements ?? [],
        tasks: d.tasks,
        attendances: d.attendances,
      };
    },
    [cloudBundle],
  );

  const handleManualCloudRestore = useCallback(
    async (silentIfEmpty = false) => {
      if (!firebaseUser) return false;
      setCloudSyncing(true);
      setCloudError(null);
      try {
        const cloud = await loadAdminDataFromFirestore(firebaseUser);
        const hasCloudData =
          cloud.users.length > 0 ||
          cloud.parents.length > 0 ||
          cloud.classes.length > 0 ||
          cloud.teachers.length > 0 ||
          cloud.students.length > 0 ||
          cloud.schedules.length > 0 ||
          cloud.announcements.length > 0 ||
          cloud.tasks.length > 0 ||
          cloud.attendances.length > 0 ||
          cloud.settings !== null;

        if (!hasCloudData) {
          if (!silentIfEmpty) {
            setFeedback({
              type: 'err',
              text: 'Belum ada data tersimpan di database Firestore untuk dipulihkan.',
            });
          }
          return false;
        }

        await apiRequest('/api/admin/sync-firestore', {
          method: 'POST',
          body: JSON.stringify(cloud),
        });
        await refreshBranding();
        await loadData({ syncForms: true });
        setCloudLastSyncAt(new Date().toLocaleTimeString('id-ID'));
        setFeedback({
          type: 'ok',
          text: `Data dari Firebase Firestore berhasil dipulihkan (${cloud.classes.length} kelas, ${cloud.teachers.length} guru, ${cloud.students.length} siswa, ${cloud.parents.length} orang tua/wali, ${cloud.tasks.length} tugas). Seluruh akun Admin, Guru, Siswa, dan Orang Tua/Wali otomatis aktif & siap login dengan kata sandi masing-masing.`,
        });
        return true;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Gagal membaca data dari Firebase Firestore.';
        setCloudError(msg);
        if (!silentIfEmpty) {
          setFeedback({ type: 'err', text: msg });
        }
        return false;
      } finally {
        setCloudSyncing(false);
      }
    },
    [firebaseUser, loadData, refreshBranding],
  );

  const handleManualCloudPush = useCallback(async () => {
    if (!firebaseUser || !data) return;
    setCloudSyncing(true);
    setCloudError(null);
    try {
      const freshBundle = await apiRequest<{ users: UserAccount[]; parents: ParentRecord[] }>(
        '/api/admin/cloud-bundle',
      ).catch(() => cloudBundle);
      setCloudBundle(freshBundle);
      const payload = buildSyncPayload(data, freshBundle);
      const fp = computeAdminSyncFingerprint(payload);
      await syncAdminDataToFirestore(firebaseUser, payload);
      lastSyncedFingerprintRef.current = fp;
      cloudHydratedRef.current = true;
      setCloudLastSyncAt(new Date().toLocaleTimeString('id-ID'));
      setFeedback({
        type: 'ok',
        text: 'Seluruh data Admin (termasuk akun login Guru, Siswa, Orang Tua/Wali & tampilan) berhasil disimpan permanen ke Firebase Firestore.',
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal menyimpan data ke Firebase Firestore.';
      setCloudError(msg);
      setFeedback({ type: 'err', text: msg });
    } finally {
      setCloudSyncing(false);
    }
  }, [buildSyncPayload, cloudBundle, data, firebaseUser]);

  const handleDownloadDatabaseFile = useCallback(async () => {
    if (downloadingDbFile) return;
    setDownloadingDbFile(true);
    setDbFileError(null);
    setFeedback(null);
    try {
      const filename = `siakad-database-${formatSchoolYmd()}.json`;
      await downloadAdminDatabaseBackup(filename);
      setFeedback({
        type: 'ok',
        text: `File database lengkap (${filename}) berhasil diunduh ke laptop Anda, termasuk seluruh akun, data kelas/presensi, dan tampilan/foto web.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengunduh file database.';
      setDbFileError(msg);
      setFeedback({ type: 'err', text: msg });
    } finally {
      setDownloadingDbFile(false);
    }
  }, [downloadingDbFile]);

  const handleImportDatabaseFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;

      setDbFileError(null);
      setFeedback(null);
      if (file.size === 0) {
        setDbFileError('File database kosong.');
        return;
      }
      if (file.size > 28 * 1024 * 1024) {
        setDbFileError('Ukuran file database JSON maksimal 28 MB.');
        return;
      }

      setImportingDbFile(true);
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const hasValidShape =
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          (Boolean(parsed.settings && typeof parsed.settings === 'object') ||
            Array.isArray(parsed.users) ||
            Array.isArray(parsed.classes) ||
            Array.isArray(parsed.teachers) ||
            Array.isArray(parsed.students));
        if (!hasValidShape) {
          throw new Error('Isi file JSON bukan format database SIAKAD yang valid.');
        }

        const res = await apiRequest<{
          ok: boolean;
          token?: string;
          counts: {
            classes: number;
            teachers: number;
            students: number;
            parents?: number;
            schedules?: number;
            attendances: number;
          };
        }>('/api/admin/backup/restore', {
          method: 'POST',
          body: JSON.stringify({ backup: parsed }),
        });

        if (res.token) {
          setAuthToken(res.token);
        }
        settingsHydratedRef.current = false;
        lastSyncedFingerprintRef.current = '';
        cloudHydratedRef.current = true;
        setLogoFile(null);
        setHeroBgFile(null);
        setRoleBannerFiles({});
        await refreshBranding();
        await loadData({ syncForms: true });
        const parentCount = res.counts.parents ?? 0;
        const scheduleCount = res.counts.schedules ?? 0;
        setFeedback({
          type: 'ok',
          text: `Database "${file.name}" berhasil dimuat (${res.counts.teachers} guru, ${parentCount} orang tua/wali, ${res.counts.students} siswa, ${res.counts.classes} kelas, ${scheduleCount} jadwal pelajaran, ${res.counts.attendances} presensi). Seluruh akun siap login & tampilan/logo/foto web otomatis disesuaikan.`,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Gagal memuat file database JSON ke server.';
        setDbFileError(msg);
        setFeedback({ type: 'err', text: msg });
      } finally {
        setImportingDbFile(false);
      }
    },
    [loadData, refreshBranding],
  );

  // Auto-hydrate if server is fresh/empty, otherwise debounced auto-sync Admin changes to Firestore
  useEffect(() => {
    if (!firebaseReady || !firebaseUser || !data) return;

    let cancelled = false;
    const payload = buildSyncPayload(data, cloudBundle);
    const fingerprint = computeAdminSyncFingerprint(payload);

    if (!cloudHydratedRef.current) {
      const serverLooksEmpty =
        data.classes.length === 0 &&
        data.teachers.length === 0 &&
        data.students.length === 0 &&
        data.schedules.length === 0 &&
        data.tasks.length === 0;

      const bootstrap = async () => {
        if (serverLooksEmpty) {
          const restored = await handleManualCloudRestore(true);
          if (cancelled) return;
          cloudHydratedRef.current = true;
          if (restored) {
            return;
          }
        } else {
          cloudHydratedRef.current = true;
        }

        if (cancelled) return;
        setCloudSyncing(true);
        setCloudError(null);
        try {
          await syncAdminDataToFirestore(firebaseUser, payload);
          if (!cancelled) {
            lastSyncedFingerprintRef.current = fingerprint;
            setCloudLastSyncAt(new Date().toLocaleTimeString('id-ID'));
          }
        } catch (err) {
          if (!cancelled) {
            setCloudError(err instanceof Error ? err.message : 'Gagal sinkronisasi awal ke Firestore.');
          }
        } finally {
          if (!cancelled) setCloudSyncing(false);
        }
      };

      void bootstrap();
      return () => {
        cancelled = true;
      };
    }

    if (fingerprint === lastSyncedFingerprintRef.current) {
      return;
    }

    const timer = window.setTimeout(async () => {
      if (cancelled) return;
      setCloudSyncing(true);
      setCloudError(null);
      try {
        await syncAdminDataToFirestore(firebaseUser, payload);
        if (!cancelled) {
          lastSyncedFingerprintRef.current = fingerprint;
          setCloudLastSyncAt(new Date().toLocaleTimeString('id-ID'));
        }
      } catch (err) {
        if (!cancelled) {
          setCloudError(err instanceof Error ? err.message : 'Gagal menyimpan perubahan ke Firestore.');
        }
      } finally {
        if (!cancelled) setCloudSyncing(false);
      }
    }, 1000);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [buildSyncPayload, cloudBundle, data, firebaseReady, firebaseUser, handleManualCloudRestore]);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/settings/school', {
        method: 'PUT',
        body: JSON.stringify({
          schoolName,
          academicTerm,
          latitude: Number(latitude),
          longitude: Number(longitude),
          radiusMeters: Number(radiusMeters),
          strictGeofence,
        }),
      });
      await refreshBranding();
      await loadData({ syncForms: true });
      setFeedback({
        type: 'ok',
        text: `Pengaturan radius presensi sekolah (${radiusMeters} m) berhasil diperbarui.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan radius.',
      });
    } finally {
      setSavingSettings(false);
    }
  }

  function handleUseCurrentGps() {
    if (!navigator.geolocation) {
      setFeedback({ type: 'err', text: 'Peramban tidak mendukung deteksi GPS.' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatitude(pos.coords.latitude.toFixed(6));
        setLongitude(pos.coords.longitude.toFixed(6));
        setFeedback({ type: 'ok', text: 'Koordinat lokasi saat ini berhasil diisikan.' });
      },
      () => {
        setFeedback({ type: 'err', text: 'Gagal mengakses GPS peramban.' });
      },
    );
  }

  async function handleAdminCreateAttendance(e: React.FormEvent) {
    e.preventDefault();
    setSavingAtt(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/attendance', {
        method: 'POST',
        body: JSON.stringify({
          nis: attNis,
          scheduleId: attScheduleId,
          date: attDate,
          status: attStatus,
          latitude: Number(latitude),
          longitude: Number(longitude),
          note: attNote || `Penyesuaian Admin dalam radius (${radiusMeters} m)`,
        }),
      });
      setAttNote('');
      setFeedback({ type: 'ok', text: 'Catatan presensi dalam radius sekolah berhasil disimpan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan presensi.',
      });
    } finally {
      setSavingAtt(false);
    }
  }

  async function handleAdminUpdateAttendanceStatus(id: string, newStatus: AttendanceStatus) {
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/attendance/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          status: newStatus,
          latitude: Number(latitude),
          longitude: Number(longitude),
        }),
      });
      setFeedback({ type: 'ok', text: `Status presensi berhasil diubah menjadi ${newStatus}.` });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengubah status presensi.',
      });
    }
  }

  async function handleLogoFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) {
      setLogoFile(null);
      return;
    }
    try {
      const loaded = await readFileAsBase64(file, 2 * 1024 * 1024);
      setLogoFile({ name: loaded.name, base64: loaded.base64 });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal membaca berkas logo.',
      });
    }
  }

  async function handleHeroBgFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) {
      setHeroBgFile(null);
      return;
    }
    try {
      const loaded = await readFileAsBase64(file, 2 * 1024 * 1024);
      setHeroBgFile({ name: loaded.name, base64: loaded.base64 });
      setHeroBgMode('custom');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal membaca berkas gambar latar belakang.',
      });
    }
  }

  function updateHeroBannerStyleField<K extends keyof BannerPhotoStyle>(
    field: K,
    value: BannerPhotoStyle[K],
  ) {
    setHeroBannerStyle((prev) => ({
      ...prev,
      [field]: value,
    }));
  }

  function updateRoleThemeField<K extends keyof RolePortalTheme>(
    role: UserRole,
    field: K,
    value: RolePortalTheme[K],
  ) {
    setRoleThemes((prev) => ({
      ...prev,
      [role]: {
        ...prev[role],
        [field]: value,
      },
    }));
  }

  function applyHeroPhotoToRole(role: UserRole) {
    if (heroBgFile) {
      setRoleBannerFiles((prev) => ({
        ...prev,
        [role]: { name: heroBgFile.name, base64: heroBgFile.base64 },
      }));
      setFeedback({
        type: 'ok',
        text: 'Foto Halaman Masuk disalin ke header peran ini. Klik Simpan Semua Tampilan untuk menerapkan.',
      });
      return;
    }
    if (branding.heroBackgroundUrl && branding.heroBackgroundUrl !== 'none') {
      setRoleBannerFiles((prev) => {
        if (!prev[role]) return prev;
        const copy = { ...prev };
        delete copy[role];
        return copy;
      });
      updateRoleThemeField(role, 'bannerBackgroundUrl', branding.heroBackgroundUrl);
      setFeedback({
        type: 'ok',
        text: 'Foto Halaman Masuk diterapkan ke peran ini. Klik Simpan Semua Tampilan untuk menyimpan.',
      });
    }
  }

  function applyRolePhotoStyleToAll(sourceRole: UserRole) {
    const src = roleThemes[sourceRole];
    const pendingUpload = roleBannerFiles[sourceRole];
    setRoleThemes((prev) => {
      const next = { ...prev };
      for (const r of ['siswa', 'guru', 'orang_tua', 'admin'] as const) {
        next[r] = {
          ...prev[r],
          primaryColor: src.primaryColor,
          sidebarColor: src.sidebarColor,
          pageBackgroundColor: src.pageBackgroundColor,
          bannerBackgroundUrl: src.bannerBackgroundUrl,
          bannerFit: src.bannerFit,
          bannerPosition: src.bannerPosition,
          bannerOverlayTone: src.bannerOverlayTone,
          bannerOverlayOpacity: src.bannerOverlayOpacity,
          bannerHeight: src.bannerHeight,
        };
      }
      return next;
    });
    if (pendingUpload) {
      setRoleBannerFiles({
        siswa: pendingUpload,
        guru: pendingUpload,
        orang_tua: pendingUpload,
        admin: pendingUpload,
      });
    } else {
      setRoleBannerFiles({});
    }
    setFeedback({
      type: 'ok',
      text: 'Warna tema dan pengaturan gaya foto disamakan ke semua peran. Klik Simpan Semua Tampilan untuk menyimpan.',
    });
  }

  async function handleRoleBannerFileChange(
    role: UserRole,
    e: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) {
      setRoleBannerFiles((prev) => {
        const copy = { ...prev };
        delete copy[role];
        return copy;
      });
      return;
    }
    try {
      const loaded = await readFileAsBase64(file, 2 * 1024 * 1024);
      setRoleBannerFiles((prev) => ({
        ...prev,
        [role]: { name: loaded.name, base64: loaded.base64 },
      }));
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal membaca berkas banner peran.',
      });
    }
  }

  async function handleResetRoleTheme(role: UserRole) {
    const resetTarget: RoleThemesConfig = {
      ...roleThemes,
      [role]: { ...DEFAULT_ROLE_THEMES[role] },
    };
    setRoleThemes(resetTarget);
    setRoleBannerFiles((prev) => {
      if (!prev[role]) return prev;
      const copy = { ...prev };
      delete copy[role];
      return copy;
    });
    setSavingAppearance(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/settings/appearance', {
        method: 'PUT',
        body: JSON.stringify({
          roleThemes: resetTarget,
          roleBannerTarget: role,
          resetRoleBanner: true,
        }),
      });
      await refreshBranding();
      await loadData({ syncForms: true });
      setFeedback({ type: 'ok', text: `Tampilan portal ${role.replace('_', ' ')} dikembalikan ke bawaan.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mereset tampilan peran.',
      });
    } finally {
      setSavingAppearance(false);
    }
  }

  async function handleSaveAppearance(e: React.FormEvent) {
    e.preventDefault();
    setSavingAppearance(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/settings/appearance', {
        method: 'PUT',
        body: JSON.stringify({
          portalTitle,
          heroHeadline,
          heroDescription,
          footerText,
          schoolName,
          academicTerm,
          primaryColor,
          sidebarColor,
          pageBackgroundColor,
          logoName: logoFile?.name,
          logoBase64: logoFile?.base64,
          heroBgName: heroBgFile?.name,
          heroBgBase64: heroBgFile?.base64,
          useGradientHeroBackground: heroBgMode === 'gradient' && !heroBgFile,
          heroBannerStyle,
          roleThemes,
          roleBannerUploads:
            Object.keys(roleBannerFiles).length > 0 ? roleBannerFiles : undefined,
        }),
      });
      setLogoFile(null);
      setHeroBgFile(null);
      setRoleBannerFiles({});
      await refreshBranding();
      await loadData({ syncForms: true });
      setFeedback({
        type: 'ok',
        text: 'Seluruh tampilan portal (Halaman Masuk, Guru, Siswa, Orang Tua/Wali, dan Admin) berhasil diperbarui dan disimpan ke database.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan tampilan.',
      });
    } finally {
      setSavingAppearance(false);
    }
  }

  async function handleResetLogo() {
    setSavingAppearance(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/settings/appearance', {
        method: 'PUT',
        body: JSON.stringify({ resetLogo: true }),
      });
      setLogoFile(null);
      await refreshBranding();
      await loadData({ syncForms: true });
      setFeedback({ type: 'ok', text: 'Logo dikembalikan ke logo bawaan sistem.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengatur ulang logo.',
      });
    } finally {
      setSavingAppearance(false);
    }
  }

  async function handleUseGradientHeroBg() {
    setSavingAppearance(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/settings/appearance', {
        method: 'PUT',
        body: JSON.stringify({ useGradientHeroBackground: true }),
      });
      setHeroBgFile(null);
      setHeroBgMode('gradient');
      await refreshBranding();
      await loadData({ syncForms: true });
      setFeedback({ type: 'ok', text: 'Latar belakang banner diubah ke gradien warna tema sekolah.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengubah latar belakang banner.',
      });
    } finally {
      setSavingAppearance(false);
    }
  }

  async function handleResetHeroBg() {
    setSavingAppearance(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/settings/appearance', {
        method: 'PUT',
        body: JSON.stringify({ resetHeroBackground: true }),
      });
      setHeroBgFile(null);
      setHeroBgMode('default');
      await refreshBranding();
      await loadData({ syncForms: true });
      setFeedback({ type: 'ok', text: 'Latar belakang banner dikembalikan ke foto bawaan sistem.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengatur ulang latar belakang banner.',
      });
    } finally {
      setSavingAppearance(false);
    }
  }

  async function handleAddTeacher(e: React.FormEvent) {
    e.preventDefault();
    if (savingTeacher) return;
    const cleanNip = newTeacherNip.trim();
    const cleanName = newTeacherName.trim();
    const cleanPass = newTeacherPass.trim();
    if (!cleanNip || !cleanName) {
      setFeedback({ type: 'err', text: 'NIP / Kode Guru dan nama lengkap wajib diisi.' });
      return;
    }
    if (cleanPass.length < 6) {
      setFeedback({ type: 'err', text: 'Kata sandi guru minimal 6 karakter (spasi di awal/akhir tidak dihitung).' });
      return;
    }
    setSavingTeacher(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/teachers', {
        method: 'POST',
        body: JSON.stringify({
          nip: cleanNip,
          name: cleanName,
          password: cleanPass,
          isHomeroom: newTeacherHomeroom,
          isPicketOrBk: newTeacherPicket,
        }),
      });
      setNewTeacherNip('');
      setNewTeacherName('');
      setNewTeacherPass('');
      setFeedback({
        type: 'ok',
        text: `Akun Guru "${cleanName}" berhasil dibuat. Login menggunakan Kode "${cleanNip}" atau Nama Lengkap + kata sandi.`,
      });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menambah guru.',
      });
    } finally {
      setSavingTeacher(false);
    }
  }

  async function handleAddStudent(e: React.FormEvent) {
    e.preventDefault();
    if (savingStudent) return;
    const cleanNis = newNis.trim();
    const cleanName = newStuName.trim();
    const cleanPass = newStuPass.trim();
    const cleanParentName = newParentName.trim();
    const cleanParentUsername = newParentUsername.trim();
    const cleanParentPass = newParentPass.trim();
    if (!newStuClassId) {
      setFeedback({ type: 'err', text: 'Buat minimal 1 kelas terlebih dahulu sebelum menambahkan siswa.' });
      return;
    }
    if (!cleanNis || !cleanName) {
      setFeedback({ type: 'err', text: 'NIS / NISN dan nama lengkap siswa wajib diisi.' });
      return;
    }
    if (cleanPass.length < 6) {
      setFeedback({ type: 'err', text: 'Kata sandi siswa minimal 6 karakter (spasi di awal/akhir tidak dihitung).' });
      return;
    }
    if ((cleanParentName || cleanParentUsername) && (!cleanParentName || !cleanParentUsername)) {
      setFeedback({ type: 'err', text: 'Jika mengisi akun Orang Tua, Nama Orang Tua dan ID Login Orang Tua wajib diisi lengkap.' });
      return;
    }
    if ((cleanParentName || cleanParentUsername) && cleanParentPass.length > 0 && cleanParentPass.length < 6) {
      setFeedback({ type: 'err', text: 'Kata sandi Orang Tua minimal 6 karakter.' });
      return;
    }
    setSavingStudent(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/students', {
        method: 'POST',
        body: JSON.stringify({
          nis: cleanNis,
          name: cleanName,
          classId: newStuClassId,
          password: cleanPass,
          parentName: cleanParentName,
          parentUsername: cleanParentUsername,
          parentPassword: cleanParentPass,
        }),
      });
      setNewNis('');
      setNewStuName('');
      setNewStuPass('');
      setNewParentName('');
      setNewParentUsername('');
      setNewParentPass('');
      setFeedback({
        type: 'ok',
        text: `Akun Siswa "${cleanName}" berhasil disimpan. Login menggunakan Kode "${cleanNis}" atau Nama Lengkap + kata sandi.`,
      });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menambah siswa.',
      });
    } finally {
      setSavingStudent(false);
    }
  }

  async function handleAddClass(e: React.FormEvent) {
    e.preventDefault();
    if (savingClass) return;
    setSavingClass(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/classes', {
        method: 'POST',
        body: JSON.stringify({ name: newClassName, homeroomTeacherId: newClassHomeroom }),
      });
      setNewClassName('');
      setFeedback({ type: 'ok', text: 'Kelas baru berhasil dibuat dan tersimpan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal membuat kelas.',
      });
    } finally {
      setSavingClass(false);
    }
  }

  async function handleAddSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (savingSchedule) return;
    setSavingSchedule(true);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/schedules', {
        method: 'POST',
        body: JSON.stringify({
          classId: newSchClassId,
          teacherId: newSchTeacherId,
          subject: newSchSubject,
          dayOfWeek: newSchDay,
          timeSlot: newSchTime,
          room: newSchRoom,
        }),
      });
      setNewSchSubject('');
      setFeedback({ type: 'ok', text: 'Jadwal pelajaran baru berhasil disimpan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menambah jadwal.',
      });
    } finally {
      setSavingSchedule(false);
    }
  }

  async function handleSaveClassEdit(classId: string) {
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/classes/${encodeURIComponent(classId)}`, {
        method: 'PUT',
        body: JSON.stringify({ name: editClassName, homeroomTeacherId: editClassHomeroom }),
      });
      setEditingClassId(null);
      setFeedback({ type: 'ok', text: 'Perubahan data kelas berhasil disimpan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memperbarui kelas.',
      });
    }
  }

  async function handleDeleteClass(classId: string) {
    const key = `cls:${classId}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    setConfirmDeleteKey(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/classes/${encodeURIComponent(classId)}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: 'Kelas dan jadwal terkait berhasil dihapus.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus kelas.',
      });
    }
  }

  async function handleDeleteSchedule(scheduleId: string) {
    const key = `sch:${scheduleId}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    setConfirmDeleteKey(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/schedules/${encodeURIComponent(scheduleId)}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: 'Jadwal pelajaran berhasil dihapus.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus jadwal.',
      });
    }
  }

  async function handleSaveTeacherEdit(teacherId: string) {
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/teachers/${encodeURIComponent(teacherId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          nip: editTeacherNip,
          name: editTeacherName,
          isHomeroom: editTeacherHomeroom,
          isPicketOrBk: editTeacherPicket,
        }),
      });
      setEditingTeacherId(null);
      setFeedback({ type: 'ok', text: 'Data guru berhasil diperbarui dan tersimpan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memperbarui data guru.',
      });
    }
  }

  async function handleDeleteTeacher(teacherId: string) {
    const key = `tch:${teacherId}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    setConfirmDeleteKey(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/teachers/${encodeURIComponent(teacherId)}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: 'Akun guru berhasil dihapus.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus guru.',
      });
    }
  }

  async function handleSaveStudentEdit(nis: string) {
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/students/${encodeURIComponent(nis)}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editStudentName,
          classId: editStudentClassId,
          parentName: editStudentParentName,
        }),
      });
      setEditingStudentNis(null);
      setFeedback({ type: 'ok', text: 'Data siswa berhasil diperbarui dan tersimpan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memperbarui data siswa.',
      });
    }
  }

  async function handleDeleteStudent(nis: string) {
    const key = `stu:${nis}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    setConfirmDeleteKey(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/students/${encodeURIComponent(nis)}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: 'Data siswa berhasil dihapus.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus siswa.',
      });
    }
  }

  async function handleDeleteTask(taskId: string) {
    const key = `task:${taskId}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    setConfirmDeleteKey(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: 'Tugas / Pre-test berhasil dihapus.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus tugas.',
      });
    }
  }

  async function handleDeleteAttendance(attId: string) {
    const key = `att:${attId}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    setConfirmDeleteKey(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/attendance/${encodeURIComponent(attId)}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: 'Catatan presensi berhasil dihapus.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus catatan presensi.',
      });
    }
  }

  async function handleResetUserPassword(e: React.FormEvent) {
    e.preventDefault();
    if (savingReset) return;
    setFeedback(null);
    if (!resetUserId) {
      setFeedback({ type: 'err', text: 'Pilih pengguna terlebih dahulu.' });
      return;
    }
    setSavingReset(true);
    try {
      await apiRequest(`/api/admin/users/${resetUserId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: resetPassValue }),
      });
      setResetPassValue('');
      setFeedback({ type: 'ok', text: 'Kata sandi akun pengguna berhasil diatur ulang.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengatur ulang kata sandi.',
      });
    } finally {
      setSavingReset(false);
    }
  }

  async function handleChangeAdminPassword(e: React.FormEvent) {
    e.preventDefault();
    if (savingAdminPass) return;
    setFeedback(null);
    if (adminNewPass.trim().length < 6) {
      setFeedback({ type: 'err', text: 'Kata sandi Admin baru minimal 6 karakter.' });
      return;
    }
    if (adminNewPass !== adminConfirmPass) {
      setFeedback({ type: 'err', text: 'Konfirmasi kata sandi Admin baru tidak cocok.' });
      return;
    }
    setSavingAdminPass(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: adminCurrentPass,
          newPassword: adminNewPass.trim(),
        }),
      });
      setAdminCurrentPass('');
      setAdminNewPass('');
      setAdminConfirmPass('');
      setFeedback({ type: 'ok', text: 'Kata sandi Administrator berhasil diperbarui.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengubah kata sandi Administrator.',
      });
    } finally {
      setSavingAdminPass(false);
    }
  }

  const pendingResetCount =
    data?.passwordResetRequests?.filter((r) => r.status === 'Menunggu').length ?? 0;

  const persistenceLabel = useMemo(() => {
    if (data?.persistenceMode === 'postgres') return 'Database PostgreSQL Permanen';
    if (data?.persistenceMode === 'redis') return 'Database Cloud Redis Permanen';
    if (data?.persistenceMode === 'local-file') return 'Database Server Permanen';
    return 'Database Server Web Langsung';
  }, [data?.persistenceMode]);

  const totalDbRecords = useMemo(() => {
    if (!data) return 0;
    return (
      data.classes.length +
      data.teachers.length +
      data.students.length +
      (data.parents?.length ?? 0) +
      data.schedules.length +
      data.attendances.length +
      (data.leaves?.length ?? 0) +
      (data.counselings?.length ?? 0) +
      data.tasks.length +
      (data.announcements?.length ?? 0) +
      (data.passwordResetRequests?.length ?? 0)
    );
  }, [data]);

  const navItems: NavItem[] = [
    { id: 'ringkasan', label: 'Dasbor Admin', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'database', label: 'Database Langsung', icon: <HardDrive className="w-4 h-4" /> },
    { id: 'radius', label: 'Lokasi Maps & Radius', icon: <MapPin className="w-4 h-4" /> },
    { id: 'tampilan', label: 'Tampilan & Logo', icon: <Palette className="w-4 h-4" /> },
    { id: 'tugas', label: 'Pre-test & Kirim Tugas', icon: <BookOpenCheck className="w-4 h-4" /> },
    {
      id: 'master',
      label: 'Data Induk & Akun',
      icon: <Database className="w-4 h-4" />,
      badgeCount: pendingResetCount,
    },
    { id: 'laporan', label: 'Laporan & Cetak PDF', icon: <FileText className="w-4 h-4" /> },
  ];

  const activeRecap = data?.recaps.find((r) => r.classId === recapClassId) ?? data?.recaps[0];

  return (
    <PortalShell
      user={user}
      schoolName={data?.settings.schoolName ?? 'Portal Sekolah'}
      academicTerm={data?.settings.academicTerm ?? 'Semester Gasal 2026/2027'}
      roleTitle="Portal Administrator"
      navItems={navItems}
      activeTab={activeTab}
      onSelectTab={(t) => {
        setActiveTab(t);
        setFeedback(null);
      }}
      onLogout={onLogout}
    >
      {feedback && (
        <div
          ref={feedbackRef}
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`mb-5 p-3.5 rounded-md border text-sm no-print flex flex-wrap items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{feedback.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            {feedback.type === 'err' && (
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void loadData();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-red-300 text-xs font-semibold text-red-800 hover:bg-red-100"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Coba lagi</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Tutup pemberitahuan"
              className="p-1 rounded hover:bg-black/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-600">
          Memuat konsol Administrator...
        </div>
      ) : !data ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-3">
          <div className="text-sm font-semibold text-red-800">
            {loadError || 'Gagal memuat dasbor Admin.'}
          </div>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void loadData();
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[var(--brand-primary,#0F2A4A)] text-white text-xs font-semibold hover:opacity-90"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Coba lagi</span>
          </button>
        </div>
      ) : (
        <>
          {activeTab === 'ringkasan' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Total Siswa Terdaftar</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-slate-900">
                    {data.students.length}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Guru &amp; Kelas</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-slate-900">
                    {data.teachers.length} / {data.classes.length}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Radius Sekolah Aktif</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-[var(--brand-primary,#0F2A4A)]">
                    {data.settings.radiusMeters} m
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Rekaman Database Web</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-emerald-700">
                    {totalDbRecords}
                  </div>
                </div>
              </div>

              <section className="bg-white border border-slate-200 rounded-lg p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    {data.settings.schoolName}
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    {persistenceLabel} · Tersimpan otomatis di database (tanpa cadangan perangkat)
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Titik Koordinat Sekolah:{' '}
                    <span className="font-mono tabular-nums text-slate-800">
                      {data.settings.latitude}, {data.settings.longitude}
                    </span>{' '}
                    · Batas Radius Presensi:{' '}
                    <span className="font-mono tabular-nums text-slate-800">
                      {data.settings.radiusMeters} meter
                    </span>{' '}
                    · Mode Ketat: {data.settings.strictGeofence ? 'Aktif' : 'Nonaktif'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={downloadingDbFile || importingDbFile}
                    onClick={() => void handleDownloadDatabaseFile()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-md disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{downloadingDbFile ? 'Mengunduh...' : 'Unduh Database (.json)'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('database')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-md"
                  >
                    <HardDrive className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Lihat Database Langsung</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('radius')}
                    className="px-4 py-2 text-xs font-semibold bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white rounded-md"
                  >
                    Atur Lokasi Maps &amp; Radius
                  </button>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Log Riwayat Presensi Terbaru
                  </h2>
                  <span className="text-xs text-slate-500">Admin tidak dapat menghapus riwayat presensi</span>
                </div>
                {data.attendances.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">
                    Belum ada riwayat presensi tercatat. Tambahkan data guru, kelas, jadwal, dan siswa di menu Data Induk &amp; Akun.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-6 py-3 font-semibold">Tanggal</th>
                          <th className="px-6 py-3 font-semibold">Siswa</th>
                          <th className="px-6 py-3 font-semibold">Kelas</th>
                          <th className="px-6 py-3 font-semibold">Mapel</th>
                          <th className="px-6 py-3 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {data.attendances.slice(0, 10).map((att) => (
                          <tr key={att.id} className="hover:bg-slate-50">
                            <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{att.date}</td>
                            <td className="px-6 py-3 font-medium text-slate-900">{att.studentName}</td>
                            <td className="px-6 py-3 text-slate-600">{att.className}</td>
                            <td className="px-6 py-3 text-slate-600">{att.subject}</td>
                            <td className="px-6 py-3">
                              <StatusTag status={att.status} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'database' && (() => {
            const q = dbSearch.trim().toLowerCase();
            const matchText = (...parts: Array<string | number | boolean | undefined | null>) => {
              if (!q) return true;
              return parts.some((p) => String(p ?? '').toLowerCase().includes(q));
            };

            const leavesList = data.leaves ?? [];
            const counselingsList = data.counselings ?? [];
            const announcementsList = data.announcements ?? [];
            const resetsList = data.passwordResetRequests ?? [];

            const settingsRows = [
              { key: 'Nama Sekolah', value: data.settings.schoolName, category: 'Identitas' },
              { key: 'Tahun Akademik', value: data.settings.academicTerm, category: 'Identitas' },
              { key: 'Judul Portal', value: data.settings.portalTitle, category: 'Tampilan' },
              { key: 'Headline Beranda', value: data.settings.heroHeadline, category: 'Tampilan' },
              {
                key: 'Koordinat GPS Sekolah',
                value: `${data.settings.latitude}, ${data.settings.longitude}`,
                category: 'Lokasi Presensi',
              },
              {
                key: 'Radius Presensi',
                value: `${data.settings.radiusMeters} meter`,
                category: 'Lokasi Presensi',
              },
              {
                key: 'Kunci Radius Ketat',
                value: data.settings.strictGeofence ? 'Aktif' : 'Nonaktif',
                category: 'Lokasi Presensi',
              },
              { key: 'Warna Utama', value: data.settings.primaryColor, category: 'Tampilan' },
              { key: 'Warna Bilah Samping', value: data.settings.sidebarColor, category: 'Tampilan' },
              {
                key: 'Warna Latar Halaman',
                value: data.settings.pageBackgroundColor || '#F4F6F9',
                category: 'Tampilan',
              },
              {
                key: 'Terakhir Diperbarui',
                value: `${data.settings.updatedBy || 'Admin'} · ${new Date(data.settings.updatedAt).toLocaleString('id-ID')}`,
                category: 'Audit',
              },
            ];

            const overviewRows: Array<{
              key: DbTableKey;
              label: string;
              count: number;
              sample: string;
            }> = [
              {
                key: 'settings',
                label: 'Pengaturan Sekolah & Tampilan',
                count: settingsRows.length,
                sample: `${data.settings.schoolName} · Radius ${data.settings.radiusMeters} m`,
              },
              {
                key: 'classes',
                label: 'Kelas',
                count: data.classes.length,
                sample: data.classes[0]?.name || 'Belum ada data',
              },
              {
                key: 'teachers',
                label: 'Guru, Wali Kelas & BK',
                count: data.teachers.length,
                sample: data.teachers[0] ? `${data.teachers[0].name} (${data.teachers[0].nip})` : 'Belum ada data',
              },
              {
                key: 'students',
                label: 'Siswa & Orang Tua',
                count: data.students.length,
                sample: data.students[0] ? `${data.students[0].name} · ${data.students[0].className}` : 'Belum ada data',
              },
              {
                key: 'schedules',
                label: 'Jadwal Pelajaran',
                count: data.schedules.length,
                sample: data.schedules[0]
                  ? `${data.schedules[0].subject} (${data.schedules[0].dayOfWeek})`
                  : 'Belum ada data',
              },
              {
                key: 'attendances',
                label: 'Riwayat Presensi',
                count: data.attendances.length,
                sample: data.attendances[0]
                  ? `${data.attendances[0].studentName} · ${data.attendances[0].status}`
                  : 'Belum ada data',
              },
              {
                key: 'leaves',
                label: 'Perizinan Siswa',
                count: leavesList.length,
                sample: leavesList[0]
                  ? `${leavesList[0].studentName} · ${leavesList[0].category} (${leavesList[0].status})`
                  : 'Belum ada data',
              },
              {
                key: 'counselings',
                label: 'Pembinaan BK',
                count: counselingsList.length,
                sample: counselingsList[0]
                  ? `${counselingsList[0].studentName} · ${counselingsList[0].date}`
                  : 'Belum ada data',
              },
              {
                key: 'tasks',
                label: 'Tugas & Pre-test',
                count: data.tasks.length,
                sample: data.tasks[0] ? `${data.tasks[0].title} (${data.tasks[0].subject})` : 'Belum ada data',
              },
              {
                key: 'announcements',
                label: 'Pengumuman Sekolah',
                count: announcementsList.length,
                sample: announcementsList[0]?.title || 'Belum ada data',
              },
              {
                key: 'resets',
                label: 'Permintaan Reset Sandi',
                count: resetsList.length,
                sample: resetsList[0]
                  ? `${resetsList[0].identifier} (${resetsList[0].status})`
                  : 'Belum ada data',
              },
            ];

            const tableFilters: Array<{ key: DbTableKey; label: string; count?: number }> = [
              { key: 'all', label: 'Semua Tabel' },
              { key: 'settings', label: 'Pengaturan', count: settingsRows.length },
              { key: 'classes', label: 'Kelas', count: data.classes.length },
              { key: 'teachers', label: 'Guru', count: data.teachers.length },
              { key: 'students', label: 'Siswa & Ortu', count: data.students.length },
              { key: 'schedules', label: 'Jadwal', count: data.schedules.length },
              { key: 'attendances', label: 'Presensi', count: data.attendances.length },
              { key: 'leaves', label: 'Perizinan', count: leavesList.length },
              { key: 'counselings', label: 'Pembinaan BK', count: counselingsList.length },
              { key: 'tasks', label: 'Tugas & Pre-test', count: data.tasks.length },
              { key: 'announcements', label: 'Pengumuman', count: announcementsList.length },
              { key: 'resets', label: 'Reset Sandi', count: resetsList.length },
            ];

            return (
              <div className="space-y-6">
                <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
                    <div>
                      <h2 className="font-display font-semibold text-base text-slate-900">
                        Database Langsung Web
                      </h2>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Seluruh perubahan Admin tersimpan otomatis langsung di database tanpa cadangan di perangkat. Pilih tabel di bawah untuk memeriksa isi database secara langsung.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void loadData()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-md"
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Muat Ulang Live</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                      <div className="text-xs text-slate-500">Mode Penyimpanan</div>
                      <div className="mt-1 text-sm font-semibold text-slate-900">{persistenceLabel}</div>
                      <div className="mt-0.5 text-xs text-emerald-700 font-medium">
                        Auto-save langsung ke database
                      </div>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                      <div className="text-xs text-slate-500">Total Rekaman Database</div>
                      <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-slate-900">
                        {totalDbRecords}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        Tersebar di 11 tabel aktif
                      </div>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                      <div className="text-xs text-slate-500">Terakhir Dimuat dari Server</div>
                      <div className="mt-1 text-lg font-display font-bold font-mono tabular-nums text-[var(--brand-primary,#0F2A4A)]">
                        {dbLastRefreshedAt || '-'}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        Notifikasi tercatat: <span className="font-mono tabular-nums">{data.notificationsCount ?? 0}</span>
                      </div>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                      <div className="text-xs text-slate-500">Database Cloud (Firestore)</div>
                      <div className="mt-1 text-lg font-display font-bold font-mono tabular-nums text-slate-900">
                        {cloudSyncing ? 'Menyimpan...' : firebaseUser ? 'Tersambung' : 'Server Aktif'}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500 truncate">
                        {firebaseUser
                          ? cloudLastSyncAt
                            ? `Sinkron ${cloudLastSyncAt}`
                            : firebaseUser.email
                          : 'Tersimpan di server tanpa salinan perangkat'}
                      </div>
                    </div>
                  </div>
                </section>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <section className="bg-white border-2 border-slate-300 rounded-lg p-6 space-y-4">
                    <div>
                      <h3 className="font-display font-semibold text-sm text-slate-900">
                        1. Database File Laptop / Komputer (.json)
                      </h3>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        Cadangkan seluruh isi database langsung ke laptop atau komputer Anda dalam 1 file <span className="font-mono">.json</span>. Saat dimasukkan kembali ke web ini, seluruh akun bisa langsung login tanpa error dan seluruh tampilan, logo, latar, serta foto tiap peran otomatis disesuaikan dengan isi database.
                      </p>
                      <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                        <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700">
                          Tampilan, Logo &amp; Foto Peran
                        </div>
                        <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700">
                          Guru: <span className="font-mono font-semibold text-slate-900">{data.teachers.length}</span>
                        </div>
                        <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700">
                          Orang Tua / Wali:{' '}
                          <span className="font-mono font-semibold text-slate-900">
                            {data.parents?.length ?? data.users.filter((u) => u.role === 'orang_tua').length}
                          </span>
                        </div>
                        <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700">
                          Siswa: <span className="font-mono font-semibold text-slate-900">{data.students.length}</span>
                        </div>
                        <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700">
                          Kelas: <span className="font-mono font-semibold text-slate-900">{data.classes.length}</span>
                        </div>
                        <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700">
                          Mapel &amp; Jadwal: <span className="font-mono font-semibold text-slate-900">{data.schedules.length}</span>
                        </div>
                      </div>
                      {dbFileError && <p className="text-xs text-red-700 mt-2">{dbFileError}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        disabled={downloadingDbFile || importingDbFile}
                        onClick={() => void handleDownloadDatabaseFile()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[var(--brand-primary,#0F2A4A)] text-white hover:opacity-90 disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{downloadingDbFile ? 'Mengunduh...' : 'Unduh File Database (.json)'}</span>
                      </button>

                      <label
                        htmlFor="db-json-import"
                        className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 cursor-pointer ${
                          importingDbFile ? 'opacity-50 pointer-events-none' : ''
                        }`}
                      >
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{importingDbFile ? 'Memuat Database...' : 'Masukkan File Database (.json)'}</span>
                      </label>
                      <input
                        id="db-json-import"
                        type="file"
                        accept=".json,application/json"
                        onChange={(e) => void handleImportDatabaseFile(e)}
                        disabled={importingDbFile || downloadingDbFile}
                        className="sr-only"
                      />
                    </div>
                  </section>

                  <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                    <div>
                      <h3 className="font-display font-semibold text-sm text-slate-900">
                        2. Database Cloud Akun (Firebase Firestore)
                      </h3>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        {firebaseUser
                          ? `Terhubung sebagai ${firebaseUser.email}${cloudLastSyncAt ? ` · sinkron terakhir ${cloudLastSyncAt}` : ''}. Setiap editan Admin (data & tampilan) otomatis tersimpan ke server dan cloud akun Google Anda.`
                          : 'Hubungkan akun Google Anda untuk menyimpan serta memulihkan seluruh data & tampilan web secara langsung di cloud Firebase Firestore lintas perangkat.'}
                      </p>
                      {cloudError && <p className="text-xs text-red-700 mt-1.5">{cloudError}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {!firebaseUser ? (
                        <button
                          type="button"
                          disabled={!firebaseReady || cloudSyncing}
                          onClick={async () => {
                            setCloudError(null);
                            try {
                              await signInWithGoogleForFirebase();
                            } catch (err) {
                              setCloudError(
                                err instanceof Error ? err.message : 'Gagal masuk dengan akun Google.',
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[var(--brand-primary,#0F2A4A)] text-white hover:opacity-90 disabled:opacity-50"
                        >
                          <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Masuk Akun Google (Firestore)</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={cloudSyncing}
                            onClick={() => void handleManualCloudPush()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--brand-primary,#0F2A4A)] text-white hover:opacity-90 disabled:opacity-50"
                          >
                            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{cloudSyncing ? 'Menyimpan...' : 'Simpan ke Firestore'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={cloudSyncing}
                            onClick={() => void handleManualCloudRestore(false)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                          >
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Muat dari Firestore</span>
                          </button>
                          <button
                            type="button"
                            disabled={cloudSyncing}
                            onClick={() => void signOutFromFirebase()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50"
                          >
                            <span>Putuskan</span>
                          </button>
                        </>
                      )}
                    </div>
                  </section>
                </div>

                <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="p-5 border-b border-slate-200 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="relative w-full sm:max-w-sm">
                        <Search
                          className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          type="search"
                          value={dbSearch}
                          onChange={(e) => setDbSearch(e.target.value)}
                          placeholder="Cari nama, NISN, NIP, kelas, mapel, atau tanggal..."
                          aria-label="Cari isi database langsung"
                          className="w-full pl-9 pr-8 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#0F2A4A)]"
                        />
                        {dbSearch && (
                          <button
                            type="button"
                            onClick={() => setDbSearch('')}
                            aria-label="Bersihkan pencarian"
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">
                        Menampilkan data langsung dari server web
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Pilih tabel database">
                      {tableFilters.map((item) => {
                        const active = dbTable === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setDbTable(item.key)}
                            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                              active
                                ? 'bg-[var(--brand-primary,#0F2A4A)] text-white'
                                : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {item.label}
                            {typeof item.count === 'number' ? (
                              <span
                                className={`ml-1.5 font-mono tabular-nums ${
                                  active ? 'text-slate-200' : 'text-slate-500'
                                }`}
                              >
                                ({item.count})
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {dbTable === 'all' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Tabel Database</th>
                            <th className="px-6 py-3 font-semibold text-right">Jumlah Rekaman</th>
                            <th className="px-6 py-3 font-semibold">Ringkasan Data Terbaru</th>
                            <th className="px-6 py-3 font-semibold text-right">Inspeksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {overviewRows
                            .filter((row) => matchText(row.label, row.sample))
                            .map((row) => (
                              <tr key={row.key} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-medium text-slate-900">{row.label}</td>
                                <td className="px-6 py-3 text-right font-mono tabular-nums text-slate-800 font-semibold">
                                  {row.count}
                                </td>
                                <td className="px-6 py-3 text-xs text-slate-600">{row.sample}</td>
                                <td className="px-6 py-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() => setDbTable(row.key)}
                                    className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-md bg-white hover:bg-slate-50 text-slate-800"
                                  >
                                    Buka Tabel
                                  </button>
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'settings' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Parameter</th>
                            <th className="px-6 py-3 font-semibold">Kategori</th>
                            <th className="px-6 py-3 font-semibold">Nilai Tersimpan</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {settingsRows
                            .filter((r) => matchText(r.key, r.category, r.value))
                            .map((row) => (
                              <tr key={row.key} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-medium text-slate-900">{row.key}</td>
                                <td className="px-6 py-3 text-xs text-slate-500">{row.category}</td>
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-800 break-all">
                                  {row.value}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'classes' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">ID Kelas</th>
                            <th className="px-6 py-3 font-semibold">Nama Kelas</th>
                            <th className="px-6 py-3 font-semibold">Wali Kelas</th>
                            <th className="px-6 py-3 font-semibold text-right">Jumlah Siswa</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {data.classes
                            .map((c) => {
                              const homeroom = data.teachers.find((t) => t.id === c.homeroomTeacherId);
                              const stuCount = data.students.filter((s) => s.classId === c.id).length;
                              return { ...c, homeroomName: homeroom?.name ?? '-', stuCount };
                            })
                            .filter((c) => matchText(c.id, c.name, c.homeroomName))
                            .map((c) => (
                              <tr key={c.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">{c.id}</td>
                                <td className="px-6 py-3 font-medium text-slate-900">{c.name}</td>
                                <td className="px-6 py-3 text-slate-600">{c.homeroomName}</td>
                                <td className="px-6 py-3 text-right font-mono tabular-nums text-slate-800">
                                  {c.stuCount}
                                </td>
                              </tr>
                            ))}
                          {data.classes.length === 0 && (
                            <tr>
                              <td colSpan={4} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada data kelas tersimpan.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'teachers' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">NIP / ID</th>
                            <th className="px-6 py-3 font-semibold">Nama Guru</th>
                            <th className="px-6 py-3 font-semibold">Peran</th>
                            <th className="px-6 py-3 font-semibold">Mata Pelajaran</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {data.teachers
                            .filter((t) =>
                              matchText(t.id, t.nip, t.name, t.subRole, t.subjects?.join(', ')),
                            )
                            .map((t) => (
                              <tr key={t.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">{t.nip}</td>
                                <td className="px-6 py-3 font-medium text-slate-900">{t.name}</td>
                                <td className="px-6 py-3 text-xs text-slate-600">{t.subRole}</td>
                                <td className="px-6 py-3 text-xs text-slate-600">
                                  {t.subjects && t.subjects.length > 0 ? t.subjects.join(', ') : '-'}
                                </td>
                              </tr>
                            ))}
                          {data.teachers.length === 0 && (
                            <tr>
                              <td colSpan={4} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada data guru tersimpan.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'students' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">NISN</th>
                            <th className="px-6 py-3 font-semibold">Nama Siswa</th>
                            <th className="px-6 py-3 font-semibold">Kelas</th>
                            <th className="px-6 py-3 font-semibold">Orang Tua / Wali</th>
                            <th className="px-6 py-3 font-semibold">Akun Ortu</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {data.students
                            .filter((s) =>
                              matchText(s.nis, s.name, s.className, s.parentName, s.parentUsername),
                            )
                            .map((s) => (
                              <tr key={s.nis} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">{s.nis}</td>
                                <td className="px-6 py-3 font-medium text-slate-900">{s.name}</td>
                                <td className="px-6 py-3 text-slate-600">{s.className}</td>
                                <td className="px-6 py-3 text-slate-600">{s.parentName}</td>
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">
                                  {s.parentUsername || '-'}
                                </td>
                              </tr>
                            ))}
                          {data.students.length === 0 && (
                            <tr>
                              <td colSpan={5} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada data siswa tersimpan.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'schedules' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Hari &amp; Jam</th>
                            <th className="px-6 py-3 font-semibold">Mata Pelajaran</th>
                            <th className="px-6 py-3 font-semibold">Kelas</th>
                            <th className="px-6 py-3 font-semibold">Guru</th>
                            <th className="px-6 py-3 font-semibold">Ruang</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {data.schedules
                            .map((sc) => {
                              const cls = data.classes.find((c) => c.id === sc.classId);
                              const tch = data.teachers.find((t) => t.id === sc.teacherId);
                              return {
                                ...sc,
                                className: cls?.name ?? sc.classId,
                                teacherName: tch?.name ?? sc.teacherId,
                              };
                            })
                            .filter((sc) =>
                              matchText(sc.dayOfWeek, sc.timeSlot, sc.subject, sc.className, sc.teacherName, sc.room),
                            )
                            .map((sc) => (
                              <tr key={sc.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-700">
                                  {sc.dayOfWeek} · {sc.timeSlot}
                                </td>
                                <td className="px-6 py-3 font-medium text-slate-900">{sc.subject}</td>
                                <td className="px-6 py-3 text-slate-600">{sc.className}</td>
                                <td className="px-6 py-3 text-slate-600">{sc.teacherName}</td>
                                <td className="px-6 py-3 text-xs text-slate-600">{sc.room}</td>
                              </tr>
                            ))}
                          {data.schedules.length === 0 && (
                            <tr>
                              <td colSpan={5} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada jadwal pelajaran tersimpan.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'attendances' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Tanggal</th>
                            <th className="px-6 py-3 font-semibold">Siswa (NISN)</th>
                            <th className="px-6 py-3 font-semibold">Kelas</th>
                            <th className="px-6 py-3 font-semibold">Mapel</th>
                            <th className="px-6 py-3 font-semibold">Status</th>
                            <th className="px-6 py-3 font-semibold">Metode / Jarak</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {data.attendances
                            .filter((att) =>
                              matchText(att.date, att.studentName, att.nis, att.className, att.subject, att.status),
                            )
                            .slice(0, 150)
                            .map((att) => (
                              <tr key={att.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">{att.date}</td>
                                <td className="px-6 py-3 font-medium text-slate-900">
                                  {att.studentName}{' '}
                                  <span className="font-mono tabular-nums text-xs text-slate-500">({att.nis})</span>
                                </td>
                                <td className="px-6 py-3 text-slate-600">{att.className}</td>
                                <td className="px-6 py-3 text-slate-600">{att.subject}</td>
                                <td className="px-6 py-3">
                                  <StatusTag status={att.status} />
                                </td>
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">
                                  {att.verificationMethod || 'manual'}
                                  {typeof att.distanceMeters === 'number' ? ` · ${att.distanceMeters} m` : ''}
                                </td>
                              </tr>
                            ))}
                          {data.attendances.length === 0 && (
                            <tr>
                              <td colSpan={6} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada riwayat presensi tersimpan.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'leaves' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Tanggal</th>
                            <th className="px-6 py-3 font-semibold">Siswa</th>
                            <th className="px-6 py-3 font-semibold">Kategori</th>
                            <th className="px-6 py-3 font-semibold">Status</th>
                            <th className="px-6 py-3 font-semibold">Alasan</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {leavesList
                            .filter((lv) =>
                              matchText(lv.date, lv.studentName, lv.nis, lv.className, lv.category, lv.status, lv.reason),
                            )
                            .map((lv) => (
                              <tr key={lv.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">
                                  {lv.date} ({lv.durationDays} hr)
                                </td>
                                <td className="px-6 py-3 font-medium text-slate-900">
                                  {lv.studentName}{' '}
                                  <span className="text-xs text-slate-500">· {lv.className}</span>
                                </td>
                                <td className="px-6 py-3 text-xs text-slate-700">{lv.category}</td>
                                <td className="px-6 py-3">
                                  <StatusTag status={lv.status} />
                                </td>
                                <td className="px-6 py-3 text-xs text-slate-600 max-w-xs truncate">{lv.reason}</td>
                              </tr>
                            ))}
                          {leavesList.length === 0 && (
                            <tr>
                              <td colSpan={5} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada pengajuan izin siswa.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'counselings' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Tanggal</th>
                            <th className="px-6 py-3 font-semibold">Siswa</th>
                            <th className="px-6 py-3 font-semibold">Guru BK</th>
                            <th className="px-6 py-3 font-semibold text-right">Alpa</th>
                            <th className="px-6 py-3 font-semibold">Catatan &amp; Tindak Lanjut</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {counselingsList
                            .filter((bk) =>
                              matchText(bk.date, bk.studentName, bk.nis, bk.teacherName, bk.note, bk.followUpAction),
                            )
                            .map((bk) => (
                              <tr key={bk.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">{bk.date}</td>
                                <td className="px-6 py-3 font-medium text-slate-900">
                                  {bk.studentName}{' '}
                                  <span className="text-xs text-slate-500">· {bk.className}</span>
                                </td>
                                <td className="px-6 py-3 text-slate-600">{bk.teacherName}</td>
                                <td className="px-6 py-3 text-right font-mono tabular-nums text-red-700 font-semibold">
                                  {bk.alpaCountAtTime}
                                </td>
                                <td className="px-6 py-3 text-xs text-slate-600">
                                  <div className="text-slate-900 font-medium">{bk.note}</div>
                                  <div className="text-slate-500">{bk.followUpAction}</div>
                                </td>
                              </tr>
                            ))}
                          {counselingsList.length === 0 && (
                            <tr>
                              <td colSpan={5} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada catatan pembinaan BK.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'tasks' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Judul</th>
                            <th className="px-6 py-3 font-semibold">Jenis</th>
                            <th className="px-6 py-3 font-semibold">Mapel &amp; Kelas</th>
                            <th className="px-6 py-3 font-semibold">Tenggat</th>
                            <th className="px-6 py-3 font-semibold text-right">Pengumpulan</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {data.tasks
                            .filter((tk) => matchText(tk.title, tk.type, tk.subject, tk.createdByName))
                            .map((tk) => {
                              const targetClass =
                                tk.classId === 'ALL'
                                  ? 'Semua Kelas'
                                  : (data.classes.find((c) => c.id === tk.classId)?.name ?? tk.classId);
                              return (
                                <tr key={tk.id} className="hover:bg-slate-50">
                                  <td className="px-6 py-3 font-medium text-slate-900">{tk.title}</td>
                                  <td className="px-6 py-3 text-xs text-slate-700">
                                    {tk.type === 'pretest' ? 'Pre-test' : 'Tugas'}
                                  </td>
                                  <td className="px-6 py-3 text-xs text-slate-600">
                                    {tk.subject} · {targetClass}
                                  </td>
                                  <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">
                                    {tk.deadline.replace('T', ' ')}
                                  </td>
                                  <td className="px-6 py-3 text-right font-mono tabular-nums text-slate-800 font-semibold">
                                    {tk.submissions.length}
                                  </td>
                                </tr>
                              );
                            })}
                          {data.tasks.length === 0 && (
                            <tr>
                              <td colSpan={5} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada tugas atau pre-test tersimpan.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'announcements' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Tanggal</th>
                            <th className="px-6 py-3 font-semibold">Judul Pengumuman</th>
                            <th className="px-6 py-3 font-semibold">Kategori</th>
                            <th className="px-6 py-3 font-semibold">Target</th>
                            <th className="px-6 py-3 font-semibold">Penulis</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {announcementsList
                            .filter((an) => matchText(an.title, an.content, an.category, an.authorName))
                            .map((an) => (
                              <tr key={an.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">
                                  {new Date(an.createdAt).toLocaleDateString('id-ID')}
                                </td>
                                <td className="px-6 py-3 font-medium text-slate-900">{an.title}</td>
                                <td className="px-6 py-3 text-xs text-slate-600">{an.category}</td>
                                <td className="px-6 py-3 text-xs text-slate-600">
                                  {an.classId === 'ALL'
                                    ? 'Semua Kelas'
                                    : (data.classes.find((c) => c.id === an.classId)?.name ?? an.classId)}
                                </td>
                                <td className="px-6 py-3 text-xs text-slate-600">{an.authorName}</td>
                              </tr>
                            ))}
                          {announcementsList.length === 0 && (
                            <tr>
                              <td colSpan={5} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada pengumuman tersimpan.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {dbTable === 'resets' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-6 py-3 font-semibold">Waktu Permintaan</th>
                            <th className="px-6 py-3 font-semibold">NISN / NIP / Akun</th>
                            <th className="px-6 py-3 font-semibold">Peran</th>
                            <th className="px-6 py-3 font-semibold">Status</th>
                            <th className="px-6 py-3 font-semibold">Catatan</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {resetsList
                            .filter((rq) => matchText(rq.identifier, rq.roleHint, rq.status, rq.note))
                            .map((rq) => (
                              <tr key={rq.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono tabular-nums text-xs text-slate-600">
                                  {new Date(rq.requestedAt).toLocaleString('id-ID')}
                                </td>
                                <td className="px-6 py-3 font-mono tabular-nums font-medium text-slate-900">
                                  {rq.identifier}
                                </td>
                                <td className="px-6 py-3 text-xs text-slate-600">{rq.roleHint || '-'}</td>
                                <td className="px-6 py-3">
                                  <StatusTag status={rq.status === 'Selesai' ? 'Disetujui' : 'Menunggu'} />
                                </td>
                                <td className="px-6 py-3 text-xs text-slate-600">{rq.note || '-'}</td>
                              </tr>
                            ))}
                          {resetsList.length === 0 && (
                            <tr>
                              <td colSpan={5} className="px-6 py-6 text-center text-xs text-slate-500">
                                Belum ada permintaan reset kata sandi.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            );
          })()}

          {activeTab === 'radius' && (
            <div className="space-y-6">
              {/* School Geofencing Config + Google Maps Interactive Realtime Picker */}
              <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
                  <div>
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Lokasi Sekolah Realtime (Google Maps) &amp; Jarak Radius Presensi
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Klik peta atau pantau lokasi GPS realtime untuk menentukan pusat sekolah. Siswa di luar radius akan otomatis ditolak.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleUseCurrentGps}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Gunakan GPS Perangkat</span>
                  </button>
                </div>

                <SchoolLocationMap
                  latitude={Number(latitude) || -7.7872}
                  longitude={Number(longitude) || 110.4085}
                  radiusMeters={Number(radiusMeters) || 150}
                  schoolName={schoolName || data.settings.schoolName}
                  primaryColor={branding.primaryColor}
                  onSelectCoordinates={(lat, lon) => {
                    setLatitude(String(lat));
                    setLongitude(String(lon));
                    setFeedback({
                      type: 'ok',
                      text: `Koordinat baru dipilih di peta (${lat}, ${lon}). Klik "Simpan Pengaturan Radius" untuk menerapkan.`,
                    });
                  }}
                />

                <form onSubmit={handleSaveSettings} className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                  <div className="md:col-span-4">
                    <label htmlFor="adm-school-name" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Nama Sekolah / Kampus
                    </label>
                    <input
                      id="adm-school-name"
                      type="text"
                      value={schoolName}
                      onChange={(e) => setSchoolName(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      required
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label htmlFor="adm-term" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Tahun Akademik
                    </label>
                    <input
                      id="adm-term"
                      type="text"
                      value={academicTerm}
                      onChange={(e) => setAcademicTerm(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      required
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="adm-lat" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Lintang (Lat)
                    </label>
                    <input
                      id="adm-lat"
                      type="number"
                      step="0.000001"
                      value={latitude}
                      onChange={(e) => setLatitude(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                      required
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="adm-lon" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Bujur (Lon)
                    </label>
                    <input
                      id="adm-lon"
                      type="number"
                      step="0.000001"
                      value={longitude}
                      onChange={(e) => setLongitude(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                      required
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label htmlFor="adm-radius" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Radius Lingkungan (meter)
                    </label>
                    <input
                      id="adm-radius"
                      type="number"
                      min={20}
                      max={5000}
                      value={radiusMeters}
                      onChange={(e) => setRadiusMeters(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                      required
                    />
                  </div>
                  <div className="md:col-span-5 flex items-center gap-2 py-2">
                    <input
                      id="adm-strict"
                      type="checkbox"
                      checked={strictGeofence}
                      onChange={(e) => setStrictGeofence(e.target.checked)}
                    />
                    <label htmlFor="adm-strict" className="text-xs text-slate-700">
                      Blokir otomatis siswa di luar jangkauan radius sekolah saat presensi
                    </label>
                  </div>
                  <div className="md:col-span-4 flex justify-end">
                    <button
                      type="submit"
                      disabled={savingSettings}
                      className="w-full py-2.5 px-4 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md"
                    >
                      {savingSettings ? 'Menyimpan...' : 'Simpan Pengaturan Radius'}
                    </button>
                  </div>
                </form>
              </section>

              {/* Admin Attendance Override / Recording within Radius */}
              <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
                <div>
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Ubah atau Catat Presensi Dalam Jarak Lingkungan Sekolah
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Admin dapat menyesuaikan status presensi siswa ketika berada di lingkungan sekolah tanpa menghapus riwayat lama.
                  </p>
                </div>

                <form onSubmit={handleAdminCreateAttendance} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-3">
                    <label htmlFor="adm-att-stu" className="block text-xs font-semibold text-slate-700 mb-1">
                      Siswa
                    </label>
                    <select
                      id="adm-att-stu"
                      value={attNis}
                      onChange={(e) => setAttNis(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {data.students.map((st) => (
                        <option key={st.nis} value={st.nis}>
                          {st.name} ({st.className})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-3">
                    <label htmlFor="adm-att-sch" className="block text-xs font-semibold text-slate-700 mb-1">
                      Jadwal Mapel
                    </label>
                    <select
                      id="adm-att-sch"
                      value={attScheduleId}
                      onChange={(e) => setAttScheduleId(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {data.schedules.map((sc) => (
                        <option key={sc.id} value={sc.id}>
                          {sc.subject} ({sc.dayOfWeek})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="adm-att-date" className="block text-xs font-semibold text-slate-700 mb-1">
                      Tanggal
                    </label>
                    <input
                      id="adm-att-date"
                      type="date"
                      value={attDate}
                      onChange={(e) => setAttDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="adm-att-status" className="block text-xs font-semibold text-slate-700 mb-1">
                      Status
                    </label>
                    <select
                      id="adm-att-status"
                      value={attStatus}
                      onChange={(e) => setAttStatus(e.target.value as AttendanceStatus)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="Hadir">Hadir</option>
                      <option value="Izin">Izin</option>
                      <option value="Sakit">Sakit</option>
                      <option value="Alpa">Alpa</option>
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <button
                      type="submit"
                      disabled={savingAtt}
                      className="w-full py-2 px-3 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-xs font-semibold rounded-md"
                    >
                      {savingAtt ? 'Menyimpan...' : 'Simpan Presensi'}
                    </button>
                  </div>
                </form>

                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  {data.attendances.length === 0 ? (
                    <div className="p-6 text-sm text-slate-500">Belum ada riwayat presensi.</div>
                  ) : (
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-2.5 font-semibold">Tanggal</th>
                          <th className="px-4 py-2.5 font-semibold">Siswa</th>
                          <th className="px-4 py-2.5 font-semibold">Mata Pelajaran</th>
                          <th className="px-4 py-2.5 font-semibold">Status Saat Ini</th>
                          <th className="px-4 py-2.5 font-semibold">Ubah Status Dalam Radius</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {data.attendances.map((att) => (
                          <tr key={att.id} className="hover:bg-slate-50">
                            <td className="px-4 py-2.5 font-mono tabular-nums text-xs text-slate-600">{att.date}</td>
                            <td className="px-4 py-2.5 font-medium text-slate-900">{att.studentName}</td>
                            <td className="px-4 py-2.5 text-slate-600">{att.subject}</td>
                            <td className="px-4 py-2.5"><StatusTag status={att.status} /></td>
                            <td className="px-4 py-2.5">
                              <div className="inline-flex flex-wrap items-center gap-1">
                                {(['Hadir', 'Izin', 'Sakit', 'Alpa'] as AttendanceStatus[]).map((st) => (
                                  <button
                                    key={st}
                                    type="button"
                                    onClick={() => handleAdminUpdateAttendanceStatus(att.id, st)}
                                    className={`px-2 py-1 text-xs rounded border ${
                                      att.status === st
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                                    }`}
                                  >
                                    {st}
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  onClick={() => handleDeleteAttendance(att.id)}
                                  className={`px-2 py-1 text-xs rounded border inline-flex items-center gap-1 ${
                                    confirmDeleteKey === `att:${att.id}`
                                      ? 'bg-red-600 text-white border-red-600'
                                      : 'bg-white text-red-700 border-red-200 hover:bg-red-50'
                                  }`}
                                >
                                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                                  <span>{confirmDeleteKey === `att:${att.id}` ? 'Yakin Hapus?' : 'Hapus'}</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
            </div>
          )}

          {activeTab === 'tampilan' && (() => {
            const scopeTabs: Array<{ id: 'global' | UserRole; label: string }> = [
              { id: 'global', label: 'Umum & Masuk' },
              { id: 'guru', label: 'Portal Guru' },
              { id: 'siswa', label: 'Portal Siswa' },
              { id: 'orang_tua', label: 'Orang Tua / Wali' },
              { id: 'admin', label: 'Portal Admin' },
            ];
            const activeRoleTheme = appearanceScope !== 'global' ? roleThemes[appearanceScope] : null;
            const activeRoleBannerFile =
              appearanceScope !== 'global' ? roleBannerFiles[appearanceScope] : undefined;
            const activeRoleBannerPreview =
              activeRoleBannerFile?.base64 || activeRoleTheme?.bannerBackgroundUrl || '';
            const previewPrimary =
              activeRoleTheme?.primaryColor || primaryColor || '#0F2A4A';
            const previewSidebar =
              activeRoleTheme?.sidebarColor || sidebarColor || '#0F2A4A';
            const previewBg =
              activeRoleTheme?.pageBackgroundColor || pageBackgroundColor || '#F4F6F9';
            const globalHasImg = heroBgMode !== 'gradient' || Boolean(heroBgFile);
            const globalPreviewVisuals = resolveBannerVisuals({
              fit: heroBannerStyle.fit,
              position: heroBannerStyle.position,
              overlayTone: heroBannerStyle.overlayTone ?? 'dark',
              overlayOpacity: heroBannerStyle.overlayOpacity ?? 70,
              height: heroBannerStyle.height,
              sidebarColor: previewSidebar,
              primaryColor: previewPrimary,
              hasImage: globalHasImg,
            });
            const roleHasImg = Boolean(activeRoleBannerPreview) && activeRoleBannerPreview !== 'none';
            const rolePreviewVisuals = resolveBannerVisuals({
              fit: activeRoleTheme?.bannerFit,
              position: activeRoleTheme?.bannerPosition,
              overlayTone: activeRoleTheme?.bannerOverlayTone ?? 'theme',
              overlayOpacity: activeRoleTheme?.bannerOverlayOpacity ?? 70,
              height: activeRoleTheme?.bannerHeight,
              sidebarColor: previewSidebar,
              primaryColor: previewPrimary,
              hasImage: roleHasImg,
            });

            return (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-5">
                  <div className="border-b border-slate-200 pb-4 space-y-3">
                    <div>
                      <h2 className="font-display font-semibold text-base text-slate-900">
                        Editor Tampilan Web Menyeluruh (Semua Peran)
                      </h2>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Atur tampilan Halaman Masuk, Portal Guru, Siswa/Mahasiswa, Orang Tua/Wali, hingga Admin dalam satu tempat.
                      </p>
                    </div>
                    <div
                      className="flex flex-wrap gap-1.5 p-1 bg-slate-100 rounded-lg"
                      role="tablist"
                      aria-label="Pilih bagian tampilan web yang diedit"
                    >
                      {scopeTabs.map((tab) => {
                        const isActive = appearanceScope === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => setAppearanceScope(tab.id)}
                            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                              isActive
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <form onSubmit={handleSaveAppearance} className="space-y-4">
                    {appearanceScope === 'global' ? (
                      <>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="app-title" className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Nama Aplikasi / Judul Portal
                            </label>
                            <input
                              id="app-title"
                              type="text"
                              value={portalTitle}
                              onChange={(e) => setPortalTitle(e.target.value)}
                              placeholder="Misal: SIAKAD E-Learning"
                              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                              required
                            />
                          </div>
                          <div>
                            <label htmlFor="app-school" className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Nama Sekolah / Institusi
                            </label>
                            <input
                              id="app-school"
                              type="text"
                              value={schoolName}
                              onChange={(e) => setSchoolName(e.target.value)}
                              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                              required
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="app-term" className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Tahun Ajaran / Semester Aktif
                            </label>
                            <input
                              id="app-term"
                              type="text"
                              value={academicTerm}
                              onChange={(e) => setAcademicTerm(e.target.value)}
                              placeholder="Semester Gasal 2026/2027"
                              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                              required
                            />
                          </div>
                          <div>
                            <label htmlFor="app-footer" className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Teks Footer Portal (Semua Halaman)
                            </label>
                            <input
                              id="app-footer"
                              type="text"
                              value={footerText}
                              onChange={(e) => setFooterText(e.target.value)}
                              placeholder="Misal: © 2026 SMK N 2 Malinau · Portal Resmi"
                              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                            />
                          </div>
                        </div>

                        <div>
                          <label htmlFor="app-headline" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Judul Slogan / Banner Halaman Masuk
                          </label>
                          <input
                            id="app-headline"
                            type="text"
                            value={heroHeadline}
                            onChange={(e) => setHeroHeadline(e.target.value)}
                            placeholder="Portal Presensi, Perizinan & Pembelajaran Digital"
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                          />
                        </div>

                        <div>
                          <label htmlFor="app-hero-desc" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Deskripsi Banner Halaman Masuk
                          </label>
                          <textarea
                            id="app-hero-desc"
                            rows={3}
                            value={heroDescription}
                            onChange={(e) => setHeroDescription(e.target.value)}
                            placeholder="Deskripsi singkat fitur portal sekolah di banner halaman masuk..."
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="app-primary" className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Warna Aksen Global (Tombol &amp; Highlight)
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                id="app-primary"
                                type="color"
                                value={primaryColor}
                                onChange={(e) => setPrimaryColor(e.target.value.toUpperCase())}
                                className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                              />
                              <input
                                type="text"
                                aria-label="Kode hex warna utama"
                                value={primaryColor}
                                onChange={(e) => setPrimaryColor(e.target.value.toUpperCase())}
                                className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-2">
                              {['#0F2A4A', '#1D4ED8', '#0F766E', '#7C3AED', '#0369A1'].map((hex) => (
                                <button
                                  key={hex}
                                  type="button"
                                  onClick={() => setPrimaryColor(hex)}
                                  className="px-2 py-0.5 text-[10px] font-mono rounded border border-slate-300 bg-slate-50 hover:bg-slate-100"
                                >
                                  {hex}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <label htmlFor="app-sidebar" className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Warna Sidebar &amp; Header Global
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                id="app-sidebar"
                                type="color"
                                value={sidebarColor}
                                onChange={(e) => setSidebarColor(e.target.value.toUpperCase())}
                                className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                              />
                              <input
                                type="text"
                                aria-label="Kode hex warna sidebar"
                                value={sidebarColor}
                                onChange={(e) => setSidebarColor(e.target.value.toUpperCase())}
                                className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-2">
                              {['#0F2A4A', '#111827', '#134E4A', '#312E81', '#3F1D2B'].map((hex) => (
                                <button
                                  key={hex}
                                  type="button"
                                  onClick={() => setSidebarColor(hex)}
                                  className="px-2 py-0.5 text-[10px] font-mono rounded border border-slate-300 bg-slate-50 hover:bg-slate-100"
                                >
                                  {hex}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div>
                          <label htmlFor="app-page-bg" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Warna Latar Belakang Halaman Masuk &amp; Global
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              id="app-page-bg"
                              type="color"
                              value={pageBackgroundColor}
                              onChange={(e) => setPageBackgroundColor(e.target.value.toUpperCase())}
                              className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                            />
                            <input
                              type="text"
                              aria-label="Kode hex latar belakang halaman"
                              value={pageBackgroundColor}
                              onChange={(e) => setPageBackgroundColor(e.target.value.toUpperCase())}
                              className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                            />
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            {['#F4F6F9', '#EEF2FF', '#ECFEFF', '#F0FDF4', '#FFFBEB'].map((hex) => (
                              <button
                                key={hex}
                                type="button"
                                onClick={() => setPageBackgroundColor(hex)}
                                className="px-2 py-0.5 text-[10px] font-mono rounded border border-slate-300 bg-slate-50 hover:bg-slate-100"
                              >
                                {hex}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label htmlFor="app-hero-bg-upload" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Gambar Latar Belakang Banner Halaman Masuk (PNG, JPG, WEBP, SVG — maks 2 MB)
                          </label>
                          <div className="flex flex-wrap items-center gap-2.5">
                            <label
                              htmlFor="app-hero-bg-upload"
                              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold border border-slate-300 rounded-md bg-slate-50 hover:bg-slate-100 cursor-pointer"
                            >
                              <ImagePlus className="w-4 h-4" aria-hidden="true" />
                              <span>Pilih Foto Latar Belakang</span>
                            </label>
                            <input
                              id="app-hero-bg-upload"
                              type="file"
                              accept=".png,.jpg,.jpeg,.webp,.svg"
                              onChange={handleHeroBgFileChange}
                              className="sr-only"
                            />
                            <button
                              type="button"
                              onClick={handleUseGradientHeroBg}
                              disabled={savingAppearance}
                              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border rounded-md ${
                                heroBgMode === 'gradient' && !heroBgFile
                                  ? 'bg-slate-900 text-white border-slate-900'
                                  : 'border-slate-300 hover:bg-slate-50 text-slate-700'
                              }`}
                            >
                              <span>Gunakan Gradien Warna</span>
                            </button>
                            {(branding.heroBackgroundUrl || heroBgFile) && (
                              <button
                                type="button"
                                onClick={handleResetHeroBg}
                                disabled={savingAppearance}
                                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50 text-slate-700"
                              >
                                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Reset Latar Bawaan</span>
                              </button>
                            )}
                          </div>
                          {heroBgFile && (
                            <div className="mt-1.5 text-xs text-emerald-700 font-medium">
                              Foto latar siap disimpan: {heroBgFile.name}
                            </div>
                          )}
                        </div>

                        <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3">
                          <div className="text-xs font-semibold text-slate-900">
                            Penyesuaian Foto &amp; Keselarasan Tema Halaman Masuk
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                                Bingkai Foto
                              </span>
                              <div className="flex gap-1.5">
                                {([
                                  ['cover', 'Penuhi Bingkai'],
                                  ['contain', 'Utuh Tanpa Potong'],
                                ] as Array<[BannerPhotoFit, string]>).map(([val, lbl]) => (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() => updateHeroBannerStyleField('fit', val)}
                                    className={`flex-1 px-2.5 py-1.5 text-[11px] font-medium rounded border whitespace-nowrap ${
                                      (heroBannerStyle.fit ?? 'cover') === val
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                    }`}
                                  >
                                    {lbl}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div>
                              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                                Tinggi Banner
                              </span>
                              <div className="flex gap-1.5">
                                {([
                                  ['compact', 'Ringkas'],
                                  ['normal', 'Sedang'],
                                  ['tall', 'Tinggi'],
                                ] as Array<[BannerHeightPreset, string]>).map(([val, lbl]) => (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() => updateHeroBannerStyleField('height', val)}
                                    className={`flex-1 px-2.5 py-1.5 text-[11px] font-medium rounded border whitespace-nowrap ${
                                      (heroBannerStyle.height ?? 'normal') === val
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                    }`}
                                  >
                                    {lbl}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div>
                            <span className="block text-[11px] font-medium text-slate-600 mb-1">
                              Posisi Fokus Foto
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {([
                                ['top', 'Atas'],
                                ['center', 'Tengah'],
                                ['bottom', 'Bawah'],
                                ['left', 'Kiri'],
                                ['right', 'Kanan'],
                              ] as Array<[BannerPhotoPosition, string]>).map(([val, lbl]) => (
                                <button
                                  key={val}
                                  type="button"
                                  onClick={() => updateHeroBannerStyleField('position', val)}
                                  className={`px-2.5 py-1 text-[11px] font-medium rounded border whitespace-nowrap ${
                                    (heroBannerStyle.position ?? 'center') === val
                                      ? 'bg-slate-900 text-white border-slate-900'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                  }`}
                                >
                                  {lbl}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                            <div>
                              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                                Paduan Lapisan Foto &amp; Tema
                              </span>
                              <div className="grid grid-cols-2 gap-1.5">
                                {([
                                  ['theme', 'Selaras Tema'],
                                  ['dark', 'Gelap Kontras'],
                                  ['light', 'Terang Lembut'],
                                  ['none', 'Minimal Alami'],
                                ] as Array<[BannerOverlayTone, string]>).map(([val, lbl]) => (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() => updateHeroBannerStyleField('overlayTone', val)}
                                    className={`px-2 py-1.5 text-[11px] font-medium rounded border whitespace-nowrap ${
                                      (heroBannerStyle.overlayTone ?? 'dark') === val
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                    }`}
                                  >
                                    {lbl}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div>
                              <div className="flex items-center justify-between text-[11px] font-medium text-slate-600 mb-1">
                                <label htmlFor="hero-overlay-opacity">Ketebalan Lapisan Warna</label>
                                <span className="font-mono tabular-nums text-slate-900">
                                  {heroBannerStyle.overlayOpacity ?? 70}%
                                </span>
                              </div>
                              <input
                                id="hero-overlay-opacity"
                                type="range"
                                min={0}
                                max={90}
                                step={5}
                                value={heroBannerStyle.overlayOpacity ?? 70}
                                onChange={(e) =>
                                  updateHeroBannerStyleField('overlayOpacity', Number(e.target.value))
                                }
                                className="w-full accent-[var(--brand-primary,#0F2A4A)] cursor-pointer"
                              />
                            </div>
                          </div>
                        </div>

                        <div>
                          <label htmlFor="app-logo-upload" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Unggah Logo Sekolah Baru (PNG, JPG, WEBP, SVG — maks 2 MB)
                          </label>
                          <div className="flex flex-wrap items-center gap-3">
                            <label
                              htmlFor="app-logo-upload"
                              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold border border-slate-300 rounded-md bg-slate-50 hover:bg-slate-100 cursor-pointer"
                            >
                              <ImagePlus className="w-4 h-4" aria-hidden="true" />
                              <span>Pilih Berkas Logo</span>
                            </label>
                            <input
                              id="app-logo-upload"
                              type="file"
                              accept=".png,.jpg,.jpeg,.webp,.svg"
                              onChange={handleLogoFileChange}
                              className="sr-only"
                            />
                            {logoFile && (
                              <span className="text-xs text-emerald-700 font-medium">
                                Siap disimpan: {logoFile.name}
                              </span>
                            )}
                            {branding.logoUrl && (
                              <button
                                type="button"
                                onClick={handleResetLogo}
                                disabled={savingAppearance}
                                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50 text-slate-700"
                              >
                                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Reset Logo Bawaan</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </>
                    ) : activeRoleTheme ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                          <div className="text-xs text-slate-600">
                            Menyesuaikan tampilan khusus untuk{' '}
                            <span className="font-semibold text-slate-900">
                              {scopeTabs.find((s) => s.id === appearanceScope)?.label}
                            </span>{' '}
                            dan kartu akses di Halaman Masuk.
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                updateRoleThemeField(appearanceScope, 'primaryColor', primaryColor);
                                updateRoleThemeField(appearanceScope, 'sidebarColor', sidebarColor);
                                updateRoleThemeField(
                                  appearanceScope,
                                  'pageBackgroundColor',
                                  pageBackgroundColor,
                                );
                              }}
                              className="px-2.5 py-1 text-xs font-medium border border-slate-300 rounded bg-slate-50 hover:bg-slate-100 whitespace-nowrap"
                            >
                              Samakan Warna Global
                            </button>
                            <button
                              type="button"
                              onClick={() => applyRolePhotoStyleToAll(appearanceScope)}
                              className="px-2.5 py-1 text-xs font-medium border border-slate-300 rounded bg-slate-50 hover:bg-slate-100 whitespace-nowrap"
                            >
                              Terapkan Gaya ke Semua Peran
                            </button>
                            <button
                              type="button"
                              disabled={savingAppearance}
                              onClick={() => void handleResetRoleTheme(appearanceScope)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-slate-300 rounded hover:bg-slate-50 text-slate-700 whitespace-nowrap"
                            >
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                              <span>Reset Peran</span>
                            </button>
                          </div>
                        </div>

                        <div>
                          <label htmlFor="role-portal-label" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Nama / Judul Portal Peran
                          </label>
                          <input
                            id="role-portal-label"
                            type="text"
                            value={activeRoleTheme.portalLabel}
                            onChange={(e) =>
                              updateRoleThemeField(appearanceScope, 'portalLabel', e.target.value)
                            }
                            placeholder="Misal: Portal Guru & Wali Kelas"
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                            required
                          />
                        </div>

                        <div>
                          <label htmlFor="role-welcome-title" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Judul Header Sambutan di Halaman Kerja
                          </label>
                          <input
                            id="role-welcome-title"
                            type="text"
                            value={activeRoleTheme.welcomeTitle}
                            onChange={(e) =>
                              updateRoleThemeField(appearanceScope, 'welcomeTitle', e.target.value)
                            }
                            placeholder="Kosongkan bila tidak ingin menampilkan banner sambutan"
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                          />
                        </div>

                        <div>
                          <label htmlFor="role-welcome-subtitle" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Deskripsi Sambutan &amp; Ringkasan Peran (Juga Tampil di Halaman Masuk)
                          </label>
                          <textarea
                            id="role-welcome-subtitle"
                            rows={3}
                            value={activeRoleTheme.welcomeSubtitle}
                            onChange={(e) =>
                              updateRoleThemeField(appearanceScope, 'welcomeSubtitle', e.target.value)
                            }
                            placeholder="Deskripsi panduan singkat untuk peran ini..."
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="role-primary" className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Warna Tombol &amp; Aksen Peran
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                id="role-primary"
                                type="color"
                                value={activeRoleTheme.primaryColor || '#0F2A4A'}
                                onChange={(e) =>
                                  updateRoleThemeField(
                                    appearanceScope,
                                    'primaryColor',
                                    e.target.value.toUpperCase(),
                                  )
                                }
                                className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                              />
                              <input
                                type="text"
                                aria-label="Kode hex warna tombol peran"
                                value={activeRoleTheme.primaryColor}
                                onChange={(e) =>
                                  updateRoleThemeField(
                                    appearanceScope,
                                    'primaryColor',
                                    e.target.value.toUpperCase(),
                                  )
                                }
                                className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-2">
                              {['#0F2A4A', '#1D4ED8', '#0F766E', '#047857', '#B45309'].map((hex) => (
                                <button
                                  key={hex}
                                  type="button"
                                  onClick={() => updateRoleThemeField(appearanceScope, 'primaryColor', hex)}
                                  className="px-2 py-0.5 text-[10px] font-mono rounded border border-slate-300 bg-slate-50 hover:bg-slate-100"
                                >
                                  {hex}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <label htmlFor="role-sidebar" className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Warna Sidebar Menu Peran
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                id="role-sidebar"
                                type="color"
                                value={activeRoleTheme.sidebarColor || '#0F2A4A'}
                                onChange={(e) =>
                                  updateRoleThemeField(
                                    appearanceScope,
                                    'sidebarColor',
                                    e.target.value.toUpperCase(),
                                  )
                                }
                                className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                              />
                              <input
                                type="text"
                                aria-label="Kode hex warna sidebar peran"
                                value={activeRoleTheme.sidebarColor}
                                onChange={(e) =>
                                  updateRoleThemeField(
                                    appearanceScope,
                                    'sidebarColor',
                                    e.target.value.toUpperCase(),
                                  )
                                }
                                className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-2">
                              {['#0F2A4A', '#111827', '#134E4A', '#1E3A8A', '#3B0764'].map((hex) => (
                                <button
                                  key={hex}
                                  type="button"
                                  onClick={() => updateRoleThemeField(appearanceScope, 'sidebarColor', hex)}
                                  className="px-2 py-0.5 text-[10px] font-mono rounded border border-slate-300 bg-slate-50 hover:bg-slate-100"
                                >
                                  {hex}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div>
                          <label htmlFor="role-page-bg" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Warna Latar Halaman Kerja Peran
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              id="role-page-bg"
                              type="color"
                              value={activeRoleTheme.pageBackgroundColor || '#F4F6F9'}
                              onChange={(e) =>
                                updateRoleThemeField(
                                  appearanceScope,
                                  'pageBackgroundColor',
                                  e.target.value.toUpperCase(),
                                )
                              }
                              className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                            />
                            <input
                              type="text"
                              aria-label="Kode hex latar belakang peran"
                              value={activeRoleTheme.pageBackgroundColor}
                              onChange={(e) =>
                                updateRoleThemeField(
                                  appearanceScope,
                                  'pageBackgroundColor',
                                  e.target.value.toUpperCase(),
                                )
                              }
                              className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                            />
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            {['#F4F6F9', '#EEF2FF', '#ECFEFF', '#F0FDF4', '#FFFBEB'].map((hex) => (
                              <button
                                key={hex}
                                type="button"
                                onClick={() =>
                                  updateRoleThemeField(appearanceScope, 'pageBackgroundColor', hex)
                                }
                                className="px-2 py-0.5 text-[10px] font-mono rounded border border-slate-300 bg-slate-50 hover:bg-slate-100"
                              >
                                {hex}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label htmlFor="role-banner-upload" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Gambar Latar Header Sambutan Peran (Opsional — maks 2 MB)
                          </label>
                          <div className="flex flex-wrap items-center gap-2.5">
                            <label
                              htmlFor="role-banner-upload"
                              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold border border-slate-300 rounded-md bg-slate-50 hover:bg-slate-100 cursor-pointer"
                            >
                              <ImagePlus className="w-4 h-4" aria-hidden="true" />
                              <span>Pilih Foto Header Peran</span>
                            </label>
                            <input
                              id="role-banner-upload"
                              type="file"
                              accept=".png,.jpg,.jpeg,.webp,.svg"
                              onChange={(e) => void handleRoleBannerFileChange(appearanceScope, e)}
                              className="sr-only"
                            />
                            {(heroBgFile || (branding.heroBackgroundUrl && branding.heroBackgroundUrl !== 'none')) && (
                              <button
                                type="button"
                                onClick={() => applyHeroPhotoToRole(appearanceScope)}
                                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-md bg-white hover:bg-slate-50 text-slate-700 whitespace-nowrap"
                              >
                                Gunakan Foto Halaman Masuk
                              </button>
                            )}
                            {(activeRoleBannerPreview && activeRoleBannerPreview !== 'none') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRoleBannerFiles((prev) => {
                                    if (!prev[appearanceScope]) return prev;
                                    const copy = { ...prev };
                                    delete copy[appearanceScope];
                                    return copy;
                                  });
                                  updateRoleThemeField(appearanceScope, 'bannerBackgroundUrl', 'none');
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50 text-slate-700"
                              >
                                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Gunakan Gradien Warna Saja</span>
                              </button>
                            )}
                          </div>
                          {activeRoleBannerFile && (
                            <div className="mt-1.5 text-xs text-emerald-700 font-medium">
                              Foto header siap disimpan: {activeRoleBannerFile.name}
                            </div>
                          )}
                        </div>

                        <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3">
                          <div className="text-xs font-semibold text-slate-900">
                            Penyesuaian Foto &amp; Keselarasan Tema Portal Ini
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                                Bingkai Foto
                              </span>
                              <div className="flex gap-1.5">
                                {([
                                  ['cover', 'Penuhi Bingkai'],
                                  ['contain', 'Utuh Tanpa Potong'],
                                ] as Array<[BannerPhotoFit, string]>).map(([val, lbl]) => (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() => updateRoleThemeField(appearanceScope, 'bannerFit', val)}
                                    className={`flex-1 px-2.5 py-1.5 text-[11px] font-medium rounded border whitespace-nowrap ${
                                      (activeRoleTheme.bannerFit ?? 'cover') === val
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                    }`}
                                  >
                                    {lbl}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div>
                              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                                Tinggi Header
                              </span>
                              <div className="flex gap-1.5">
                                {([
                                  ['compact', 'Ringkas'],
                                  ['normal', 'Sedang'],
                                  ['tall', 'Tinggi'],
                                ] as Array<[BannerHeightPreset, string]>).map(([val, lbl]) => (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() => updateRoleThemeField(appearanceScope, 'bannerHeight', val)}
                                    className={`flex-1 px-2.5 py-1.5 text-[11px] font-medium rounded border whitespace-nowrap ${
                                      (activeRoleTheme.bannerHeight ?? 'normal') === val
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                    }`}
                                  >
                                    {lbl}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div>
                            <span className="block text-[11px] font-medium text-slate-600 mb-1">
                              Posisi Fokus Foto
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {([
                                ['top', 'Atas'],
                                ['center', 'Tengah'],
                                ['bottom', 'Bawah'],
                                ['left', 'Kiri'],
                                ['right', 'Kanan'],
                              ] as Array<[BannerPhotoPosition, string]>).map(([val, lbl]) => (
                                <button
                                  key={val}
                                  type="button"
                                  onClick={() => updateRoleThemeField(appearanceScope, 'bannerPosition', val)}
                                  className={`px-2.5 py-1 text-[11px] font-medium rounded border whitespace-nowrap ${
                                    (activeRoleTheme.bannerPosition ?? 'center') === val
                                      ? 'bg-slate-900 text-white border-slate-900'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                  }`}
                                >
                                  {lbl}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                            <div>
                              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                                Paduan Lapisan Foto &amp; Tema
                              </span>
                              <div className="grid grid-cols-2 gap-1.5">
                                {([
                                  ['theme', 'Selaras Tema'],
                                  ['dark', 'Gelap Kontras'],
                                  ['light', 'Terang Lembut'],
                                  ['none', 'Minimal Alami'],
                                ] as Array<[BannerOverlayTone, string]>).map(([val, lbl]) => (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() =>
                                      updateRoleThemeField(appearanceScope, 'bannerOverlayTone', val)
                                    }
                                    className={`px-2 py-1.5 text-[11px] font-medium rounded border whitespace-nowrap ${
                                      (activeRoleTheme.bannerOverlayTone ?? 'theme') === val
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                    }`}
                                  >
                                    {lbl}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div>
                              <div className="flex items-center justify-between text-[11px] font-medium text-slate-600 mb-1">
                                <label htmlFor="role-overlay-opacity">Ketebalan Lapisan Warna</label>
                                <span className="font-mono tabular-nums text-slate-900">
                                  {activeRoleTheme.bannerOverlayOpacity ?? 70}%
                                </span>
                              </div>
                              <input
                                id="role-overlay-opacity"
                                type="range"
                                min={0}
                                max={90}
                                step={5}
                                value={activeRoleTheme.bannerOverlayOpacity ?? 70}
                                onChange={(e) =>
                                  updateRoleThemeField(
                                    appearanceScope,
                                    'bannerOverlayOpacity',
                                    Number(e.target.value),
                                  )
                                }
                                className="w-full accent-[var(--brand-primary,#0F2A4A)] cursor-pointer"
                              />
                            </div>
                          </div>
                        </div>
                      </>
                    ) : null}

                    <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                      <span className="text-xs text-slate-500">
                        Menyimpan ke database dan langsung diterapkan ke semua pengguna.
                      </span>
                      <button
                        type="submit"
                        disabled={savingAppearance}
                        className="px-5 py-2.5 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60 whitespace-nowrap"
                      >
                        {savingAppearance ? 'Menyimpan...' : 'Simpan Semua Tampilan'}
                      </button>
                    </div>
                  </form>
                </section>

                <section className="lg:col-span-5 lg:sticky lg:top-4 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display font-semibold text-sm text-slate-900">
                      Pratinjau Langsung ({scopeTabs.find((s) => s.id === appearanceScope)?.label})
                    </h3>
                  </div>

                  <div className="rounded-lg overflow-hidden border border-slate-200">
                    <div
                      className="p-4 text-white flex items-center justify-between gap-3"
                      style={{ backgroundColor: previewSidebar }}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <AcademicCrest
                          className="w-9 h-9"
                          logoUrl={logoFile ? logoFile.base64 : branding.logoUrl}
                        />
                        <div className="min-w-0">
                          <div className="font-display font-bold text-sm text-white truncate">
                            {portalTitle || branding.portalTitle}
                          </div>
                          <div className="text-xs text-slate-300 truncate">
                            {activeRoleTheme ? activeRoleTheme.portalLabel : schoolName || branding.schoolName}
                          </div>
                        </div>
                      </div>
                      <span className="text-[11px] text-slate-200 shrink-0">{academicTerm}</span>
                    </div>

                    <div className="p-4 space-y-3" style={{ backgroundColor: previewBg }}>
                      {appearanceScope === 'global' ? (
                        <div
                          className="relative rounded-md overflow-hidden border border-slate-200"
                          style={{ background: globalPreviewVisuals.containerBackground }}
                        >
                          {!globalHasImg ? (
                            <div
                              className={`w-full ${globalPreviewVisuals.previewHeroHeightClass}`}
                              aria-hidden="true"
                            />
                          ) : (
                            <img
                              src={
                                heroBgFile?.base64 ||
                                (branding.heroBackgroundUrl && branding.heroBackgroundUrl !== 'none'
                                  ? branding.heroBackgroundUrl
                                  : defaultHeroCampusImg)
                              }
                              alt="Pratinjau Latar Belakang Banner"
                              className={`w-full ${globalPreviewVisuals.previewHeroHeightClass} ${globalPreviewVisuals.objectFitClass}`}
                              style={{ objectPosition: globalPreviewVisuals.objectPosition }}
                            />
                          )}
                          <div
                            className="absolute inset-0 flex flex-col justify-end p-4"
                            style={{ background: globalPreviewVisuals.overlayBackground }}
                          >
                            <div
                              className={`text-[10px] font-semibold mb-1 ${
                                globalPreviewVisuals.isLightText ? 'text-amber-300' : 'text-slate-700'
                              }`}
                            >
                              {schoolName || branding.schoolName} · Portal Akademik Terpadu
                            </div>
                            <div
                              className={`font-display font-bold text-sm leading-snug ${
                                globalPreviewVisuals.isLightText ? 'text-white' : 'text-slate-950'
                              }`}
                            >
                              {heroHeadline || branding.heroHeadline}
                            </div>
                            {heroDescription.trim() && (
                              <p
                                className={`text-[11px] mt-1 line-clamp-2 ${
                                  globalPreviewVisuals.isLightText ? 'text-slate-100' : 'text-slate-700'
                                }`}
                              >
                                {heroDescription}
                              </p>
                            )}
                          </div>
                        </div>
                      ) : activeRoleTheme ? (
                        <div
                          className={`relative rounded-md overflow-hidden border border-slate-200 flex ${rolePreviewVisuals.previewRoleMinHeightClass} ${
                            rolePreviewVisuals.isLightText ? 'text-white' : 'text-slate-900'
                          }`}
                          style={{ background: rolePreviewVisuals.containerBackground }}
                        >
                          {roleHasImg && (
                            <img
                              src={activeRoleBannerPreview}
                              alt="Pratinjau Header Peran"
                              className={`absolute inset-0 w-full h-full ${rolePreviewVisuals.objectFitClass}`}
                              style={{ objectPosition: rolePreviewVisuals.objectPosition }}
                            />
                          )}
                          <div
                            className="relative w-full p-4 flex items-end justify-between gap-3"
                            style={{ background: rolePreviewVisuals.overlayBackground }}
                          >
                            <div className="min-w-0 space-y-1">
                              <div
                                className={`text-[10px] font-semibold ${
                                  rolePreviewVisuals.isLightText ? 'text-amber-300' : 'text-slate-700'
                                }`}
                              >
                                {schoolName || branding.schoolName} · {activeRoleTheme.portalLabel}
                              </div>
                              <div
                                className={`font-display font-bold text-sm ${
                                  rolePreviewVisuals.isLightText ? 'text-white' : 'text-slate-950'
                                }`}
                              >
                                {activeRoleTheme.welcomeTitle || '(Header Sambutan Dinonaktifkan)'}
                              </div>
                              <p
                                className={`text-[11px] line-clamp-2 ${
                                  rolePreviewVisuals.isLightText ? 'text-slate-100' : 'text-slate-700'
                                }`}
                              >
                                {activeRoleTheme.welcomeSubtitle}
                              </p>
                            </div>
                          </div>
                        </div>
                      ) : null}

                      <div className="p-3 bg-white rounded border border-slate-200 flex items-center justify-between gap-3">
                        <span className="text-xs text-slate-600">Contoh Tombol Aktif:</span>
                        <span
                          className="px-3.5 py-1.5 rounded text-xs font-semibold text-white"
                          style={{ backgroundColor: previewPrimary }}
                        >
                          {activeRoleTheme ? activeRoleTheme.portalLabel : portalTitle || 'SIAKAD'}
                        </span>
                      </div>

                      <div className="text-center text-[11px] text-slate-500 pt-1">
                        Footer: {footerText.trim() || `${portalTitle || branding.portalTitle} · ${schoolName || branding.schoolName}`}
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            );
          })()}

          {activeTab === 'tugas' && (
            <div className="space-y-6">
              <PretestBuilderPanel
                classes={data.classes}
                roleLabel="Admin Sekolah"
                onCreated={async (msg) => {
                  setFeedback({ type: 'ok', text: msg });
                  await loadData();
                }}
                onError={(err) => setFeedback(err ? { type: 'err', text: err } : null)}
              />

              {/* Published Tasks & Student Submissions */}
              <section className="space-y-3">
                {data.tasks.map((t) => {
                  const isOpen = expandedTaskId === t.id;
                  return (
                    <div key={t.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span>
                              {t.type === 'pretest' ? 'Pre-test' : 'Tugas Upload'} · {t.subject} · Tenggat{' '}
                              <span className="font-mono">{t.deadline.replace('T', ' ')}</span>
                            </span>
                            {t.type === 'pretest' && t.durationMinutes && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-mono">
                                <Clock className="w-3 h-3" aria-hidden="true" />
                                {t.durationMinutes} mnt
                              </span>
                            )}
                            {t.sourceMaterialName && (
                              <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                                Materi: {t.sourceMaterialName}
                              </span>
                            )}
                          </div>
                          <h3 className="font-display font-semibold text-base text-slate-900">{t.title}</h3>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setExpandedTaskId(isOpen ? null : t.id)}
                            className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded hover:bg-slate-50"
                          >
                            {isOpen ? 'Tutup Pengumpulan' : `Lihat Pengumpulan (${t.submissions.length})`}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteTask(t.id)}
                            className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded border ${
                              confirmDeleteKey === `task:${t.id}`
                                ? 'bg-red-600 text-white border-red-600'
                                : 'border-red-200 text-red-700 hover:bg-red-50'
                            }`}
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            <span>{confirmDeleteKey === `task:${t.id}` ? 'Yakin Hapus?' : 'Hapus'}</span>
                          </button>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="pt-3 border-t border-slate-200">
                          {t.submissions.length === 0 ? (
                            <div className="text-xs text-slate-500">Belum ada siswa yang mengumpulkan.</div>
                          ) : (
                            <div className="divide-y divide-slate-200">
                              {t.submissions.map((sub) => (
                                <div key={sub.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <div className="space-y-1">
                                    <div>
                                      <strong className="text-slate-900">{sub.studentName}</strong> ({sub.className}) ·{' '}
                                      {sub.status} · <span className="font-mono">{new Date(sub.submittedAt).toLocaleString('id-ID')}</span>
                                      {typeof sub.score === 'number' && (
                                        <span className="ml-2 font-mono font-bold text-emerald-700">Skor: {sub.score}</span>
                                      )}
                                      {(sub.violationCount ?? 0) > 0 && (
                                        <span className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 font-semibold">
                                          <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                                          Keluar Aplikasi {sub.violationCount}x
                                        </span>
                                      )}
                                    </div>
                                    {sub.violationLog && sub.violationLog.length > 0 && (
                                      <div className="text-[11px] text-red-700">
                                        Catatan pengawas: {sub.violationLog.join(' · ')}
                                      </div>
                                    )}
                                  </div>
                                  {sub.filePath && sub.fileName && (
                                    <button
                                      type="button"
                                      onClick={() => downloadAuthenticatedUpload(sub.filePath!, sub.fileName!)}
                                      className="text-[var(--brand-primary,#0F2A4A)] font-semibold hover:underline"
                                    >
                                      Unduh Berkas ({sub.fileName})
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            </div>
          )}

          {activeTab === 'master' && (
            <div className="space-y-6">
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700">
                <div className="space-y-1">
                  <div className="font-semibold text-slate-900">
                    Akun Aktif di Server Ini: {data.teachers.length} Guru · {data.students.length} Siswa/Mahasiswa · {data.classes.length} Kelas
                  </div>
                  <p>
                    Guru &amp; Siswa dapat masuk bersamaan dari perangkat masing-masing menggunakan{' '}
                    <span className="font-semibold">Kode (NIP / NISN)</span> atau{' '}
                    <span className="font-semibold">Nama Lengkap</span> + Kata Sandi (minimal 6 karakter).
                  </p>
                </div>
                {data.classes.length === 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const el = document.getElementById('m-new-class');
                      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      el?.focus();
                    }}
                    className="px-3 py-1.5 bg-[var(--brand-primary,#0F2A4A)] text-white rounded-md font-semibold shrink-0"
                  >
                    1. Buat Kelas Dulu
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Add Teacher */}
                <section className="bg-white border border-slate-200 rounded-lg p-6">
                  <div className="flex items-center gap-2 mb-4">
                    <UserPlus className="w-4 h-4 text-[var(--brand-primary,#0F2A4A)]" aria-hidden="true" />
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Tambah Akun Guru / Wali Kelas / BK
                    </h2>
                  </div>
                  <form onSubmit={handleAddTeacher} className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="m-nip" className="block text-xs font-semibold text-slate-700 mb-1">
                          NIP / Kode Guru (Unik)
                        </label>
                        <input
                          id="m-nip"
                          type="text"
                          value={newTeacherNip}
                          onChange={(e) => setNewTeacherNip(e.target.value)}
                          placeholder="Contoh: 19880412"
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="m-tpass" className="block text-xs font-semibold text-slate-700 mb-1">
                          Kata Sandi Guru
                        </label>
                        <PasswordInput
                          id="m-tpass"
                          minLength={6}
                          value={newTeacherPass}
                          onChange={(e) => setNewTeacherPass(e.target.value)}
                          placeholder="Minimal 6 karakter"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor="m-tname" className="block text-xs font-semibold text-slate-700 mb-1">
                        Nama Lengkap &amp; Gelar Guru
                      </label>
                      <input
                        id="m-tname"
                        type="text"
                        value={newTeacherName}
                        onChange={(e) => setNewTeacherName(e.target.value)}
                        placeholder="Contoh: Budi Santoso, S.Kom."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                        required
                      />
                    </div>
                    <div className="flex flex-wrap gap-4 pt-1">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={newTeacherHomeroom}
                          onChange={(e) => setNewTeacherHomeroom(e.target.checked)}
                        />
                        <span>Wali Kelas</span>
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={newTeacherPicket}
                          onChange={(e) => setNewTeacherPicket(e.target.checked)}
                        />
                        <span>Guru Piket &amp; BK</span>
                      </label>
                    </div>
                    <button
                      type="submit"
                      disabled={savingTeacher}
                      className="w-full py-2 px-4 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-50"
                    >
                      {savingTeacher ? 'Menyimpan...' : 'Simpan Akun Guru'}
                    </button>
                  </form>
                </section>

                {/* Add Student */}
                <section className="bg-white border border-slate-200 rounded-lg p-6">
                  <h2 className="font-display font-semibold text-base text-slate-900 mb-4">
                    Tambah Siswa / Mahasiswa &amp; Relasi Orang Tua
                  </h2>
                  {data.classes.length === 0 && (
                    <div className="mb-3 p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Buat minimal 1 kelas terlebih dahulu di panel <strong>Tambah Kelas</strong> di bawah agar tombol Simpan Siswa aktif.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const el = document.getElementById('m-new-class');
                          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          el?.focus();
                        }}
                        className="px-2.5 py-1 bg-amber-900 text-white rounded font-semibold shrink-0"
                      >
                        Ke Tambah Kelas
                      </button>
                    </div>
                  )}
                  <form onSubmit={handleAddStudent} className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="m-nis" className="block text-xs font-semibold text-slate-700 mb-1">
                          NIS / NISN / Kode (Unik)
                        </label>
                        <input
                          id="m-nis"
                          type="text"
                          value={newNis}
                          onChange={(e) => setNewNis(e.target.value)}
                          placeholder="20261001"
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="m-cls" className="block text-xs font-semibold text-slate-700 mb-1">
                          Kelas
                        </label>
                        <select
                          id="m-cls"
                          value={newStuClassId}
                          onChange={(e) => setNewStuClassId(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                          required
                        >
                          {data.classes.length === 0 ? (
                            <option value="">Buat kelas terlebih dahulu</option>
                          ) : (
                            data.classes.map((c) => (
                              <option key={c.id} value={c.id}>{c.name}</option>
                            ))
                          )}
                        </select>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="m-name" className="block text-xs font-semibold text-slate-700 mb-1">
                          Nama Lengkap Siswa
                        </label>
                        <input
                          id="m-name"
                          type="text"
                          value={newStuName}
                          onChange={(e) => setNewStuName(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="m-pass" className="block text-xs font-semibold text-slate-700 mb-1">
                          Kata Sandi Siswa (min. 6)
                        </label>
                        <PasswordInput
                          id="m-pass"
                          minLength={6}
                          value={newStuPass}
                          onChange={(e) => setNewStuPass(e.target.value)}
                          placeholder="Minimal 6 karakter"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label htmlFor="m-pname" className="block text-xs font-semibold text-slate-700 mb-1">
                          Nama Orang Tua (Opsional)
                        </label>
                        <input
                          id="m-pname"
                          type="text"
                          value={newParentName}
                          onChange={(e) => setNewParentName(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                        />
                      </div>
                      <div>
                        <label htmlFor="m-puser" className="block text-xs font-semibold text-slate-700 mb-1">
                          ID Login Orang Tua
                        </label>
                        <input
                          id="m-puser"
                          type="text"
                          value={newParentUsername}
                          onChange={(e) => setNewParentUsername(e.target.value)}
                          placeholder="wali.nama"
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                        />
                      </div>
                      <div>
                        <label htmlFor="m-ppass" className="block text-xs font-semibold text-slate-700 mb-1">
                          Sandi Orang Tua
                        </label>
                        <PasswordInput
                          id="m-ppass"
                          minLength={6}
                          value={newParentPass}
                          onChange={(e) => setNewParentPass(e.target.value)}
                          placeholder="Min. 6 karakter"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                          required={Boolean(newParentName.trim() || newParentUsername.trim())}
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={data.classes.length === 0 || savingStudent}
                      className="w-full py-2 px-4 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-50"
                    >
                      {savingStudent ? 'Menyimpan...' : 'Simpan Siswa Baru'}
                    </button>
                  </form>
                </section>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Add Class & Schedule */}
                <section className="bg-white border border-slate-200 rounded-lg p-6">
                  <h2 className="font-display font-semibold text-base text-slate-900 mb-3">
                    Tambah Kelas &amp; Jadwal Pelajaran
                  </h2>
                  <form onSubmit={handleAddClass} className="flex flex-wrap gap-2 mb-5 pb-5 border-b border-slate-200">
                    <input
                      id="m-new-class"
                      type="text"
                      placeholder="Nama Kelas (mis. XII RPL 1)"
                      aria-label="Nama Kelas Baru"
                      value={newClassName}
                      onChange={(e) => setNewClassName(e.target.value)}
                      className="flex-1 min-w-[140px] px-3 py-2 text-sm border border-slate-300 rounded-md"
                      required
                    />
                    <select
                      aria-label="Wali Kelas"
                      value={newClassHomeroom}
                      onChange={(e) => setNewClassHomeroom(e.target.value)}
                      className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">-- Wali Kelas (Opsional) --</option>
                      {data.teachers.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      disabled={savingClass}
                      className="px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-md disabled:opacity-50"
                    >
                      {savingClass ? 'Menyimpan...' : 'Buat Kelas'}
                    </button>
                  </form>

                  <form onSubmit={handleAddSchedule} className="grid grid-cols-2 gap-2.5">
                    <select
                      aria-label="Kelas Jadwal"
                      value={newSchClassId}
                      onChange={(e) => setNewSchClassId(e.target.value)}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      required
                    >
                      {data.classes.length === 0 ? (
                        <option value="">Belum ada kelas</option>
                      ) : (
                        data.classes.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))
                      )}
                    </select>
                    <select
                      aria-label="Guru Pengampu"
                      value={newSchTeacherId}
                      onChange={(e) => setNewSchTeacherId(e.target.value)}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      required
                    >
                      {data.teachers.length === 0 ? (
                        <option value="">Belum ada guru</option>
                      ) : (
                        data.teachers.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))
                      )}
                    </select>
                    <input
                      type="text"
                      placeholder="Mata Pelajaran"
                      aria-label="Mata Pelajaran"
                      value={newSchSubject}
                      onChange={(e) => setNewSchSubject(e.target.value)}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-md"
                      required
                    />
                    <select
                      aria-label="Hari"
                      value={newSchDay}
                      onChange={(e) => setNewSchDay(e.target.value)}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      {['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'].map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder="Jam (07:30 - 09:00)"
                      aria-label="Jam Pelajaran"
                      value={newSchTime}
                      onChange={(e) => setNewSchTime(e.target.value)}
                      className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                      required
                    />
                    <input
                      type="text"
                      placeholder="Ruang"
                      aria-label="Ruang Kelas"
                      value={newSchRoom}
                      onChange={(e) => setNewSchRoom(e.target.value)}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-md"
                    />
                    <button
                      type="submit"
                      disabled={data.classes.length === 0 || data.teachers.length === 0 || savingSchedule}
                      className="col-span-2 py-2 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-xs font-semibold rounded-md disabled:opacity-50"
                    >
                      {savingSchedule ? 'Menyimpan...' : 'Simpan Jadwal Pelajaran'}
                    </button>
                  </form>

                  {data.classes.length > 0 && (
                    <div className="mt-5 pt-4 border-t border-slate-200 space-y-2">
                      <div className="text-xs font-semibold text-slate-700">
                        Daftar Kelas Tersimpan ({data.classes.length})
                      </div>
                      <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                        {data.classes.map((cls) => {
                          const homeroomName = data.teachers.find((t) => t.id === cls.homeroomTeacherId)?.name;
                          const isEditing = editingClassId === cls.id;
                          return (
                            <div
                              key={cls.id}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border border-slate-200 bg-slate-50 text-xs"
                            >
                              {isEditing ? (
                                <div className="flex flex-wrap items-center gap-1.5 flex-1">
                                  <input
                                    type="text"
                                    aria-label="Edit nama kelas"
                                    value={editClassName}
                                    onChange={(e) => setEditClassName(e.target.value)}
                                    className="px-2 py-1 border border-slate-300 rounded bg-white text-xs min-w-[110px]"
                                  />
                                  <select
                                    aria-label="Edit wali kelas"
                                    value={editClassHomeroom}
                                    onChange={(e) => setEditClassHomeroom(e.target.value)}
                                    className="px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                                  >
                                    <option value="">-- Tanpa Wali Kelas --</option>
                                    {data.teachers.map((t) => (
                                      <option key={t.id} value={t.id}>{t.name}</option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveClassEdit(cls.id)}
                                    className="px-2 py-1 bg-emerald-600 text-white rounded text-[11px] font-semibold inline-flex items-center gap-1"
                                  >
                                    <Check className="w-3 h-3" aria-hidden="true" />
                                    <span>Simpan</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingClassId(null)}
                                    className="px-2 py-1 border border-slate-300 bg-white rounded text-[11px]"
                                  >
                                    Batal
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <div>
                                    <span className="font-semibold text-slate-900">{cls.name}</span>
                                    {homeroomName && (
                                      <span className="ml-2 text-slate-500">· Wali: {homeroomName}</span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingClassId(cls.id);
                                        setEditClassName(cls.name);
                                        setEditClassHomeroom(cls.homeroomTeacherId || '');
                                      }}
                                      className="px-2 py-1 border border-slate-300 bg-white hover:bg-slate-100 rounded text-[11px] inline-flex items-center gap-1"
                                    >
                                      <Pencil className="w-3 h-3" aria-hidden="true" />
                                      <span>Edit</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteClass(cls.id)}
                                      className={`px-2 py-1 rounded text-[11px] border inline-flex items-center gap-1 ${
                                        confirmDeleteKey === `cls:${cls.id}`
                                          ? 'bg-red-600 text-white border-red-600'
                                          : 'border-red-200 bg-white text-red-700 hover:bg-red-50'
                                      }`}
                                    >
                                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                                      <span>{confirmDeleteKey === `cls:${cls.id}` ? 'Yakin?' : 'Hapus'}</span>
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {data.schedules.length > 0 && (
                    <div className="mt-4 pt-4 border-t border-slate-200 space-y-2">
                      <div className="text-xs font-semibold text-slate-700">
                        Jadwal Pelajaran Tersimpan ({data.schedules.length})
                      </div>
                      <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                        {data.schedules.map((sc) => {
                          const clsName = data.classes.find((c) => c.id === sc.classId)?.name ?? '-';
                          const tName = data.teachers.find((t) => t.id === sc.teacherId)?.name ?? '-';
                          return (
                            <div
                              key={sc.id}
                              className="flex items-center justify-between gap-2 px-3 py-1.5 rounded border border-slate-200 bg-slate-50 text-xs"
                            >
                              <div className="min-w-0 truncate">
                                <span className="font-semibold text-slate-900">{sc.subject}</span>
                                <span className="text-slate-500">
                                  {' '}· {clsName} · {tName} ({sc.dayOfWeek} {sc.timeSlot})
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleDeleteSchedule(sc.id)}
                                className={`shrink-0 px-2 py-0.5 rounded text-[11px] border inline-flex items-center gap-1 ${
                                  confirmDeleteKey === `sch:${sc.id}`
                                    ? 'bg-red-600 text-white border-red-600'
                                    : 'border-red-200 bg-white text-red-700 hover:bg-red-50'
                                }`}
                              >
                                <Trash2 className="w-3 h-3" aria-hidden="true" />
                                <span>{confirmDeleteKey === `sch:${sc.id}` ? 'Yakin?' : 'Hapus'}</span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </section>

                {/* Password Management (Admin, Users & Forgot Requests) */}
                <div className="space-y-6">
                  <section className="bg-white border border-slate-200 rounded-lg p-6">
                    <div className="flex items-center gap-2 mb-3">
                      <KeyRound className="w-4 h-4 text-[var(--brand-primary,#0F2A4A)]" aria-hidden="true" />
                      <h2 className="font-display font-semibold text-base text-slate-900">
                        Ubah Kata Sandi Administrator ({user.username})
                      </h2>
                    </div>
                    <form onSubmit={handleChangeAdminPassword} className="space-y-2.5">
                      <PasswordInput
                        placeholder="Kata sandi saat ini"
                        aria-label="Kata sandi Admin saat ini"
                        value={adminCurrentPass}
                        onChange={(e) => setAdminCurrentPass(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                        required
                      />
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <PasswordInput
                          minLength={6}
                          placeholder="Kata sandi baru (min 6)"
                          aria-label="Kata sandi Admin baru"
                          value={adminNewPass}
                          onChange={(e) => setAdminNewPass(e.target.value)}
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                          required
                        />
                        <PasswordInput
                          minLength={6}
                          placeholder="Ulangi sandi baru"
                          aria-label="Ulangi kata sandi Admin baru"
                          value={adminConfirmPass}
                          onChange={(e) => setAdminConfirmPass(e.target.value)}
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={savingAdminPass}
                        className="px-4 py-2 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-xs font-semibold rounded-md disabled:opacity-50"
                      >
                        {savingAdminPass ? 'Menyimpan...' : 'Perbarui Kata Sandi Admin'}
                      </button>
                    </form>
                  </section>

                  <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                    <div>
                      <h2 className="font-display font-semibold text-base text-slate-900">
                        Atur Ulang Kata Sandi Pengguna
                      </h2>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Saat mengatur ulang sandi akun, permintaan lupa sandi yang menunggu untuk akun tersebut otomatis diselesaikan.
                      </p>
                    </div>
                    <form onSubmit={handleResetUserPassword} className="flex flex-wrap gap-2">
                      <select
                        aria-label="Pilih Pengguna"
                        value={resetUserId}
                        onChange={(e) => setResetUserId(e.target.value)}
                        className="flex-1 min-w-[160px] px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {data.users.filter((u) => u.role !== 'admin').length === 0 ? (
                          <option value="">Belum ada akun guru/siswa/orang tua</option>
                        ) : (
                          data.users
                            .filter((u) => u.role !== 'admin')
                            .map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.name} ({u.nisnOrNip} · {u.role})
                              </option>
                            ))
                        )}
                      </select>
                      <div className="w-44">
                        <PasswordInput
                          id="m-reset-password-input"
                          minLength={6}
                          placeholder="Sandi baru (min 6)"
                          aria-label="Kata sandi baru pengguna"
                          value={resetPassValue}
                          onChange={(e) => setResetPassValue(e.target.value)}
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={savingReset || data.users.filter((u) => u.role !== 'admin').length === 0}
                        className="px-3.5 py-2 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-xs font-semibold rounded-md disabled:opacity-50"
                      >
                        {savingReset ? 'Memproses...' : 'Reset Sandi'}
                      </button>
                    </form>

                    {data.passwordResetRequests && data.passwordResetRequests.length > 0 && (
                      <div className="pt-4 border-t border-slate-200 space-y-2">
                        <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
                          <span>Permintaan Reset Kata Sandi ({data.passwordResetRequests.length})</span>
                          {pendingResetCount > 0 && (
                            <span className="text-amber-800 font-mono">{pendingResetCount} menunggu</span>
                          )}
                        </div>
                        <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                          {data.passwordResetRequests.map((reqItem) => {
                            const matchedUser = data.users.find(
                              (u) =>
                                u.role !== 'admin' &&
                                (u.username.toLowerCase() === reqItem.identifier.toLowerCase() ||
                                  u.nisnOrNip.toLowerCase() === reqItem.identifier.toLowerCase()),
                            );
                            return (
                              <div
                                key={reqItem.id}
                                className="p-2.5 rounded border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs"
                              >
                                <div className="space-y-0.5 min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono font-bold text-slate-900">{reqItem.identifier}</span>
                                    {reqItem.roleHint && (
                                      <span className="text-slate-600">({reqItem.roleHint})</span>
                                    )}
                                    <StatusTag status={reqItem.status} />
                                  </div>
                                  {reqItem.note && (
                                    <div className="text-[11px] text-slate-600">{reqItem.note}</div>
                                  )}
                                  <div className="text-[11px] text-slate-500 font-mono">
                                    {new Date(reqItem.requestedAt).toLocaleString('id-ID')}
                                  </div>
                                </div>
                                {matchedUser && reqItem.status === 'Menunggu' && (
                                  <button
                                    type="button"
                                    onClick={() => setResetUserId(matchedUser.id)}
                                    className="px-2.5 py-1 rounded bg-white border border-slate-300 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 shrink-0"
                                  >
                                    Pilih Akun Ini
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </section>
                </div>
              </div>

              {/* Teachers Directory Table */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Daftar Guru Terdaftar ({data.teachers.length})
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Data guru tersimpan otomatis dan permanen kecuali diubah atau dihapus oleh Admin.
                    </p>
                  </div>
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="Cari guru berdasarkan NIP, nama, atau peran"
                      value={teacherSearch}
                      onChange={(e) => setTeacherSearch(e.target.value)}
                      placeholder="Cari NIP / Nama guru..."
                      className="pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-md w-56 bg-white"
                    />
                  </div>
                </div>
                {inspectedTeacherId && (() => {
                  const target = data.teachers.find((t) => t.id === inspectedTeacherId);
                  if (!target) return null;
                  const teacherSchedules = data.schedules.filter((sc) => sc.teacherId === target.id);
                  const homeroomClasses = data.classes.filter((c) => c.homeroomTeacherId === target.id);
                  const createdTasks = data.tasks.filter((tk) => tk.createdByUserId === target.userId);
                  const createdAnnouncements = (data.announcements ?? []).filter(
                    (ann) => ann.authorUserId === target.userId,
                  );
                  return (
                    <div className="p-5 bg-slate-50 border-b border-slate-200 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-mono text-slate-500">
                            NIP {target.nip} · {target.subRole}
                          </div>
                          <div className="font-display font-bold text-sm text-slate-900">
                            Pemeriksaan Data Guru: {target.name}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setInspectedTeacherId(null)}
                          className="px-3 py-1 text-xs font-semibold border border-slate-300 bg-white rounded hover:bg-slate-100"
                        >
                          Tutup
                        </button>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Jadwal Mengajar</div>
                          <div className="font-mono font-bold text-base text-[var(--brand-primary,#0F2A4A)]">
                            {teacherSchedules.length}
                          </div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Kelas Wali</div>
                          <div className="font-mono font-bold text-base text-slate-900">
                            {homeroomClasses.length}
                          </div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Pre-test &amp; Tugas</div>
                          <div className="font-mono font-bold text-base text-emerald-700">
                            {createdTasks.length}
                          </div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Pengumuman</div>
                          <div className="font-mono font-bold text-base text-slate-900">
                            {createdAnnouncements.length}
                          </div>
                        </div>
                      </div>
                      {teacherSchedules.length > 0 && (
                        <div className="text-xs text-slate-700 bg-white border border-slate-200 rounded p-3 space-y-1">
                          <div className="font-semibold text-slate-900">Rincian Jadwal Mengajar:</div>
                          {teacherSchedules.map((sc) => {
                            const clsName = data.classes.find((c) => c.id === sc.classId)?.name ?? '-';
                            return (
                              <div key={sc.id}>
                                · {sc.subject} — {clsName} ({sc.dayOfWeek}, {sc.timeSlot}, {sc.room})
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}
                {data.teachers.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Belum ada akun guru terdaftar.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-6 py-3 font-semibold">NIP / ID</th>
                          <th className="px-6 py-3 font-semibold">Nama Guru</th>
                          <th className="px-6 py-3 font-semibold">Peran Akademik</th>
                          <th className="px-6 py-3 font-semibold text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {data.teachers
                          .filter((t) => {
                            const q = teacherSearch.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              t.nip.toLowerCase().includes(q) ||
                              t.name.toLowerCase().includes(q) ||
                              t.subRole.toLowerCase().includes(q)
                            );
                          })
                          .map((t) => {
                          const isEditing = editingTeacherId === t.id;
                          return (
                            <tr key={t.id} className="hover:bg-slate-50">
                              <td className="px-6 py-3 font-mono tabular-nums text-slate-600">
                                {isEditing ? (
                                  <input
                                    type="text"
                                    aria-label="Edit NIP Guru"
                                    value={editTeacherNip}
                                    onChange={(e) => setEditTeacherNip(e.target.value)}
                                    className="px-2 py-1 text-xs font-mono border border-slate-300 rounded w-28"
                                  />
                                ) : (
                                  t.nip
                                )}
                              </td>
                              <td className="px-6 py-3 font-medium text-slate-900">
                                {isEditing ? (
                                  <input
                                    type="text"
                                    aria-label="Edit Nama Guru"
                                    value={editTeacherName}
                                    onChange={(e) => setEditTeacherName(e.target.value)}
                                    className="px-2 py-1 text-xs border border-slate-300 rounded w-full max-w-xs"
                                  />
                                ) : (
                                  t.name
                                )}
                              </td>
                              <td className="px-6 py-3 text-slate-600">
                                {isEditing ? (
                                  <div className="flex flex-wrap gap-3 text-xs">
                                    <label className="inline-flex items-center gap-1.5">
                                      <input
                                        type="checkbox"
                                        checked={editTeacherHomeroom}
                                        onChange={(e) => setEditTeacherHomeroom(e.target.checked)}
                                      />
                                      <span>Wali Kelas</span>
                                    </label>
                                    <label className="inline-flex items-center gap-1.5">
                                      <input
                                        type="checkbox"
                                        checked={editTeacherPicket}
                                        onChange={(e) => setEditTeacherPicket(e.target.checked)}
                                      />
                                      <span>Piket &amp; BK</span>
                                    </label>
                                  </div>
                                ) : (
                                  t.subRole
                                )}
                              </td>
                              <td className="px-6 py-3 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  {isEditing ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleSaveTeacherEdit(t.id)}
                                        className="px-2.5 py-1 bg-emerald-600 text-white rounded text-xs font-semibold inline-flex items-center gap-1"
                                      >
                                        <Check className="w-3 h-3" aria-hidden="true" />
                                        <span>Simpan</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingTeacherId(null)}
                                        className="px-2 py-1 border border-slate-300 rounded text-xs inline-flex items-center gap-1"
                                      >
                                        <X className="w-3 h-3" aria-hidden="true" />
                                        <span>Batal</span>
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setInspectedTeacherId(inspectedTeacherId === t.id ? null : t.id)
                                        }
                                        className="px-2.5 py-1 border border-slate-300 rounded text-xs hover:bg-slate-100"
                                      >
                                        {inspectedTeacherId === t.id ? 'Tutup' : 'Periksa'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setResetUserId(t.userId);
                                          const el = document.getElementById('m-reset-password-input');
                                          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                          el?.focus();
                                        }}
                                        className="px-2.5 py-1 border border-slate-300 rounded text-xs hover:bg-slate-100 inline-flex items-center gap-1"
                                      >
                                        <KeyRound className="w-3 h-3" aria-hidden="true" />
                                        <span>Sandi</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingTeacherId(t.id);
                                          setEditTeacherNip(t.nip);
                                          setEditTeacherName(t.name);
                                          setEditTeacherHomeroom(
                                            t.isHomeroom ?? t.subRole.includes('Wali Kelas'),
                                          );
                                          setEditTeacherPicket(
                                            t.isPicketOrBk ?? t.subRole.includes('BK'),
                                          );
                                        }}
                                        className="px-2.5 py-1 border border-slate-300 rounded text-xs hover:bg-slate-100 inline-flex items-center gap-1"
                                      >
                                        <Pencil className="w-3 h-3" aria-hidden="true" />
                                        <span>Edit</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteTeacher(t.id)}
                                        className={`px-2.5 py-1 rounded text-xs border inline-flex items-center gap-1 ${
                                          confirmDeleteKey === `tch:${t.id}`
                                            ? 'bg-red-600 text-white border-red-600'
                                            : 'border-red-200 text-red-700 hover:bg-red-50'
                                        }`}
                                      >
                                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                                        <span>{confirmDeleteKey === `tch:${t.id}` ? 'Yakin?' : 'Hapus'}</span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Students Directory Table */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Daftar Siswa / Mahasiswa Terdaftar ({data.students.length})
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Periksa profil, riwayat kehadiran, dan data orang tua siswa kapan saja.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                      <input
                        type="search"
                        aria-label="Cari siswa berdasarkan NISN atau nama"
                        value={studentSearch}
                        onChange={(e) => setStudentSearch(e.target.value)}
                        placeholder="Cari NISN / Nama siswa..."
                        className="pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-md w-52 bg-white"
                      />
                    </div>
                    <select
                      aria-label="Filter kelas siswa"
                      value={studentClassFilter}
                      onChange={(e) => setStudentClassFilter(e.target.value)}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="ALL">Semua Kelas</option>
                      {data.classes.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {inspectedStudentNis && (() => {
                  const target = data.students.find((s) => s.nis === inspectedStudentNis);
                  if (!target) return null;
                  const attList = data.attendances.filter((a) => a.nis === target.nis);
                  const hadir = attList.filter((a) => a.status === 'Hadir').length;
                  const izin = attList.filter((a) => a.status === 'Izin').length;
                  const sakit = attList.filter((a) => a.status === 'Sakit').length;
                  const alpa = attList.filter((a) => a.status === 'Alpa').length;
                  const late = attList.filter((a) => (a.lateMinutes ?? 0) > 0).length;
                  return (
                    <div className="p-5 bg-slate-50 border-b border-slate-200 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-mono text-slate-500">
                            NISN {target.nis} · {target.className} · Wali: {target.parentName}
                          </div>
                          <div className="font-display font-bold text-sm text-slate-900">
                            Pemeriksaan Data: {target.name}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setInspectedStudentNis(null)}
                          className="px-3 py-1 text-xs font-semibold border border-slate-300 bg-white rounded hover:bg-slate-100"
                        >
                          Tutup
                        </button>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Hadir</div>
                          <div className="font-mono font-bold text-base text-emerald-700">{hadir}</div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Terlambat</div>
                          <div className="font-mono font-bold text-base text-amber-700">{late}</div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Izin</div>
                          <div className="font-mono font-bold text-base text-amber-700">{izin}</div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Sakit</div>
                          <div className="font-mono font-bold text-base text-amber-700">{sakit}</div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-2.5">
                          <div className="text-slate-500">Alpa</div>
                          <div className="font-mono font-bold text-base text-red-700">{alpa}</div>
                        </div>
                      </div>
                    </div>
                  );
                })()}
                {data.students.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Belum ada siswa terdaftar.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-6 py-3 font-semibold">NISN</th>
                          <th className="px-6 py-3 font-semibold">Nama Siswa</th>
                          <th className="px-6 py-3 font-semibold">Kelas</th>
                          <th className="px-6 py-3 font-semibold">Orang Tua / Wali</th>
                          <th className="px-6 py-3 font-semibold text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {data.students
                          .filter((st) => {
                            if (studentClassFilter !== 'ALL' && st.classId !== studentClassFilter) return false;
                            const q = studentSearch.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              st.nis.toLowerCase().includes(q) ||
                              st.name.toLowerCase().includes(q) ||
                              st.className.toLowerCase().includes(q) ||
                              st.parentName.toLowerCase().includes(q)
                            );
                          })
                          .map((st) => {
                          const isEditing = editingStudentNis === st.nis;
                          return (
                            <tr key={st.nis} className="hover:bg-slate-50">
                              <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{st.nis}</td>
                              <td className="px-6 py-3 font-medium text-slate-900">
                                {isEditing ? (
                                  <input
                                    type="text"
                                    aria-label="Edit Nama Siswa"
                                    value={editStudentName}
                                    onChange={(e) => setEditStudentName(e.target.value)}
                                    className="px-2 py-1 text-xs border border-slate-300 rounded w-full max-w-xs"
                                  />
                                ) : (
                                  st.name
                                )}
                              </td>
                              <td className="px-6 py-3 text-slate-600">
                                {isEditing ? (
                                  <select
                                    aria-label="Edit Kelas Siswa"
                                    value={editStudentClassId}
                                    onChange={(e) => setEditStudentClassId(e.target.value)}
                                    className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                                  >
                                    {data.classes.map((c) => (
                                      <option key={c.id} value={c.id}>{c.name}</option>
                                    ))}
                                  </select>
                                ) : (
                                  st.className
                                )}
                              </td>
                              <td className="px-6 py-3 text-slate-600">
                                {isEditing && st.parentName !== '-' ? (
                                  <input
                                    type="text"
                                    aria-label="Edit Nama Orang Tua"
                                    value={editStudentParentName}
                                    onChange={(e) => setEditStudentParentName(e.target.value)}
                                    className="px-2 py-1 text-xs border border-slate-300 rounded w-full max-w-[160px]"
                                  />
                                ) : (
                                  st.parentName
                                )}
                              </td>
                              <td className="px-6 py-3 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  {isEditing ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleSaveStudentEdit(st.nis)}
                                        className="px-2.5 py-1 bg-emerald-600 text-white rounded text-xs font-semibold inline-flex items-center gap-1"
                                      >
                                        <Check className="w-3 h-3" aria-hidden="true" />
                                        <span>Simpan</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingStudentNis(null)}
                                        className="px-2 py-1 border border-slate-300 rounded text-xs inline-flex items-center gap-1"
                                      >
                                        <X className="w-3 h-3" aria-hidden="true" />
                                        <span>Batal</span>
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setInspectedStudentNis(inspectedStudentNis === st.nis ? null : st.nis)
                                        }
                                        className="px-2.5 py-1 border border-slate-300 rounded text-xs hover:bg-slate-100"
                                      >
                                        {inspectedStudentNis === st.nis ? 'Tutup' : 'Periksa'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setResetUserId(st.userId);
                                          const el = document.getElementById('m-reset-password-input');
                                          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                          el?.focus();
                                        }}
                                        className="px-2.5 py-1 border border-slate-300 rounded text-xs hover:bg-slate-100 inline-flex items-center gap-1"
                                      >
                                        <KeyRound className="w-3 h-3" aria-hidden="true" />
                                        <span>Sandi</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingStudentNis(st.nis);
                                          setEditStudentName(st.name);
                                          setEditStudentClassId(st.classId);
                                          setEditStudentParentName(st.parentName === '-' ? '' : st.parentName);
                                        }}
                                        className="px-2.5 py-1 border border-slate-300 rounded text-xs hover:bg-slate-100 inline-flex items-center gap-1"
                                      >
                                        <Pencil className="w-3 h-3" aria-hidden="true" />
                                        <span>Edit</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteStudent(st.nis)}
                                        className={`px-2.5 py-1 rounded text-xs border inline-flex items-center gap-1 ${
                                          confirmDeleteKey === `stu:${st.nis}`
                                            ? 'bg-red-600 text-white border-red-600'
                                            : 'border-red-200 text-red-700 hover:bg-red-50'
                                        }`}
                                      >
                                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                                        <span>{confirmDeleteKey === `stu:${st.nis}` ? 'Yakin?' : 'Hapus'}</span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              {(data.persistenceMode === 'tmp-ephemeral' || data.persistenceMode === 'local-file') && (
                <section className="bg-white border border-slate-200 rounded-lg p-5">
                  <div className="p-3.5 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1">
                    <div className="font-semibold">
                      {data.persistenceMode === 'tmp-ephemeral'
                        ? 'Penyimpanan Cloud Bersama Belum Terpasang di Server'
                        : 'Mode Database Server per Alamat Web (Dev vs Shared URL Terpisah)'}
                    </div>
                    <p>
                      Seluruh data guru, kelas, siswa, jadwal, dan nilai tersimpan langsung di database server web ini (tanpa cadangan di perangkat). Jika guru &amp; siswa membuka alamat web yang berbeda (<span className="font-mono">ais-dev</span> vs <span className="font-mono">ais-pre</span>), pastikan keduanya membuka alamat web yang sama atau sambungkan database bersama (<span className="font-mono font-semibold">POSTGRES_URL</span> / <span className="font-mono font-semibold">KV_REST_API_URL</span> / Firebase Firestore di menu <strong>Database Langsung</strong>).
                    </p>
                  </div>
                </section>
              )}
            </div>
          )}

          {activeTab === 'laporan' && !activeRecap && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
              Belum ada kelas dan data siswa untuk ditampilkan pada laporan bulanan.
            </div>
          )}

          {activeTab === 'laporan' && activeRecap && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Laporan Kehadiran Bulanan Sekolah — Kelas {activeRecap.className}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {data.settings.schoolName} · {data.settings.academicTerm}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 no-print">
                  <select
                    aria-label="Pilih kelas laporan"
                    value={activeRecap.classId}
                    onChange={(e) => setRecapClassId(e.target.value)}
                    className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {data.recaps.map((r) => (
                      <option key={r.classId} value={r.classId}>{r.className}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-slate-300 rounded-md bg-white hover:bg-slate-50"
                  >
                    <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Cetak Laporan PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadCsv(
                        `laporan-admin-${activeRecap.className}.csv`,
                        ['NISN', 'Nama Siswa', 'Hadir', 'Izin', 'Sakit', 'Alpa', 'Persentase (%)', 'Status BK'],
                        activeRecap.rows.map((r) => [
                          r.nis,
                          r.studentName,
                          r.hadir,
                          r.izin,
                          r.sakit,
                          r.alpa,
                          r.attendanceRate,
                          r.needsBk ? 'Perlu Pembinaan' : 'Normal',
                        ]),
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white rounded-md"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Unduh CSV</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-6 py-3 font-semibold">NISN</th>
                      <th className="px-6 py-3 font-semibold">Nama Siswa</th>
                      <th className="px-6 py-3 font-semibold text-right">Hadir</th>
                      <th className="px-6 py-3 font-semibold text-right">Izin</th>
                      <th className="px-6 py-3 font-semibold text-right">Sakit</th>
                      <th className="px-6 py-3 font-semibold text-right">Alpa</th>
                      <th className="px-6 py-3 font-semibold text-right">% Hadir</th>
                      <th className="px-6 py-3 font-semibold">Status Pembinaan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {activeRecap.rows.map((row) => (
                      <tr key={row.nis} className="hover:bg-slate-50">
                        <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{row.nis}</td>
                        <td className="px-6 py-3 font-medium text-slate-900">{row.studentName}</td>
                        <td className="px-6 py-3 font-mono tabular-nums text-right text-emerald-700">{row.hadir}</td>
                        <td className="px-6 py-3 font-mono tabular-nums text-right text-amber-700">{row.izin}</td>
                        <td className="px-6 py-3 font-mono tabular-nums text-right text-amber-700">{row.sakit}</td>
                        <td className="px-6 py-3 font-mono tabular-nums text-right text-red-700">{row.alpa}</td>
                        <td className="px-6 py-3 font-mono tabular-nums text-right font-semibold">{row.attendanceRate}%</td>
                        <td className="px-6 py-3">
                          {row.needsBk ? <StatusTag status="Perlu Pembinaan" /> : <StatusTag status="Hadir" />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </PortalShell>
  );
}
