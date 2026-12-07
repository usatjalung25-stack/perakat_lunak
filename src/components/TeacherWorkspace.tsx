import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BookOpenCheck,
  CalendarCheck,
  Check,
  ClipboardCheck,
  Clock,
  Download,
  FileText,
  Megaphone,
  Printer,
  ShieldAlert,
  Trash2,
  UserCheck,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedUpload,
  downloadCsv,
} from '../api/client.ts';
import {
  canTeacherEditAttendance,
  formatLocalYmd,
  type ClassRecapRow,
} from '../shared/domain.ts';
import type {
  AnnouncementCategory,
  AnnouncementItem,
  AttendanceRecord,
  AttendanceStatus,
  Classroom,
  CounselingRecord,
  LearningTask,
  LeaveRequest,
  NotificationItem,
  PublicUser,
  ScheduleItem,
  SchoolGeofenceSettings,
  TaskSubmission,
} from '../shared/types.ts';
import { PortalShell, StatusTag, type NavItem } from './AcademicLogo.tsx';
import { PretestBuilderPanel } from './PretestBuilderPanel.tsx';
import { TeacherQrPanel } from './TeacherQrPanel.tsx';

interface TeacherSchedule extends ScheduleItem {
  className: string;
}

interface TeacherStudent {
  nis: string;
  name: string;
  classId: string;
  className: string;
}

interface TeacherLeave extends LeaveRequest {
  studentName: string;
  classId: string;
  className: string;
}

interface TeacherCounseling extends CounselingRecord {
  studentName: string;
  className: string;
}

interface TeacherTask extends LearningTask {
  submissions: TaskSubmission[];
}

interface TeacherDashboardData {
  settings: SchoolGeofenceSettings;
  schedules: TeacherSchedule[];
  homeroomClasses: Classroom[];
  classes: Array<Classroom & { studentCount: number }>;
  students: TeacherStudent[];
  attendances: AttendanceRecord[];
  leaves: TeacherLeave[];
  recaps: Array<{ classId: string; className: string; rows: ClassRecapRow[] }>;
  counselings: TeacherCounseling[];
  notifications: NotificationItem[];
  announcements: AnnouncementItem[];
  tasks: TeacherTask[];
}

interface TeacherWorkspaceProps {
  user: PublicUser;
  onLogout: () => void;
}

