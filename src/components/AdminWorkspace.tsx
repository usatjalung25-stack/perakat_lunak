import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  Clock,
  Database,
  Download,
  FileText,
  ImagePlus,
  KeyRound,
  LayoutDashboard,
  MapPin,
  Palette,
  Printer,
  RotateCcw,
  UserPlus,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedUpload,
  downloadCsv,
  readFileAsBase64,
} from '../api/client.ts';
import { formatLocalYmd, type ClassRecapRow } from '../shared/domain.ts';
import type {
  AnnouncementItem,
  AttendanceRecord,
  AttendanceStatus,
  Classroom,
  LearningTask,
  PublicUser,
  ScheduleItem,
  SchoolGeofenceSettings,
  TaskSubmission,
} from '../shared/types.ts';
import { AcademicCrest, PortalShell, StatusTag, type NavItem } from './AcademicLogo.tsx';
import { useBranding } from './BrandContext.tsx';
import { PretestBuilderPanel } from './PretestBuilderPanel.tsx';
import { SchoolLocationMap } from './SchoolLocationMap.tsx';

interface AdminStudent {
  nis: string;
  userId: string;
  classId: string;
  name: string;
  className: string;
  parentName: string;
}

interface AdminTeacher {
  id: string;
  userId: string;
  nip: string;
  name: string;
  subRole: string;
}

interface AdminAttendanceRow extends AttendanceRecord {
  studentName: string;
  className: string;
  subject: string;
}

interface AdminTask extends LearningTask {
  submissions: TaskSubmission[];
}

interface AdminDashboardData {
  settings: SchoolGeofenceSettings;
  users: PublicUser[];
  classes: Classroom[];
  students: AdminStudent[];
  teachers: AdminTeacher[];
  schedules: ScheduleItem[];
  attendances: AdminAttendanceRow[];
  recaps: Array<{ classId: string; className: string; rows: ClassRecapRow[] }>;
  announcements?: AnnouncementItem[];
  tasks: AdminTask[];
}

interface AdminWorkspaceProps {
  user: PublicUser;
  onLogout: () => void;
}

