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
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  apiRequest,
  clearDraft,
  downloadAuthenticatedUpload,
  downloadCsv,
  readDraft,
  readStoredTab,
  writeDraft,
  writeStoredTab,
} from '../api/client.ts';
import {
  canTeacherEditAttendanceInSchoolTz,
  formatSchoolYmd,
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
  parentName?: string;
}

interface TeacherDirectoryItem {
  id: string;
  nip: string;
  name: string;
  subRole: string;
  isHomeroom: boolean;
  isPicketOrBk: boolean;
  subjects: string[];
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
  teacher?: {
    id: string;
    name: string;
    subRole: string;
    isHomeroom: boolean;
    isPicketOrBk: boolean;
  };
  settings: SchoolGeofenceSettings;
  schedules: TeacherSchedule[];
  homeroomClasses: Classroom[];
  classes: Array<Classroom & { studentCount: number }>;
  students: TeacherStudent[];
  teachers?: TeacherDirectoryItem[];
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

const TEACHER_TABS = ['beranda', 'presensi', 'data_akademik', 'informasi', 'izin_bk', 'tugas', 'rekap'] as const;

export function TeacherWorkspace({ user, onLogout }: TeacherWorkspaceProps) {
  const [activeTab, setActiveTabState] = useState(() => readStoredTab(user.id, TEACHER_TABS, 'beranda'));
  const setActiveTab = (tab: string) => {
    setActiveTabState(tab);
    writeStoredTab(user.id, tab);
  };
  const [data, setData] = useState<TeacherDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Attendance taking state
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [attendanceDate, setAttendanceDate] = useState(() => formatSchoolYmd());
  const [statusMap, setStatusMap] = useState<Record<string, AttendanceStatus>>({});
  const [hasUnsavedAttDraft, setHasUnsavedAttDraft] = useState(false);
  const [savingAttendance, setSavingAttendance] = useState(false);

  // Student & Teacher directory inspection state
  const [studentQuery, setStudentQuery] = useState('');
  const [studentClassFilter, setStudentClassFilter] = useState('ALL');
  const [inspectedStudentNis, setInspectedStudentNis] = useState<string | null>(null);
  const [teacherQuery, setTeacherQuery] = useState('');
  const [inspectedTeacherId, setInspectedTeacherId] = useState<string | null>(null);

  // Leave decision state
  const [rejectingLeaveId, setRejectingLeaveId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [returnTimes, setReturnTimes] = useState<Record<string, string>>({});
  const [savingLeaveId, setSavingLeaveId] = useState<string | null>(null);

  // BK counseling state
  const [bkNis, setBkNis] = useState('');
  const [bkNote, setBkNote] = useState(() => readDraft<string>(`teacher_bk_note_${user.id}`) ?? '');
  const [bkFollowUp, setBkFollowUp] = useState(() => readDraft<string>(`teacher_bk_act_${user.id}`) ?? '');
  const [savingBk, setSavingBk] = useState(false);

  // Grading state
  const [gradeInputs, setGradeInputs] = useState<Record<string, { score: string; feedback: string }>>({});
  const [savingGradeId, setSavingGradeId] = useState<string | null>(null);

  // Announcements state
  const [annTitle, setAnnTitle] = useState(() => readDraft<string>(`teacher_ann_title_${user.id}`) ?? '');
  const [annCategory, setAnnCategory] = useState<AnnouncementCategory>('Umum');
  const [annClassId, setAnnClassId] = useState('ALL');
  const [annContent, setAnnContent] = useState(() => readDraft<string>(`teacher_ann_body_${user.id}`) ?? '');
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);

  // Recap filter
  const [recapClassId, setRecapClassId] = useState('');

  // Auto-save BK and Announcement drafts locally so refreshes never wipe teacher typing
  useEffect(() => {
    if (bkNote) writeDraft(`teacher_bk_note_${user.id}`, bkNote);
    else clearDraft(`teacher_bk_note_${user.id}`);
  }, [bkNote, user.id]);

  useEffect(() => {
    if (bkFollowUp) writeDraft(`teacher_bk_act_${user.id}`, bkFollowUp);
    else clearDraft(`teacher_bk_act_${user.id}`);
  }, [bkFollowUp, user.id]);

  useEffect(() => {
    if (annTitle) writeDraft(`teacher_ann_title_${user.id}`, annTitle);
    else clearDraft(`teacher_ann_title_${user.id}`);
  }, [annTitle, user.id]);

  useEffect(() => {
    if (annContent) writeDraft(`teacher_ann_body_${user.id}`, annContent);
    else clearDraft(`teacher_ann_body_${user.id}`);
  }, [annContent, user.id]);

  const loadData = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await apiRequest<TeacherDashboardData>('/api/teacher/dashboard');
      setData(res);
      if (res.schedules.length > 0) {
        setSelectedScheduleId((prev) => prev || res.schedules[0]!.id);
      }
      if (res.recaps.length > 0) {
        setRecapClassId((prev) => prev || res.recaps[0]!.classId);
      }
      if (res.students.length > 0) {
        setBkNis((prev) => prev || res.students[0]!.nis);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat portal guru.';
      setLoadError(msg);
      setFeedback({ type: 'err', text: msg });
    } finally {
      setLoading(false);
    }
  }, []);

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

  const attDraftKey = activeSchedule
    ? `teacher_att_${user.id}_${activeSchedule.id}_${attendanceDate}`
    : '';

  // Sync statusMap when schedule or date changes (restore unsaved local draft if present)
  useEffect(() => {
    if (!data || !activeSchedule) return;
    const savedDraft = attDraftKey ? readDraft<Record<string, AttendanceStatus>>(attDraftKey) : null;
    const nextMap: Record<string, AttendanceStatus> = {};
    for (const stu of classStudents) {
      if (savedDraft && savedDraft[stu.nis]) {
        nextMap[stu.nis] = savedDraft[stu.nis]!;
        continue;
      }
      const existing = data.attendances.find(
        (a) => a.nis === stu.nis && a.scheduleId === activeSchedule.id && a.date === attendanceDate,
      );
      if (existing) {
        nextMap[stu.nis] = existing.status;
      } else {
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
    setHasUnsavedAttDraft(Boolean(savedDraft));
  }, [data, activeSchedule, attendanceDate, classStudents, attDraftKey]);

  function updateAttendanceStatusMap(nextMap: Record<string, AttendanceStatus>) {
    setStatusMap(nextMap);
    if (attDraftKey) {
      writeDraft(attDraftKey, nextMap);
      setHasUnsavedAttDraft(true);
    }
  }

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
    updateAttendanceStatusMap(next);
  }

  async function handleSaveAttendance() {
    if (!activeSchedule || savingAttendance) return;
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
      if (attDraftKey) {
        clearDraft(attDraftKey);
      }
      setHasUnsavedAttDraft(false);
      setFeedback({
        type: 'ok',
        text: `Presensi kelas ${activeSchedule.className} (${activeSchedule.subject}) berhasil disimpan permanen. Notifikasi Alpa otomatis dikirim ke orang tua bila ada.`,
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
    if (savingLeaveId) return;
    setSavingLeaveId(id);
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
    } finally {
      setSavingLeaveId(null);
    }
  }

  async function handleLogReturnTime(id: string) {
    if (savingLeaveId) return;
    const time = returnTimes[id] || new Date().toTimeString().slice(0, 5);
    setSavingLeaveId(id);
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
    } finally {
      setSavingLeaveId(null);
    }
  }

  async function handleSaveBk(e: React.FormEvent) {
    e.preventDefault();
    if (savingBk) return;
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
      clearDraft(`teacher_bk_note_${user.id}`);
      clearDraft(`teacher_bk_act_${user.id}`);
      setBkNote('');
      setBkFollowUp('');
      setFeedback({ type: 'ok', text: 'Catatan pembinaan BK berhasil disimpan permanen.' });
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
    if (savingGradeId) return;
    const input = gradeInputs[submissionId];
    if (!input || input.score === '') {
      setFeedback({ type: 'err', text: 'Masukkan nilai angka 0 - 100.' });
      return;
    }
    setSavingGradeId(submissionId);
    try {
      await apiRequest(`/api/teacher/submissions/${submissionId}/grade`, {
        method: 'POST',
        body: JSON.stringify({
          score: Number(input.score),
          teacherFeedback: input.feedback,
        }),
      });
      setFeedback({ type: 'ok', text: 'Nilai tugas siswa berhasil disimpan permanen.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memberi nilai tugas.',
      });
    } finally {
      setSavingGradeId(null);
    }
  }

  async function handleCreateAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    if (savingAnnouncement) return;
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
      clearDraft(`teacher_ann_title_${user.id}`);
      clearDraft(`teacher_ann_body_${user.id}`);
      setAnnTitle('');
      setAnnContent('');
      setFeedback({
        type: 'ok',
        text: 'Informasi pengumuman berhasil diterbitkan permanen ke portal Mahasiswa / Siswa.',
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

  const filteredDirectoryStudents = useMemo(() => {
    if (!data) return [];
    const q = studentQuery.trim().toLowerCase();
    return data.students.filter((st) => {
      if (studentClassFilter !== 'ALL' && st.classId !== studentClassFilter) return false;
      if (!q) return true;
      return (
        st.nis.toLowerCase().includes(q) ||
        st.name.toLowerCase().includes(q) ||
        st.className.toLowerCase().includes(q) ||
        (st.parentName ?? '').toLowerCase().includes(q)
      );
    });
  }, [data, studentQuery, studentClassFilter]);

  const filteredDirectoryTeachers = useMemo(() => {
    const list = data?.teachers ?? [];
    const q = teacherQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (t) =>
        t.nip.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.subRole.toLowerCase().includes(q) ||
        t.subjects.some((subj) => subj.toLowerCase().includes(q)),
    );
  }, [data, teacherQuery]);

  const inspectedStudent = useMemo(() => {
    if (!data || !inspectedStudentNis) return null;
    const stu = data.students.find((s) => s.nis === inspectedStudentNis);
    if (!stu) return null;
    const stuAtt = data.attendances
      .filter((a) => a.nis === stu.nis)
      .sort((a, b) => b.date.localeCompare(a.date));
    const stuLeaves = data.leaves.filter((l) => l.nis === stu.nis);
    const stuBk = data.counselings.filter((c) => c.nis === stu.nis);
    const stuSubmissions = data.tasks
      .map((t) => {
        const sub = t.submissions.find((s) => s.nis === stu.nis);
        return sub ? { taskTitle: t.title, subject: t.subject, type: t.type, sub } : null;
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    return { stu, stuAtt, stuLeaves, stuBk, stuSubmissions };
  }, [data, inspectedStudentNis]);

  const isPicketOrBk = Boolean(data?.teacher?.isPicketOrBk);
  const isHomeroom = Boolean(data?.teacher?.isHomeroom);
  const roleTitle =
    isPicketOrBk && isHomeroom
      ? 'Portal Wali Kelas & Guru BK'
      : isPicketOrBk
        ? 'Portal Guru Piket & BK'
        : isHomeroom
          ? 'Portal Guru & Wali Kelas'
          : 'Portal Guru Mata Pelajaran';

  const navItems: NavItem[] = [
    { id: 'beranda', label: 'Beranda & Notifikasi', icon: <Bell className="w-4 h-4" />, badgeCount: unreadNotifs },
    { id: 'presensi', label: 'Presensi Kelas', icon: <CalendarCheck className="w-4 h-4" /> },
    { id: 'data_akademik', label: 'Data Siswa & Guru', icon: <Users className="w-4 h-4" /> },
    {
      id: 'informasi',
      label: 'Informasi & Pengumuman',
      icon: <Megaphone className="w-4 h-4" />,
      badgeCount: data?.announcements.length,
    },
    {
      id: 'izin_bk',
      label: isPicketOrBk ? 'Piket, Izin & BK' : 'Persetujuan Izin & BK',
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
      roleTitle={roleTitle}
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
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`mb-5 p-3.5 rounded-md border text-sm no-print flex flex-wrap items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{feedback.text}</span>
          {feedback.type === 'err' && (
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void loadData();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-red-300 text-xs font-semibold text-red-800 hover:bg-red-100 shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Coba lagi</span>
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-600">
          Memuat portal guru...
        </div>
      ) : !data ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-3">
          <div className="text-sm font-semibold text-red-800">
            {loadError || 'Gagal memuat data portal guru.'}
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
          {activeTab === 'beranda' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-600">Jadwal Mengajar</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-slate-900">
                    {data.schedules.length}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-600">Pemberitahuan Baru</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-[var(--brand-primary,#0F2A4A)]">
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
                          className="px-3 py-1.5 text-xs font-semibold bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white rounded shrink-0"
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

                {!canTeacherEditAttendanceInSchoolTz(attendanceDate) && (
                  <div className="p-3 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    Tanggal yang dipilih bukan hari ini. Sesuai aturan sekolah, guru hanya dapat mengoreksi presensi pada hari yang sama hingga pukul 23:59.
                  </div>
                )}

                {activeSchedule && canTeacherEditAttendanceInSchoolTz(attendanceDate) && (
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
                      const recordedEntry = activeSchedule
                        ? data.attendances.find(
                            (a) =>
                              a.nis === stu.nis &&
                              a.scheduleId === activeSchedule.id &&
                              a.date === attendanceDate,
                          )
                        : undefined;
                      const isLate =
                        (recordedEntry?.lateMinutes ?? 0) > 0 ||
                        Boolean(recordedEntry?.note?.includes('Terlambat'));
                      return (
                        <tr key={stu.nis} className="hover:bg-slate-50">
                          <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{stu.nis}</td>
                          <td className="px-6 py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-slate-900">{stu.name}</span>
                              {isLate && <StatusTag status="Terlambat" />}
                            </div>
                          </td>
                          <td className="px-6 py-3">
                            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                              {(['Hadir', 'Izin', 'Sakit', 'Alpa'] as AttendanceStatus[]).map((st) => (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={() => updateAttendanceStatusMap({ ...statusMap, [stu.nis]: st })}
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

              <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600">
                  {hasUnsavedAttDraft
                    ? 'Draf perubahan tersimpan otomatis di peramban. Klik Simpan Presensi Kelas untuk simpan permanen ke server.'
                    : 'Semua data presensi kelas tersimpan permanen di server.'}
                </div>
                <button
                  type="button"
                  disabled={savingAttendance || !canTeacherEditAttendanceInSchoolTz(attendanceDate)}
                  onClick={handleSaveAttendance}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-50"
                >
                  <ClipboardCheck className="w-4 h-4" aria-hidden="true" />
                  <span>{savingAttendance ? 'Menyimpan...' : 'Simpan Presensi Kelas'}</span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'data_akademik' && (
            <div className="space-y-6">
              {/* Student / Mahasiswa Data Inspection */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Pemeriksaan Data Siswa / Mahasiswa ({filteredDirectoryStudents.length})
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Cari berdasarkan NISN, nama, atau kelas untuk memeriksa rincian kehadiran, keterlambatan, izin, BK, dan tugas.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                      <input
                        type="search"
                        aria-label="Cari siswa berdasarkan NISN atau nama"
                        value={studentQuery}
                        onChange={(e) => setStudentQuery(e.target.value)}
                        placeholder="Cari NISN / Nama siswa..."
                        className="pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-md w-56 bg-white"
                      />
                    </div>
                    <select
                      aria-label="Filter kelas siswa"
                      value={studentClassFilter}
                      onChange={(e) => setStudentClassFilter(e.target.value)}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="ALL">Semua Kelas ({data.students.length})</option>
                      {data.classes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.studentCount})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {inspectedStudent && (
                  <div className="p-6 bg-slate-50 border-b border-slate-200 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="text-xs font-mono text-slate-500">
                          NISN {inspectedStudent.stu.nis} · {inspectedStudent.stu.className}
                        </div>
                        <h3 className="font-display font-bold text-base text-slate-900">
                          Detail Data: {inspectedStudent.stu.name}
                        </h3>
                        <div className="text-xs text-slate-600 mt-0.5">
                          Orang Tua / Wali: {inspectedStudent.stu.parentName || '-'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setInspectedStudentNis(null)}
                        className="px-3 py-1.5 text-xs font-semibold border border-slate-300 bg-white rounded hover:bg-slate-100"
                      >
                        Tutup Detail
                      </button>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div className="bg-white border border-slate-200 rounded-md p-4 space-y-2">
                        <div className="text-xs font-semibold text-slate-800">
                          Riwayat Presensi ({inspectedStudent.stuAtt.length})
                        </div>
                        {inspectedStudent.stuAtt.length === 0 ? (
                          <div className="text-xs text-slate-500">Belum ada catatan presensi.</div>
                        ) : (
                          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                            {inspectedStudent.stuAtt.slice(0, 15).map((att) => (
                              <div
                                key={att.id}
                                className="flex flex-wrap items-center justify-between gap-2 text-xs py-1.5 border-b border-slate-100 last:border-0"
                              >
                                <div>
                                  <span className="font-mono text-slate-600">{att.date}</span>
                                  {att.note && <span className="ml-2 text-slate-700">{att.note}</span>}
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {(att.lateMinutes ?? 0) > 0 && <StatusTag status="Terlambat" />}
                                  <StatusTag status={att.status} />
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="bg-white border border-slate-200 rounded-md p-4 space-y-2">
                        <div className="text-xs font-semibold text-slate-800">
                          Izin ({inspectedStudent.stuLeaves.length}), BK ({inspectedStudent.stuBk.length}) &amp; Tugas ({inspectedStudent.stuSubmissions.length})
                        </div>
                        <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1 text-xs">
                          {inspectedStudent.stuLeaves.map((lv) => (
                            <div key={lv.id} className="flex items-center justify-between gap-2 py-1 border-b border-slate-100">
                              <span className="text-slate-700">
                                {lv.category} ({lv.date}): {lv.reason}
                              </span>
                              <StatusTag status={lv.status} />
                            </div>
                          ))}
                          {inspectedStudent.stuBk.map((cn) => (
                            <div key={cn.id} className="py-1 border-b border-slate-100 text-red-900">
                              BK ({cn.date}): {cn.note}
                            </div>
                          ))}
                          {inspectedStudent.stuSubmissions.map((item) => (
                            <div key={item.sub.id} className="flex items-center justify-between gap-2 py-1 border-b border-slate-100">
                              <span className="text-slate-700">
                                {item.type === 'pretest' ? 'Pre-test' : 'Tugas'}: {item.taskTitle}
                              </span>
                              <span className="font-mono font-semibold text-slate-900">
                                {typeof item.sub.score === 'number' ? `Nilai ${item.sub.score}` : item.sub.status}
                              </span>
                            </div>
                          ))}
                          {inspectedStudent.stuLeaves.length === 0 &&
                            inspectedStudent.stuBk.length === 0 &&
                            inspectedStudent.stuSubmissions.length === 0 && (
                              <div className="text-slate-500">Belum ada catatan izin, BK, atau pengumpulan tugas.</div>
                            )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {filteredDirectoryStudents.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">
                    Tidak ada data siswa yang sesuai filter pencarian.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-6 py-3 font-semibold">NISN</th>
                          <th className="px-6 py-3 font-semibold">Nama Siswa / Mahasiswa</th>
                          <th className="px-6 py-3 font-semibold">Kelas</th>
                          <th className="px-6 py-3 font-semibold">Orang Tua / Wali</th>
                          <th className="px-6 py-3 font-semibold text-right">Hadir</th>
                          <th className="px-6 py-3 font-semibold text-right">Izin/Sakit</th>
                          <th className="px-6 py-3 font-semibold text-right">Alpa</th>
                          <th className="px-6 py-3 font-semibold text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {filteredDirectoryStudents.map((stu) => {
                          const attList = data.attendances.filter((a) => a.nis === stu.nis);
                          const hadirCount = attList.filter((a) => a.status === 'Hadir').length;
                          const izinSakitCount = attList.filter((a) => a.status === 'Izin' || a.status === 'Sakit').length;
                          const alpaCount = attList.filter((a) => a.status === 'Alpa').length;
                          const isSelected = inspectedStudentNis === stu.nis;
                          return (
                            <tr key={stu.nis} className={isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50'}>
                              <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{stu.nis}</td>
                              <td className="px-6 py-3 font-medium text-slate-900">{stu.name}</td>
                              <td className="px-6 py-3 text-slate-600">{stu.className}</td>
                              <td className="px-6 py-3 text-slate-600">{stu.parentName || '-'}</td>
                              <td className="px-6 py-3 font-mono tabular-nums text-right text-emerald-700">{hadirCount}</td>
                              <td className="px-6 py-3 font-mono tabular-nums text-right text-amber-700">{izinSakitCount}</td>
                              <td className="px-6 py-3 font-mono tabular-nums text-right text-red-700">{alpaCount}</td>
                              <td className="px-6 py-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => setInspectedStudentNis(isSelected ? null : stu.nis)}
                                  className="px-3 py-1 text-xs font-semibold border border-slate-300 rounded bg-white hover:bg-slate-100 text-slate-800"
                                >
                                  {isSelected ? 'Tutup' : 'Periksa Detail'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Teachers Directory */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Direktori Data Guru Terdaftar ({filteredDirectoryTeachers.length})
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Seluruh data guru tersimpan permanen di server dan hanya dapat diubah atau dihapus oleh Administrator sekolah.
                    </p>
                  </div>
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="Cari guru berdasarkan NIP, nama, atau mapel"
                      value={teacherQuery}
                      onChange={(e) => setTeacherQuery(e.target.value)}
                      placeholder="Cari NIP / Nama guru..."
                      className="pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-md w-56 bg-white"
                    />
                  </div>
                </div>

                {inspectedTeacherId && (() => {
                  const target = (data.teachers ?? []).find((t) => t.id === inspectedTeacherId);
                  if (!target) return null;
                  const teacherTasks = data.tasks.filter((tk) => tk.createdByName === target.name);
                  const teacherAnnouncements = data.announcements.filter(
                    (ann) => ann.authorName === target.name,
                  );
                  const teacherBk = data.counselings.filter((cn) => cn.teacherId === target.id);
                  return (
                    <div className="p-6 bg-slate-50 border-b border-slate-200 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="text-xs font-mono text-slate-500">
                            NIP {target.nip} · {target.subRole}
                          </div>
                          <h3 className="font-display font-bold text-base text-slate-900">
                            Detail Data Guru: {target.name}
                          </h3>
                          <div className="text-xs text-slate-600 mt-0.5">
                            Mapel Diampu: {target.subjects.length > 0 ? target.subjects.join(', ') : '-'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setInspectedTeacherId(null)}
                          className="px-3 py-1.5 text-xs font-semibold border border-slate-300 bg-white rounded hover:bg-slate-100"
                        >
                          Tutup Detail
                        </button>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                        <div className="bg-white border border-slate-200 rounded p-3">
                          <div className="text-slate-500">Pre-test &amp; Tugas Dibuat</div>
                          <div className="font-mono font-bold text-base text-[var(--brand-primary,#0F2A4A)]">
                            {teacherTasks.length}
                          </div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-3">
                          <div className="text-slate-500">Pengumuman Diterbitkan</div>
                          <div className="font-mono font-bold text-base text-slate-900">
                            {teacherAnnouncements.length}
                          </div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded p-3">
                          <div className="text-slate-500">Catatan Pembinaan BK</div>
                          <div className="font-mono font-bold text-base text-slate-900">
                            {teacherBk.length}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {filteredDirectoryTeachers.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">
                    Tidak ada data guru yang sesuai pencarian.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-6 py-3 font-semibold">NIP / ID</th>
                          <th className="px-6 py-3 font-semibold">Nama Lengkap Guru</th>
                          <th className="px-6 py-3 font-semibold">Peran Akademik</th>
                          <th className="px-6 py-3 font-semibold">Mata Pelajaran Diampu</th>
                          <th className="px-6 py-3 font-semibold text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {filteredDirectoryTeachers.map((t) => {
                          const isSelected = inspectedTeacherId === t.id;
                          return (
                            <tr key={t.id} className={isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50'}>
                              <td className="px-6 py-3 font-mono tabular-nums text-slate-600">{t.nip}</td>
                              <td className="px-6 py-3 font-medium text-slate-900">{t.name}</td>
                              <td className="px-6 py-3 text-slate-700">{t.subRole}</td>
                              <td className="px-6 py-3 text-slate-600">
                                {t.subjects.length > 0 ? t.subjects.join(', ') : '-'}
                              </td>
                              <td className="px-6 py-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => setInspectedTeacherId(isSelected ? null : t.id)}
                                  className="px-3 py-1 text-xs font-semibold border border-slate-300 rounded bg-white hover:bg-slate-100 text-slate-800"
                                >
                                  {isSelected ? 'Tutup' : 'Periksa Detail'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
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
                                disabled={savingLeaveId === lv.id}
                                onClick={() => handleLeaveDecision(lv.id, 'Disetujui')}
                                className="px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded disabled:opacity-50"
                              >
                                {savingLeaveId === lv.id ? 'Memproses...' : 'Setujui Izin'}
                              </button>
                              <button
                                type="button"
                                disabled={savingLeaveId === lv.id}
                                onClick={() => setRejectingLeaveId(rejectingLeaveId === lv.id ? null : lv.id)}
                                className="px-3 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded disabled:opacity-50"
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
                                disabled={savingLeaveId === lv.id}
                                onClick={() => handleLogReturnTime(lv.id)}
                                className="px-3 py-1.5 text-xs font-semibold bg-[var(--brand-primary,#0F2A4A)] text-white rounded hover:opacity-90 disabled:opacity-50"
                              >
                                {savingLeaveId === lv.id ? 'Menyimpan...' : 'Catat Jam Kembali'}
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
                              disabled={savingLeaveId === lv.id}
                              onClick={() => handleLeaveDecision(lv.id, 'Ditolak', rejectReason)}
                              className="px-3 py-1.5 text-xs font-semibold bg-red-700 text-white rounded disabled:opacity-50"
                            >
                              {savingLeaveId === lv.id ? 'Menyimpan...' : 'Konfirmasi Tolak'}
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
                      className="w-full py-2 px-4 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md"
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
                  <Megaphone className="w-5 h-5 text-[var(--brand-primary,#0F2A4A)]" aria-hidden="true" />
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
                    className="w-full py-2.5 px-4 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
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
                                  className="text-xs text-[var(--brand-primary,#0F2A4A)] font-medium hover:underline"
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
                                  disabled={savingGradeId === sub.id}
                                  onClick={() => handleGradeSubmission(sub.id)}
                                  className="px-3 py-1.5 text-xs font-semibold bg-[var(--brand-primary,#0F2A4A)] text-white rounded whitespace-nowrap hover:opacity-90 disabled:opacity-50"
                                >
                                  {savingGradeId === sub.id ? 'Menyimpan...' : 'Simpan Nilai'}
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
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[var(--brand-primary,#0F2A4A)] text-white rounded-md hover:opacity-90"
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