export function TeacherWorkspace({ user, onLogout }: TeacherWorkspaceProps) {
  const [activeTab, setActiveTab] = useState('beranda');
  const [data, setData] = useState<TeacherDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Attendance taking state
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [attendanceDate, setAttendanceDate] = useState(formatLocalYmd());
  const [statusMap, setStatusMap] = useState<Record<string, AttendanceStatus>>({});
  const [savingAttendance, setSavingAttendance] = useState(false);

  // Leave decision state
  const [rejectingLeaveId, setRejectingLeaveId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [returnTimes, setReturnTimes] = useState<Record<string, string>>({});

  // BK counseling state
  const [bkNis, setBkNis] = useState('');
  const [bkNote, setBkNote] = useState('');
  const [bkFollowUp, setBkFollowUp] = useState('');
  const [savingBk, setSavingBk] = useState(false);

  // Grading state
  const [gradeInputs, setGradeInputs] = useState<Record<string, { score: string; feedback: string }>>({});

  // Announcements state
  const [annTitle, setAnnTitle] = useState('');
  const [annCategory, setAnnCategory] = useState<AnnouncementCategory>('Umum');
  const [annClassId, setAnnClassId] = useState('ALL');
  const [annContent, setAnnContent] = useState('');
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);

  // Recap filter
  const [recapClassId, setRecapClassId] = useState('');

  const loadData = useCallback(async () => {
    try {
      const res = await apiRequest<TeacherDashboardData>('/api/teacher/dashboard');
      setData(res);
      if (!selectedScheduleId && res.schedules.length > 0) {
        setSelectedScheduleId(res.schedules[0]!.id);
      }
      if (!recapClassId && res.recaps.length > 0) {
        setRecapClassId(res.recaps[0]!.classId);
      }
      if (!bkNis && res.students.length > 0) {
        setBkNis(res.students[0]!.nis);
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memuat portal guru.',
      });
    } finally {
      setLoading(false);
    }
  }, [selectedScheduleId, recapClassId, bkNis]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeSchedule = useMemo(
    () => data?.schedules.find((s) => s.id === selectedScheduleId) ?? null,
    [data, selectedScheduleId],
  );

  const classStudents = useMemo(() => {
    if (!data || !activeSchedule) return [];
    return data.students.filter((st) => st.classId === activeSchedule.classId);
  }, [data, activeSchedule]);

  // Sync statusMap when schedule or date changes
  useEffect(() => {
    if (!data || !activeSchedule) return;
    const nextMap: Record<string, AttendanceStatus> = {};
    for (const stu of classStudents) {
      const existing = data.attendances.find(
        (a) => a.nis === stu.nis && a.scheduleId === activeSchedule.id && a.date === attendanceDate,
      );
      if (existing) {
        nextMap[stu.nis] = existing.status;
      } else {
        // Pre-fill approved leave (Sakit / Keperluan)
        const approvedLeave = data.leaves.find(
          (l) =>
            l.nis === stu.nis &&
            l.status === 'Disetujui' &&
            l.date === attendanceDate &&
            (l.category === 'Sakit' || l.category === 'Keperluan'),
        );
        if (approvedLeave) {
          nextMap[stu.nis] = approvedLeave.category === 'Sakit' ? 'Sakit' : 'Izin';
        } else {
          nextMap[stu.nis] = 'Hadir';
        }
      }
    }
    setStatusMap(nextMap);
  }, [data, activeSchedule, attendanceDate, classStudents]);

  function handleMarkAllPresent() {
    if (!data) return;
    const next: Record<string, AttendanceStatus> = {};
    for (const stu of classStudents) {
      const approvedLeave = data.leaves.find(
        (l) =>
          l.nis === stu.nis &&
          l.status === 'Disetujui' &&
          l.date === attendanceDate &&
          (l.category === 'Sakit' || l.category === 'Keperluan'),
      );
      next[stu.nis] = approvedLeave ? (approvedLeave.category === 'Sakit' ? 'Sakit' : 'Izin') : 'Hadir';
    }
    setStatusMap(next);
  }

  async function handleSaveAttendance() {
    if (!activeSchedule) return;
    setSavingAttendance(true);
    setFeedback(null);
    try {
      const entries = classStudents.map((stu) => ({
        nis: stu.nis,
        status: statusMap[stu.nis] ?? 'Hadir',
      }));
      await apiRequest('/api/teacher/attendance/batch', {
        method: 'POST',
        body: JSON.stringify({
          scheduleId: activeSchedule.id,
          date: attendanceDate,
          entries,
        }),
      });
      setFeedback({
        type: 'ok',
        text: `Presensi kelas ${activeSchedule.className} (${activeSchedule.subject}) berhasil disimpan. Notifikasi Alpa otomatis dikirim ke orang tua bila ada.`,
      });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan presensi kelas.',
      });
    } finally {
      setSavingAttendance(false);
    }
  }

  async function handleLeaveDecision(id: string, status: 'Disetujui' | 'Ditolak', reasonText?: string) {
    setFeedback(null);
    try {
      await apiRequest(`/api/teacher/leaves/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ status, decisionReason: reasonText }),
      });
      setRejectingLeaveId(null);
      setRejectReason('');
      setFeedback({ type: 'ok', text: `Pengajuan izin berhasil ${status.toLowerCase()}.` });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memproses keputusan izin.',
      });
    }
  }

  async function handleLogReturnTime(id: string) {
    const time = returnTimes[id] || new Date().toTimeString().slice(0, 5);
    setFeedback(null);
    try {
      await apiRequest(`/api/teacher/leaves/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ returnTime: time }),
      });
      setFeedback({ type: 'ok', text: `Jam kembali siswa (${time}) berhasil dicatat.` });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mencatat jam kembali.',
      });
    }
  }

  async function handleSaveBk(e: React.FormEvent) {
    e.preventDefault();
    setSavingBk(true);
    setFeedback(null);
    try {
      await apiRequest('/api/teacher/counselings', {
        method: 'POST',
        body: JSON.stringify({
          nis: bkNis,
          note: bkNote,
          followUpAction: bkFollowUp,
        }),
      });
      setBkNote('');
      setBkFollowUp('');
      setFeedback({ type: 'ok', text: 'Catatan pembinaan BK berhasil disimpan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan catatan BK.',
      });
    } finally {
      setSavingBk(false);
    }
  }

  async function handleGradeSubmission(submissionId: string) {
    const input = gradeInputs[submissionId];
    if (!input || input.score === '') {
      setFeedback({ type: 'err', text: 'Masukkan nilai angka 0 - 100.' });
      return;
    }
    try {
      await apiRequest(`/api/teacher/submissions/${submissionId}/grade`, {
        method: 'POST',
        body: JSON.stringify({
          score: Number(input.score),
          teacherFeedback: input.feedback,
        }),
      });
      setFeedback({ type: 'ok', text: 'Nilai tugas siswa berhasil disimpan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memberi nilai tugas.',
      });
    }
  }

  async function handleCreateAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    setSavingAnnouncement(true);
    setFeedback(null);
    try {
      await apiRequest('/api/teacher/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title: annTitle,
          category: annCategory,
          classId: annClassId,
          content: annContent,
        }),
      });
      setAnnTitle('');
      setAnnContent('');
      setFeedback({
        type: 'ok',
        text: 'Informasi pengumuman berhasil diterbitkan dan dikirimkan ke portal Mahasiswa / Siswa.',
      });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menerbitkan informasi.',
      });
    } finally {
      setSavingAnnouncement(false);
    }
  }

  async function handleDeleteAnnouncement(id: string) {
    setFeedback(null);
    try {
      await apiRequest(`/api/teacher/announcements/${id}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: 'Informasi pengumuman dihapus.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus informasi.',
      });
    }
  }

  async function handleReadNotif(id: string) {
    await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
    await loadData();
  }

  const unreadNotifs = data?.notifications.filter((n) => !n.read).length ?? 0;
  const pendingLeavesCount = data?.leaves.filter((l) => l.status === 'Menunggu').length ?? 0;

  const flaggedBkStudents = useMemo(() => {
    if (!data) return [];
    const list: Array<ClassRecapRow & { className: string }> = [];
    for (const r of data.recaps) {
      for (const row of r.rows) {
        if (row.needsBk) list.push({ ...row, className: r.className });
      }
    }
    return list;
  }, [data]);

  const navItems: NavItem[] = [
    { id: 'beranda', label: 'Beranda & Notifikasi', icon: <Bell className="w-4 h-4" />, badgeCount: unreadNotifs },
    { id: 'presensi', label: 'Presensi Kelas', icon: <CalendarCheck className="w-4 h-4" /> },
    {
      id: 'informasi',
      label: 'Informasi & Pengumuman',
      icon: <Megaphone className="w-4 h-4" />,
      badgeCount: data?.announcements.length,
    },
    {
      id: 'izin_bk',
      label: 'Izin, Piket & BK',
      icon: <UserCheck className="w-4 h-4" />,
      badgeCount: pendingLeavesCount,
    },
    { id: 'tugas', label: 'Pre-test & Tugas', icon: <BookOpenCheck className="w-4 h-4" /> },
    { id: 'rekap', label: 'Rekap & Cetak PDF', icon: <FileText className="w-4 h-4" /> },
  ];

  const activeRecap = data?.recaps.find((r) => r.classId === recapClassId) ?? data?.recaps[0];

  return (
    <PortalShell
      user={user}
      schoolName={data?.settings.schoolName ?? 'Portal Sekolah'}
      academicTerm={data?.settings.academicTerm ?? 'Semester Gasal 2026/2027'}
      roleTitle="Portal Guru & Wali Kelas"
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
          Memuat portal guru...
        </div>
      ) : (
        <>
          {activeTab === 'beranda' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Jadwal Mengajar</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-slate-900">
                    {data.schedules.length}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Pemberitahuan Baru</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-[#1D4ED8]">
                    {unreadNotifs}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Izin Menunggu</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-amber-700">
                    {pendingLeavesCount}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Siswa Perlu BK (&ge;3 Alpa)</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-red-700">
                    {flaggedBkStudents.length}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Pemberitahuan Terbaru
                    </h2>
                    <span className="text-xs text-slate-500 font-mono tabular-nums">
                      {data.notifications.length} total
                    </span>
                  </div>
                  {data.notifications.length === 0 ? (
                    <div className="p-6 text-sm text-slate-500">Belum ada pemberitahuan.</div>
                  ) : (
                    <div className="divide-y divide-slate-200">
                      {data.notifications.map((n) => (
                        <div
                          key={n.id}
                          className={`p-5 flex items-start justify-between gap-4 ${
                            n.read ? 'bg-white' : 'bg-blue-50/50'
                          }`}
                        >
                          <div className="space-y-1">
                            <div className="font-semibold text-sm text-slate-900">{n.title}</div>
                            <p className="text-sm text-slate-700">{n.message}</p>
                            <div className="text-xs text-slate-500 font-mono tabular-nums">
                              {new Date(n.createdAt).toLocaleString('id-ID')}
                            </div>
                          </div>
                          {!n.read && (
                            <button
                              type="button"
                              onClick={() => handleReadNotif(n.id)}
                              className="px-2.5 py-1 text-xs font-medium border border-slate-300 rounded bg-white hover:bg-slate-50 shrink-0"
                            >
                              Tandai Dibaca
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-200">
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Jadwal Mengajar Saya
                    </h2>
                  </div>
                  <div className="divide-y divide-slate-200">
                    {data.schedules.map((sc) => (
                      <div key={sc.id} className="p-5 flex items-center justify-between gap-3">
                        <div>
                          <div className="font-semibold text-sm text-slate-900">{sc.subject}</div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {sc.className} · {sc.dayOfWeek}, <span className="font-mono">{sc.timeSlot}</span> · {sc.room}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedScheduleId(sc.id);
                            setActiveTab('presensi');
                          }}
                          className="px-3 py-1.5 text-xs font-semibold bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white rounded shrink-0"
                        >
                          Isi Presensi
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}

          {activeTab === 'presensi' && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="p-6 border-b border-slate-200 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Pencatatan &amp; Koreksi Presensi Per Jam Pelajaran
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Koreksi oleh guru berlaku sampai pukul 23:59 pada hari yang sama. Siswa dengan izin disetujui otomatis ditandai.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleMarkAllPresent}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-emerald-300 bg-emerald-50 text-emerald-900 rounded-md hover:bg-emerald-100"
                  >
                    <Check className="w-4 h-4" aria-hidden="true" />
                    <span>Tandai Semua Hadir</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="guru-sch" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Jadwal Mengajar
                    </label>
                    <select
                      id="guru-sch"
                      value={selectedScheduleId}
                      onChange={(e) => setSelectedScheduleId(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {data.schedules.map((sc) => (
                        <option key={sc.id} value={sc.id}>
                          {sc.className} — {sc.subject} ({sc.dayOfWeek}, {sc.timeSlot})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="guru-att-date" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Tanggal Pertemuan
                    </label>
                    <input
                      id="guru-att-date"
                      type="date"
                      value={attendanceDate}
                      onChange={(e) => setAttendanceDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                </div>

                {!canTeacherEditAttendance(attendanceDate) && (
                  <div className="p-3 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    Tanggal yang dipilih bukan hari ini. Sesuai aturan sekolah, guru hanya dapat mengoreksi presensi pada hari yang sama hingga pukul 23:59.
                  </div>
                )}

                {activeSchedule && canTeacherEditAttendance(attendanceDate) && (
                  <TeacherQrPanel
                    scheduleId={activeSchedule.id}
                    subject={activeSchedule.subject}
                    className={activeSchedule.className}
                    onPresenceUpdated={loadData}
                  />
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-6 py-3 font-semibold">NISN</th>
                      <th className="px-6 py-3 font-semibold">Nama Siswa</th>
                      <th className="px-6 py-3 font-semibold">Status Kehadiran</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {classStudents.map((stu) => {
                      const currentStatus = statusMap[stu.nis] ?? 'Hadir';
                      return (
                        <tr key={stu.nis} className="hover:bg-slate-50">
                          <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{stu.nis}</td>
                          <td className="px-6 py-3 font-medium text-slate-900">{stu.name}</td>
                          <td className="px-6 py-3">
                            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                              {(['Hadir', 'Izin', 'Sakit', 'Alpa'] as AttendanceStatus[]).map((st) => (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={() => setStatusMap({ ...statusMap, [stu.nis]: st })}
                                  className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                                    currentStatus === st
                                      ? st === 'Hadir'
                                        ? 'bg-emerald-600 text-white'
                                        : st === 'Alpa'
                                        ? 'bg-red-600 text-white'
                                        : 'bg-amber-600 text-white'
                                      : 'text-slate-700 hover:bg-white'
                                  }`}
                                >
                                  {st}
                                </button>
                              ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end">
                <button
                  type="button"
                  disabled={savingAttendance || !canTeacherEditAttendance(attendanceDate)}
                  onClick={handleSaveAttendance}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-50"
                >
                  <ClipboardCheck className="w-4 h-4" aria-hidden="true" />
                  <span>{savingAttendance ? 'Menyimpan...' : 'Simpan Presensi Kelas'}</span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'izin_bk' && (
            <div className="space-y-6">
              {/* Antrean Izin Tidak Masuk & Izin Keluar */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Antrean Persetujuan Izin (Wali Kelas &amp; Guru Piket)
                  </h2>
                </div>
                {data.leaves.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Tidak ada pengajuan izin.</div>
                ) : (
                  <div className="divide-y divide-slate-200">
                    {data.leaves.map((lv) => (
                      <div key={lv.id} className="p-5 space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="font-semibold text-sm text-slate-900">
                              {lv.studentName} ({lv.className}) · {lv.category}
                            </div>
                            <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                              Tanggal: {lv.date} · Durasi: {lv.durationDays} hari
                              {lv.exitTime ? ` · Jam Keluar: ${lv.exitTime}` : ''}
                              {lv.returnTime ? ` · Jam Kembali: ${lv.returnTime}` : ''}
                            </div>
                          </div>
                          <StatusTag status={lv.status} />
                        </div>

                        <p className="text-sm text-slate-700">{lv.reason}</p>

                        <div className="flex flex-wrap items-center gap-2">
                          {lv.attachmentPath && lv.attachmentName && (
                            <button
                              type="button"
                              onClick={() => downloadAuthenticatedUpload(lv.attachmentPath!, lv.attachmentName!)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 rounded bg-white hover:bg-slate-50"
                            >
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Unduh Lampiran ({lv.attachmentName})</span>
                            </button>
                          )}

                          {lv.status === 'Menunggu' && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleLeaveDecision(lv.id, 'Disetujui')}
                                className="px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded"
                              >
                                Setujui Izin
                              </button>
                              <button
                                type="button"
                                onClick={() => setRejectingLeaveId(rejectingLeaveId === lv.id ? null : lv.id)}
                                className="px-3 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded"
                              >
                                Tolak Izin
                              </button>
                            </>
                          )}

                          {lv.category === 'Izin Keluar' && lv.status === 'Disetujui' && !lv.returnTime && (
                            <div className="flex items-center gap-2">
                              <input
                                type="time"
                                aria-label={`Jam kembali ${lv.studentName}`}
                                value={returnTimes[lv.id] ?? '11:30'}
                                onChange={(e) => setReturnTimes({ ...returnTimes, [lv.id]: e.target.value })}
                                className="px-2 py-1 text-xs font-mono border border-slate-300 rounded"
                              />
                              <button
                                type="button"
                                onClick={() => handleLogReturnTime(lv.id)}
                                className="px-3 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded hover:bg-blue-700"
                              >
                                Catat Jam Kembali
                              </button>
                            </div>
                          )}
                        </div>

                        {rejectingLeaveId === lv.id && (
                          <div className="flex flex-wrap gap-2 pt-2">
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Tuliskan alasan penolakan izin..."
                              className="flex-1 min-w-[220px] px-3 py-1.5 text-xs border border-slate-300 rounded"
                            />
                            <button
                              type="button"
                              onClick={() => handleLeaveDecision(lv.id, 'Ditolak', rejectReason)}
                              className="px-3 py-1.5 text-xs font-semibold bg-red-700 text-white rounded"
                            >
                              Konfirmasi Tolak
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Pembinaan BK */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6">
                  <div className="flex items-center gap-2 mb-1">
                    <ShieldAlert className="w-5 h-5 text-red-600" aria-hidden="true" />
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Catat Pembinaan BK
                    </h2>
                  </div>
                  <p className="text-xs text-slate-500 mb-4">
                    Siswa dengan &ge; 3 Alpa bulan ini ({flaggedBkStudents.length} siswa terdeteksi) perlu pembinaan.
                  </p>

                  {flaggedBkStudents.length > 0 && (
                    <div className="mb-4 p-3 rounded bg-red-50 border border-red-200 text-xs text-red-900 space-y-1">
                      <div className="font-semibold">Daftar Siswa Terindikasi &ge; 3 Alpa:</div>
                      {flaggedBkStudents.map((st) => (
                        <div key={st.nis}>
                          · {st.studentName} ({st.className}) — <strong className="font-mono">{st.alpa} Alpa</strong>
                        </div>
                      ))}
                    </div>
                  )}

                  <form onSubmit={handleSaveBk} className="space-y-3">
                    <div>
                      <label htmlFor="bk-stu" className="block text-xs font-semibold text-slate-700 mb-1">
                        Pilih Siswa
                      </label>
                      <select
                        id="bk-stu"
                        value={bkNis}
                        onChange={(e) => setBkNis(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {data.students.map((st) => (
                          <option key={st.nis} value={st.nis}>
                            {st.name} ({st.className})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="bk-note" className="block text-xs font-semibold text-slate-700 mb-1">
                        Hasil Pembinaan / Konseling
                      </label>
                      <textarea
                        id="bk-note"
                        rows={3}
                        value={bkNote}
                        onChange={(e) => setBkNote(e.target.value)}
                        placeholder="Tuliskan hasil pemanggilan atau konseling..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="bk-action" className="block text-xs font-semibold text-slate-700 mb-1">
                        Rencana Tindak Lanjut
                      </label>
                      <input
                        id="bk-action"
                        type="text"
                        value={bkFollowUp}
                        onChange={(e) => setBkFollowUp(e.target.value)}
                        placeholder="Misal: Pemanggilan orang tua"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingBk}
                      className="w-full py-2 px-4 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-sm font-semibold rounded-md"
                    >
                      {savingBk ? 'Menyimpan...' : 'Simpan Catatan BK'}
                    </button>
                  </form>
                </section>

                <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-200">
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Riwayat Pembinaan Siswa
                    </h2>
                  </div>
                  <div className="divide-y divide-slate-200">
                    {data.counselings.map((cn) => (
                      <div key={cn.id} className="p-5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-sm text-slate-900">
                            {cn.studentName} ({cn.className})
                          </span>
                          <span className="text-xs font-mono tabular-nums text-slate-500">
                            {cn.date} · {cn.alpaCountAtTime} Alpa
                          </span>
                        </div>
                        <p className="text-sm text-slate-700">{cn.note}</p>
                        <div className="text-xs text-slate-500">
                          Tindak lanjut: {cn.followUpAction} · Guru BK: {cn.teacherName}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}

          {activeTab === 'informasi' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6">
                <div className="flex items-center gap-2 mb-1">
                  <Megaphone className="w-5 h-5 text-[var(--brand-primary,#1D4ED8)]" aria-hidden="true" />
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Terbitkan Informasi untuk Mahasiswa / Siswa
                  </h2>
                </div>
                <p className="text-xs text-slate-500 mb-5">
                  Pengumuman yang diterbitkan akan langsung tampil di portal Siswa/Mahasiswa serta memicu notifikasi.
                </p>

                <form onSubmit={handleCreateAnnouncement} className="space-y-4">
                  <div>
                    <label htmlFor="ann-title" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Judul Informasi
                    </label>
                    <input
                      id="ann-title"
                      type="text"
                      value={annTitle}
                      onChange={(e) => setAnnTitle(e.target.value)}
                      placeholder="Misal: Jadwal Pre-test & Pembahasan Materi"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      required
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="ann-cat" className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Kategori
                      </label>
                      <select
                        id="ann-cat"
                        value={annCategory}
                        onChange={(e) => setAnnCategory(e.target.value as AnnouncementCategory)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        <option value="Umum">Umum</option>
                        <option value="Penting">Penting</option>
                        <option value="Jadwal">Jadwal</option>
                        <option value="Ujian">Ujian</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="ann-cls" className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Target Kelas
                      </label>
                      <select
                        id="ann-cls"
                        value={annClassId}
                        onChange={(e) => setAnnClassId(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        <option value="ALL">Semua Kelas</option>
                        {data.classes.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="ann-content" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Isi Informasi / Pengumuman
                    </label>
                    <textarea
                      id="ann-content"
                      rows={4}
                      value={annContent}
                      onChange={(e) => setAnnContent(e.target.value)}
                      placeholder="Tuliskan informasi yang perlu diketahui mahasiswa atau siswa..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      required
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={savingAnnouncement}
                    className="w-full py-2.5 px-4 bg-[var(--brand-primary,#1D4ED8)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
                  >
                    {savingAnnouncement ? 'Menerbitkan...' : 'Publikasikan Informasi'}
                  </button>
                </form>
              </section>

              <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Daftar Informasi Aktif ({data.announcements.length})
                  </h2>
                </div>
                {data.announcements.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Belum ada informasi pengumuman.</div>
                ) : (
                  <div className="divide-y divide-slate-200">
                    {data.announcements.map((ann) => {
                      const clsName =
                        ann.classId === 'ALL'
                          ? 'Semua Kelas'
                          : data.classes.find((c) => c.id === ann.classId)?.name ?? ann.classId;
                      return (
                        <div key={ann.id} className="p-5 space-y-2">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <StatusTag status={ann.category} />
                                <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                                  {clsName}
                                </span>
                                <span className="text-slate-500 font-mono">
                                  {new Date(ann.createdAt).toLocaleString('id-ID')}
                                </span>
                              </div>
                              <h3 className="font-display font-semibold text-sm text-slate-900">{ann.title}</h3>
                            </div>
                            {ann.authorUserId === user.id && (
                              <button
                                type="button"
                                onClick={() => handleDeleteAnnouncement(ann.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-red-700 border border-red-200 bg-red-50 rounded hover:bg-red-100"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Hapus</span>
                              </button>
                            )}
                          </div>
                          <p className="text-sm text-slate-700 whitespace-pre-line">{ann.content}</p>
                          <div className="text-xs text-slate-500">Oleh: {ann.authorName}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'tugas' && (
            <div className="space-y-6">
              <PretestBuilderPanel
                classes={data.classes}
                roleLabel="Guru"
                onCreated={async (msg) => {
                  setFeedback({ type: 'ok', text: msg });
                  await loadData();
                }}
                onError={(err) => setFeedback(err ? { type: 'err', text: err } : null)}
              />

              <div className="space-y-4">
                {data.tasks.map((t) => (
                  <section key={t.id} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span>{t.type === 'pretest' ? 'Pre-test' : 'Tugas Upload'} · {t.subject}</span>
                          {t.type === 'pretest' && t.durationMinutes && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-mono">
                              <Clock className="w-3 h-3" aria-hidden="true" />
                              Timer {t.durationMinutes} mnt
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
                      <span className="text-xs font-mono tabular-nums text-slate-600">
                        {t.submissions.length} pengumpulan
                      </span>
                    </div>

                    {t.submissions.length === 0 ? (
                      <div className="text-xs text-slate-500">Belum ada siswa yang mengumpulkan.</div>
                    ) : (
                      <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                        {t.submissions.map((sub) => (
                          <div key={sub.id} className="p-4 flex flex-wrap items-center justify-between gap-4">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-sm text-slate-900">
                                  {sub.studentName} ({sub.className})
                                </span>
                                {(sub.violationCount ?? 0) > 0 && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-xs font-semibold">
                                    <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                                    Keluar Aplikasi {sub.violationCount}x
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-slate-600">
                                {sub.status} · <span className="font-mono">{new Date(sub.submittedAt).toLocaleString('id-ID')}</span>
                                {typeof sub.elapsedSeconds === 'number' && (
                                  <span className="ml-2 font-mono text-slate-500">Durasi: {Math.floor(sub.elapsedSeconds / 60)}m {sub.elapsedSeconds % 60}d</span>
                                )}
                                {typeof sub.score === 'number' && (
                                  <strong className="ml-2 text-emerald-700 font-mono">Nilai: {sub.score}</strong>
                                )}
                              </div>
                              {sub.violationLog && sub.violationLog.length > 0 && (
                                <div className="text-xs text-red-700">
                                  Catatan pengawas: {sub.violationLog.join(' · ')}
                                </div>
                              )}
                              {sub.note && <div className="text-xs text-slate-700">Catatan: {sub.note}</div>}
                              {sub.filePath && sub.fileName && (
                                <button
                                  type="button"
                                  onClick={() => downloadAuthenticatedUpload(sub.filePath!, sub.fileName!)}
                                  className="text-xs text-[var(--brand-primary,#1D4ED8)] font-medium hover:underline"
                                >
                                  Unduh Berkas ({sub.fileName})
                                </button>
                              )}
                            </div>

                            {t.type === 'tugas' && (
                              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  placeholder="Nilai"
                                  aria-label={`Nilai untuk ${sub.studentName}`}
                                  value={gradeInputs[sub.id]?.score ?? (sub.score !== undefined ? String(sub.score) : '')}
                                  onChange={(e) =>
                                    setGradeInputs({
                                      ...gradeInputs,
                                      [sub.id]: {
                                        score: e.target.value,
                                        feedback: gradeInputs[sub.id]?.feedback ?? sub.teacherFeedback ?? '',
                                      },
                                    })
                                  }
                                  className="w-20 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded"
                                />
                                <input
                                  type="text"
                                  placeholder="Umpan balik..."
                                  aria-label={`Umpan balik untuk ${sub.studentName}`}
                                  value={gradeInputs[sub.id]?.feedback ?? sub.teacherFeedback ?? ''}
                                  onChange={(e) =>
                                    setGradeInputs({
                                      ...gradeInputs,
                                      [sub.id]: {
                                        score: gradeInputs[sub.id]?.score ?? '',
                                        feedback: e.target.value,
                                      },
                                    })
                                  }
                                  className="flex-1 min-w-[140px] sm:w-40 px-2.5 py-1.5 text-xs border border-slate-300 rounded"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleGradeSubmission(sub.id)}
                                  className="px-3 py-1.5 text-xs font-semibold bg-[var(--brand-primary,#1D4ED8)] text-white rounded whitespace-nowrap hover:opacity-90"
                                >
                                  Simpan Nilai
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'rekap' && activeRecap && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Rekap Kehadiran Bulanan Kelas {activeRecap.className}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {data.settings.schoolName} · {data.settings.academicTerm}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 no-print">
                  <select
                    aria-label="Pilih kelas rekap"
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
                        `rekap-${activeRecap.className}.csv`,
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
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-blue-700"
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