export function AdminWorkspace({ user, onLogout }: AdminWorkspaceProps) {
  const { branding, refreshBranding } = useBranding();
  const [activeTab, setActiveTab] = useState('ringkasan');
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Geofencing settings state
  const [schoolName, setSchoolName] = useState('');
  const [academicTerm, setAcademicTerm] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [radiusMeters, setRadiusMeters] = useState('150');
  const [strictGeofence, setStrictGeofence] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // Appearance & logo customization state
  const [portalTitle, setPortalTitle] = useState('');
  const [heroHeadline, setHeroHeadline] = useState('');
  const [primaryColor, setPrimaryColor] = useState('#1D4ED8');
  const [sidebarColor, setSidebarColor] = useState('#0F2A4A');
  const [logoFile, setLogoFile] = useState<{ name: string; base64: string } | null>(null);
  const [savingAppearance, setSavingAppearance] = useState(false);

  // Admin attendance entry within radius
  const [attNis, setAttNis] = useState('');
  const [attScheduleId, setAttScheduleId] = useState('');
  const [attDate, setAttDate] = useState(formatLocalYmd());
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

  // Recap filter
  const [recapClassId, setRecapClassId] = useState('');

  const loadData = useCallback(async () => {
    try {
      const res = await apiRequest<AdminDashboardData>('/api/admin/dashboard');
      setData(res);
      setSchoolName(res.settings.schoolName);
      setAcademicTerm(res.settings.academicTerm);
      setLatitude(String(res.settings.latitude));
      setLongitude(String(res.settings.longitude));
      setRadiusMeters(String(res.settings.radiusMeters));
      setStrictGeofence(res.settings.strictGeofence);
      setPortalTitle(res.settings.portalTitle || 'SIAKAD E-Learning');
      setHeroHeadline(res.settings.heroHeadline || '');
      setPrimaryColor(res.settings.primaryColor || '#1D4ED8');
      setSidebarColor(res.settings.sidebarColor || '#0F2A4A');

      if (!attNis && res.students.length > 0) setAttNis(res.students[0]!.nis);
      if (!attScheduleId && res.schedules.length > 0) setAttScheduleId(res.schedules[0]!.id);
      if (!newStuClassId && res.classes.length > 0) setNewStuClassId(res.classes[0]!.id);
      if (!newClassHomeroom && res.teachers.length > 0) setNewClassHomeroom(res.teachers[0]!.id);
      if (!newSchClassId && res.classes.length > 0) setNewSchClassId(res.classes[0]!.id);
      if (!newSchTeacherId && res.teachers.length > 0) setNewSchTeacherId(res.teachers[0]!.id);
      if (!recapClassId && res.recaps.length > 0) setRecapClassId(res.recaps[0]!.classId);
      if (!resetUserId && res.users.length > 0) {
        const nonAdmin = res.users.find((u) => u.role !== 'admin');
        if (nonAdmin) setResetUserId(nonAdmin.id);
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memuat dasbor Admin.',
      });
    } finally {
      setLoading(false);
    }
  }, [attNis, attScheduleId, newStuClassId, newClassHomeroom, newSchClassId, newSchTeacherId, recapClassId, resetUserId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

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
      setFeedback({
        type: 'ok',
        text: `Pengaturan radius presensi sekolah (${radiusMeters} m) berhasil diperbarui.`,
      });
      await loadData();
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
          schoolName,
          academicTerm,
          primaryColor,
          sidebarColor,
          logoName: logoFile?.name,
          logoBase64: logoFile?.base64,
        }),
      });
      setLogoFile(null);
      await refreshBranding();
      await loadData();
      setFeedback({
        type: 'ok',
        text: 'Tampilan, tema warna, dan logo sekolah berhasil diperbarui di seluruh portal.',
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
      await loadData();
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

  async function handleAddTeacher(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/admin/teachers', {
        method: 'POST',
        body: JSON.stringify({
          nip: newTeacherNip,
          name: newTeacherName,
          password: newTeacherPass,
          isHomeroom: newTeacherHomeroom,
          isPicketOrBk: newTeacherPicket,
        }),
      });
      setNewTeacherNip('');
      setNewTeacherName('');
      setNewTeacherPass('');
      setFeedback({ type: 'ok', text: 'Akun Guru baru berhasil dibuat dan siap digunakan untuk masuk.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menambah guru.',
      });
    }
  }

  async function handleAddStudent(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/admin/students', {
        method: 'POST',
        body: JSON.stringify({
          nis: newNis,
          name: newStuName,
          classId: newStuClassId,
          password: newStuPass,
          parentName: newParentName,
          parentUsername: newParentUsername,
          parentPassword: newParentPass,
        }),
      });
      setNewNis('');
      setNewStuName('');
      setNewStuPass('');
      setNewParentName('');
      setNewParentUsername('');
      setNewParentPass('');
      setFeedback({ type: 'ok', text: 'Data siswa baru berhasil ditambahkan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menambah siswa.',
      });
    }
  }

  async function handleAddClass(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/admin/classes', {
        method: 'POST',
        body: JSON.stringify({ name: newClassName, homeroomTeacherId: newClassHomeroom }),
      });
      setNewClassName('');
      setFeedback({ type: 'ok', text: 'Kelas baru berhasil dibuat.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal membuat kelas.',
      });
    }
  }

  async function handleAddSchedule(e: React.FormEvent) {
    e.preventDefault();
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
    }
  }

  async function handleResetUserPassword(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    if (!resetUserId) {
      setFeedback({ type: 'err', text: 'Pilih pengguna terlebih dahulu.' });
      return;
    }
    try {
      await apiRequest(`/api/admin/users/${resetUserId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: resetPassValue }),
      });
      setResetPassValue('');
      setFeedback({ type: 'ok', text: 'Kata sandi akun pengguna berhasil diatur ulang.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengatur ulang kata sandi.',
      });
    }
  }

  async function handleChangeAdminPassword(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    if (adminNewPass.trim().length < 6) {
      setFeedback({ type: 'err', text: 'Kata sandi Admin baru minimal 6 karakter.' });
      return;
    }
    if (adminNewPass !== adminConfirmPass) {
      setFeedback({ type: 'err', text: 'Konfirmasi kata sandi Admin baru tidak cocok.' });
      return;
    }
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
    }
  }

  const navItems: NavItem[] = [
    { id: 'ringkasan', label: 'Dasbor Admin', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'radius', label: 'Lokasi Maps & Radius', icon: <MapPin className="w-4 h-4" /> },
    { id: 'tampilan', label: 'Tampilan & Logo', icon: <Palette className="w-4 h-4" /> },
    { id: 'tugas', label: 'Pre-test & Kirim Tugas', icon: <BookOpenCheck className="w-4 h-4" /> },
    { id: 'master', label: 'Data Induk & Akun', icon: <Database className="w-4 h-4" /> },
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
          role="status"
          className={`mb-5 p-3.5 rounded-md border text-sm no-print ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {loading || !data ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
          Memuat konsol Administrator...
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
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-[var(--brand-primary,#1D4ED8)]">
                    {data.settings.radiusMeters} m
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Pre-test &amp; Tugas</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-emerald-700">
                    {data.tasks.length}
                  </div>
                </div>
              </div>

              <section className="bg-white border border-slate-200 rounded-lg p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    {data.settings.schoolName}
                  </h2>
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
                <button
                  type="button"
                  onClick={() => setActiveTab('radius')}
                  className="px-4 py-2 text-xs font-semibold bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white rounded-md"
                >
                  Atur Lokasi Maps &amp; Radius
                </button>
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
                      className="w-full py-2.5 px-4 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-sm font-semibold rounded-md"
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
                      className="w-full py-2 px-3 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-xs font-semibold rounded-md"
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
                              <div className="inline-flex gap-1">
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

          {activeTab === 'tampilan' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-5">
                <div className="border-b border-slate-200 pb-4">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Edit Tampilan Portal, Tema Warna &amp; Logo Sekolah
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Perubahan judul portal, warna utama, warna sidebar, dan logo kustom langsung diterapkan di halaman masuk dan seluruh workspace peran.
                  </p>
                </div>

                <form onSubmit={handleSaveAppearance} className="space-y-4">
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

                  <div>
                    <label htmlFor="app-headline" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Judul Slogan / Subjudul Halaman Masuk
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

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="app-primary" className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Warna Aksen Utama (Tombol &amp; Highlight)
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
                        {['#1D4ED8', '#0F766E', '#7C3AED', '#B91C1C', '#0369A1'].map((hex) => (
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
                        Warna Sidebar &amp; Latar Gelap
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

                  <button
                    type="submit"
                    disabled={savingAppearance}
                    className="px-5 py-2.5 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
                  >
                    {savingAppearance ? 'Menyimpan...' : 'Simpan Tampilan & Logo'}
                  </button>
                </form>
              </section>

              <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <h3 className="font-display font-semibold text-sm text-slate-900">
                  Pratinjau Tampilan Header &amp; Logo Portal
                </h3>
                <div className="rounded-lg overflow-hidden border border-slate-200">
                  <div className="p-5 bg-[var(--brand-sidebar,#0F2A4A)] text-white space-y-3">
                    <div className="flex items-center gap-3">
                      <AcademicCrest
                        className="w-10 h-10"
                        logoUrl={logoFile ? `data:image/png;base64,${logoFile.base64}` : branding.logoUrl}
                      />
                      <div className="min-w-0">
                        <div className="font-display font-bold text-sm text-white truncate">
                          {portalTitle || branding.portalTitle}
                        </div>
                        <div className="text-xs text-slate-300 truncate">
                          {schoolName || branding.schoolName}
                        </div>
                      </div>
                    </div>
                    <p className="text-xs text-slate-300">
                      {heroHeadline || branding.heroHeadline}
                    </p>
                  </div>
                  <div className="p-5 bg-slate-50 flex items-center justify-between gap-3">
                    <span className="text-xs text-slate-600">Contoh Tombol Aksi Tema:</span>
                    <span className="px-3.5 py-1.5 rounded text-xs font-semibold bg-[var(--brand-primary,#1D4ED8)] text-white">
                      {portalTitle || 'SIAKAD'}
                    </span>
                  </div>
                </div>
              </section>
            </div>
          )}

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
                        <button
                          type="button"
                          onClick={() => setExpandedTaskId(isOpen ? null : t.id)}
                          className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded hover:bg-slate-50"
                        >
                          {isOpen ? 'Tutup Pengumpulan' : `Lihat Pengumpulan (${t.submissions.length})`}
                        </button>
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
                                      className="text-[var(--brand-primary,#1D4ED8)] font-semibold hover:underline"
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
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Add Teacher */}
                <section className="bg-white border border-slate-200 rounded-lg p-6">
                  <div className="flex items-center gap-2 mb-4">
                    <UserPlus className="w-4 h-4 text-[var(--brand-primary,#1D4ED8)]" aria-hidden="true" />
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Tambah Akun Guru / Wali Kelas / BK
                    </h2>
                  </div>
                  <form onSubmit={handleAddTeacher} className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="m-nip" className="block text-xs font-semibold text-slate-700 mb-1">
                          NIP / ID Guru (Unik)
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
                        <input
                          id="m-tpass"
                          type="password"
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
                      className="w-full py-2 px-4 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-sm font-semibold rounded-md"
                    >
                      Simpan Akun Guru
                    </button>
                  </form>
                </section>

                {/* Add Student */}
                <section className="bg-white border border-slate-200 rounded-lg p-6">
                  <h2 className="font-display font-semibold text-base text-slate-900 mb-4">
                    Tambah Siswa &amp; Relasi Orang Tua
                  </h2>
                  <form onSubmit={handleAddStudent} className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="m-nis" className="block text-xs font-semibold text-slate-700 mb-1">
                          NIS / NISN (Unik)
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
                        <input
                          id="m-pass"
                          type="password"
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
                        <input
                          id="m-ppass"
                          type="password"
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
                      disabled={data.classes.length === 0}
                      className="w-full py-2 px-4 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-50"
                    >
                      Simpan Siswa Baru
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
                      className="px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-md"
                    >
                      Buat Kelas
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
                      disabled={data.classes.length === 0 || data.teachers.length === 0}
                      className="col-span-2 py-2 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-xs font-semibold rounded-md disabled:opacity-50"
                    >
                      Simpan Jadwal Pelajaran
                    </button>
                  </form>
                </section>

                {/* Password Management (Admin & Users) */}
                <div className="space-y-6">
                  <section className="bg-white border border-slate-200 rounded-lg p-6">
                    <div className="flex items-center gap-2 mb-3">
                      <KeyRound className="w-4 h-4 text-[var(--brand-primary,#1D4ED8)]" aria-hidden="true" />
                      <h2 className="font-display font-semibold text-base text-slate-900">
                        Ubah Kata Sandi Administrator ({user.username})
                      </h2>
                    </div>
                    <form onSubmit={handleChangeAdminPassword} className="space-y-2.5">
                      <input
                        type="password"
                        placeholder="Kata sandi saat ini"
                        aria-label="Kata sandi Admin saat ini"
                        value={adminCurrentPass}
                        onChange={(e) => setAdminCurrentPass(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                        required
                      />
                      <div className="grid grid-cols-2 gap-2.5">
                        <input
                          type="password"
                          minLength={6}
                          placeholder="Kata sandi baru (min 6)"
                          aria-label="Kata sandi Admin baru"
                          value={adminNewPass}
                          onChange={(e) => setAdminNewPass(e.target.value)}
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                          required
                        />
                        <input
                          type="password"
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
                        className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-md"
                      >
                        Perbarui Kata Sandi Admin
                      </button>
                    </form>
                  </section>

                  <section className="bg-white border border-slate-200 rounded-lg p-6">
                    <h2 className="font-display font-semibold text-base text-slate-900 mb-3">
                      Atur Ulang Kata Sandi Pengguna
                    </h2>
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
                      <input
                        type="password"
                        minLength={6}
                        placeholder="Sandi baru (min 6)"
                        aria-label="Kata sandi baru pengguna"
                        value={resetPassValue}
                        onChange={(e) => setResetPassValue(e.target.value)}
                        className="w-40 px-3 py-2 text-xs border border-slate-300 rounded-md"
                        required
                      />
                      <button
                        type="submit"
                        disabled={data.users.filter((u) => u.role !== 'admin').length === 0}
                        className="px-3.5 py-2 bg-slate-900 text-white text-xs font-semibold rounded-md disabled:opacity-50"
                      >
                        Reset Sandi
                      </button>
                    </form>
                  </section>
                </div>
              </div>

              {/* Teachers Directory Table */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Daftar Guru Terdaftar ({data.teachers.length})
                  </h2>
                </div>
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
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {data.teachers.map((t) => (
                          <tr key={t.id} className="hover:bg-slate-50">
                            <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{t.nip}</td>
                            <td className="px-6 py-3 font-medium text-slate-900">{t.name}</td>
                            <td className="px-6 py-3 text-slate-600">{t.subRole}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Students Directory Table */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Daftar Siswa Terdaftar ({data.students.length})
                  </h2>
                </div>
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
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {data.students.map((st) => (
                          <tr key={st.nis} className="hover:bg-slate-50">
                            <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{st.nis}</td>
                            <td className="px-6 py-3 font-medium text-slate-900">{st.name}</td>
                            <td className="px-6 py-3 text-slate-600">{st.className}</td>
                            <td className="px-6 py-3 text-slate-600">{st.parentName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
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
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white rounded-md"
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
