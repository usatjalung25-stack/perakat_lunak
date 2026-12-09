import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  BookOpenCheck,
  CalendarCheck,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileUp,
  KeyRound,
  MapPin,
  Megaphone,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  Volume2,
} from 'lucide-react';
import {
  apiRequest,
  clearPretestDraft,
  downloadAuthenticatedUpload,
  readFileAsBase64,
  readPretestDraft,
  readStoredTab,
  writePretestDraft,
  writeStoredTab,
} from '../api/client.ts';
import {
  checkSchoolRadius,
  computePretestRemainingSeconds,
  formatLocalYmd,
  formatTimerSeconds,
  parseQrPayload,
} from '../shared/domain.ts';
import type {
  AnnouncementItem,
  AttendanceRecord,
  LearningTask,
  LeaveRequest,
  NotificationItem,
  PublicUser,
  ScheduleItem,
  SchoolGeofenceSettings,
  TaskSubmission,
} from '../shared/types.ts';
import {
  startLoudAlarmSiren,
  stopLoudAlarmSiren,
  unlockAlarmAudio,
} from '../utils/alarmSound.ts';
import { PasswordInput, PortalShell, StatusTag, type NavItem } from './AcademicLogo.tsx';
import { StudentQrScanner } from './StudentQrScanner.tsx';

const ALLOWED_LEAVE_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.webp'];
const ALLOWED_TASK_EXTENSIONS = [
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.txt',
  '.zip',
];

interface StudentSchedule extends ScheduleItem {
  teacherName: string;
}

interface StudentTask extends LearningTask {
  mySubmission: TaskSubmission | null;
}

interface StudentDashboardData {
  student: { nis: string; classId: string; className: string };
  settings: SchoolGeofenceSettings;
  schedules: StudentSchedule[];
  activeQrScheduleIds: string[];
  attendances: AttendanceRecord[];
  summary: {
    hadir: number;
    izin: number;
    sakit: number;
    alpa: number;
    total: number;
    attendanceRate: number;
  };
  leaves: LeaveRequest[];
  tasks: StudentTask[];
  announcements: AnnouncementItem[];
  notifications: NotificationItem[];
}

interface StudentWorkspaceProps {
  user: PublicUser;
  onLogout: () => void;
}

const STUDENT_TABS = ['presensi', 'informasi', 'izin', 'tugas', 'sandi'] as const;

export function StudentWorkspace({ user, onLogout }: StudentWorkspaceProps) {
  const [activeTab, setActiveTabState] = useState(() => readStoredTab(user.id, STUDENT_TABS, 'presensi'));
  const setActiveTab = (tab: string) => {
    setActiveTabState(tab);
    writeStoredTab(user.id, tab);
  };
  const [data, setData] = useState<StudentDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Geolocation + Teacher QR/Sandi state for attendance check-in
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [latInput, setLatInput] = useState('');
  const [lonInput, setLonInput] = useState('');
  const [gpsStatus, setGpsStatus] = useState<{
    accuracy?: number;
    errorHint?: string;
    updatedAt?: string;
  } | null>(null);
  const [qrOrCode, setQrOrCode] = useState('');
  const [checkingIn, setCheckingIn] = useState(false);
  const [watchingGps, setWatchingGps] = useState(false);
  const gpsWatchIdRef = useRef<number | null>(null);

  // Leave request form state
  const [leaveCategory, setLeaveCategory] = useState<'Izin Keluar' | 'Sakit' | 'Keperluan'>('Izin Keluar');
  const [leaveDate, setLeaveDate] = useState(formatLocalYmd());
  const [leaveDays, setLeaveDays] = useState(1);
  const [leaveReason, setLeaveReason] = useState('');
  const [leaveExitTime, setLeaveExitTime] = useState('10:00');
  const [leaveFile, setLeaveFile] = useState<{ name: string; base64: string } | null>(null);
  const [leaveFileProgress, setLeaveFileProgress] = useState<number | null>(null);
  const [submittingLeave, setSubmittingLeave] = useState(false);

  // Task / Pretest + Timer + App-Exit Alarm state
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [pretestAnswers, setPretestAnswers] = useState<Record<string, number[]>>({});
  const [startedAtMap, setStartedAtMap] = useState<Record<string, number>>({});
  const [remainingSecsMap, setRemainingSecsMap] = useState<Record<string, number>>({});
  const [violationsMap, setViolationsMap] = useState<Record<string, string[]>>({});
  const [alarmBanner, setAlarmBanner] = useState<{
    taskId: string;
    taskTitle: string;
    count: number;
    lastReason: string;
  } | null>(null);
  const [taskFile, setTaskFile] = useState<{ name: string; base64: string } | null>(null);
  const [taskFileProgress, setTaskFileProgress] = useState<number | null>(null);
  const [taskNote, setTaskNote] = useState('');
  const [submittingTask, setSubmittingTask] = useState(false);

  // Refs to ensure timers & blur listeners always access freshest answers/violations without stale closures
  const answersRef = useRef(pretestAnswers);
  answersRef.current = pretestAnswers;
  const violationsRef = useRef(violationsMap);
  violationsRef.current = violationsMap;
  const startedAtRef = useRef(startedAtMap);
  startedAtRef.current = startedAtMap;
  const lastViolationTsRef = useRef<number>(0);
  const autoSubmittedRef = useRef<Set<string>>(new Set());

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  const loadData = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await apiRequest<StudentDashboardData>('/api/student/dashboard');
      setData(res);
      if (res.schedules.length > 0) {
        setSelectedScheduleId((prev) => prev || res.schedules[0]!.id);
      }
      setLatInput((prev) => prev || String(res.settings.latitude));
      setLonInput((prev) => prev || String(res.settings.longitude));

      // Hydrate auto-saved pretest drafts for active pretests
      const restoredAnswers: Record<string, number[]> = {};
      const restoredStarted: Record<string, number> = {};
      const restoredViolations: Record<string, string[]> = {};
      for (const task of res.tasks) {
        if (task.type !== 'pretest' || task.mySubmission) {
          clearPretestDraft(user.id, task.id);
          continue;
        }
        const draft = readPretestDraft(user.id, task.id);
        if (draft) {
          if (draft.answers.length > 0) restoredAnswers[task.id] = draft.answers;
          if (draft.startedAtMs) restoredStarted[task.id] = draft.startedAtMs;
          if (draft.violationLog.length > 0) restoredViolations[task.id] = draft.violationLog;
        }
      }
      if (Object.keys(restoredAnswers).length > 0) {
        setPretestAnswers((prev) => ({ ...restoredAnswers, ...prev }));
      }
      if (Object.keys(restoredStarted).length > 0) {
        setStartedAtMap((prev) => ({ ...restoredStarted, ...prev }));
      }
      if (Object.keys(restoredViolations).length > 0) {
        setViolationsMap((prev) => ({ ...restoredViolations, ...prev }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat portal mahasiswa/siswa.';
      setLoadError(msg);
      setFeedback({ type: 'err', text: msg });
    } finally {
      setLoading(false);
    }
  }, [user.id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function getGpsErrorMessage(err: GeolocationPositionError): string {
    if (err.code === 1) {
      return 'Izin lokasi ditolak oleh peramban. Buka ikon gembok di bilah alamat, izinkan akses Lokasi (Location), lalu tekan Coba lagi GPS.';
    }
    if (err.code === 2) {
      return 'GPS perangkat sedang mati atau sinyal lokasi tidak tersedia. Aktifkan Layanan Lokasi (GPS) pada perangkat Anda, lalu coba lagi.';
    }
    if (err.code === 3) {
      return 'Waktu deteksi GPS habis karena sinyal lemah. Pindah ke ruang terbuka atau dekat jendela, lalu tekan Coba lagi GPS.';
    }
    return 'Gagal membaca posisi GPS perangkat. Pastikan GPS aktif dan coba lagi.';
  }

  // Realtime GPS watch toggle for student position
  useEffect(() => {
    if (!watchingGps) {
      if (gpsWatchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(gpsWatchIdRef.current);
        gpsWatchIdRef.current = null;
      }
      return;
    }
    if (!navigator.geolocation) {
      const msg = 'Peramban tidak mendukung pelacakan GPS realtime.';
      setGpsStatus({ errorHint: msg });
      setFeedback({ type: 'err', text: msg });
      setWatchingGps(false);
      return;
    }
    gpsWatchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        setLatInput(pos.coords.latitude.toFixed(6));
        setLonInput(pos.coords.longitude.toFixed(6));
        const acc = Math.round(pos.coords.accuracy);
        setGpsStatus({
          accuracy: acc,
          errorHint:
            acc > 100
              ? `Akurasi GPS saat ini ±${acc} m (kurang akurat). Pindah ke area terbuka lalu deteksi ulang GPS.`
              : undefined,
          updatedAt: new Date().toLocaleTimeString('id-ID'),
        });
      },
      (err) => {
        const msg = getGpsErrorMessage(err);
        setGpsStatus({ errorHint: msg });
        setFeedback({ type: 'err', text: msg });
        setWatchingGps(false);
      },
      { enableHighAccuracy: true, maximumAge: 4000, timeout: 10000 },
    );
    return () => {
      if (gpsWatchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(gpsWatchIdRef.current);
        gpsWatchIdRef.current = null;
      }
    };
  }, [watchingGps]);

  function handleDetectGps() {
    if (!navigator.geolocation) {
      const msg = 'Peramban tidak mendukung deteksi GPS otomatis.';
      setGpsStatus({ errorHint: msg });
      setFeedback({ type: 'err', text: msg });
      return;
    }
    setFeedback(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatInput(pos.coords.latitude.toFixed(6));
        setLonInput(pos.coords.longitude.toFixed(6));
        const acc = Math.round(pos.coords.accuracy);
        const lowAccHint =
          acc > 100
            ? `Akurasi GPS ±${acc} m masih rendah. Pindah ke area terbuka dan tekan Coba lagi GPS bila jarak belum sesuai.`
            : undefined;
        setGpsStatus({
          accuracy: acc,
          errorHint: lowAccHint,
          updatedAt: new Date().toLocaleTimeString('id-ID'),
        });
        setFeedback({
          type: lowAccHint ? 'err' : 'ok',
          text:
            lowAccHint ??
            `Koordinat lokasi GPS berhasil diperbarui (akurasi ±${acc} m).`,
        });
      },
      (err) => {
        const msg = getGpsErrorMessage(err);
        setGpsStatus({ errorHint: msg });
        setFeedback({ type: 'err', text: msg });
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function handleCheckin(e: React.FormEvent) {
    e.preventDefault();
    if (checkingIn) return;
    if (blockedOutOfRadius && liveRadiusCheck) {
      setFeedback({
        type: 'err',
        text: `Presensi ditolak: lokasi Anda berjarak ${liveRadiusCheck.distanceMeters} m dari sekolah (batas radius ${liveRadiusCheck.maxRadiusMeters} m).`,
      });
      return;
    }
    if (!selectedScheduleId) {
      setFeedback({ type: 'err', text: 'Pilih mata pelajaran terlebih dahulu.' });
      return;
    }
    if (!qrOrCode.trim()) {
      setFeedback({
        type: 'err',
        text: 'Wajib memindai QR Code atau memasukkan Sandi / Kode Acak dari Guru terlebih dahulu.',
      });
      return;
    }
    setCheckingIn(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        distanceMeters: number;
        method: 'qr' | 'sandi';
        isLate?: boolean;
        lateMinutes?: number;
        serverTime?: string;
      }>('/api/student/attendance/checkin', {
        method: 'POST',
        body: JSON.stringify({
          scheduleId: selectedScheduleId,
          latitude: Number(latInput),
          longitude: Number(lonInput),
          qrOrCode: qrOrCode.trim(),
        }),
      });
      setQrOrCode('');
      setFeedback({
        type: 'ok',
        text: res.isLate
          ? `Presensi dicatat via ${res.method === 'qr' ? 'Scan QR Guru' : 'Sandi Guru'} dengan status TERLAMBAT ${res.lateMinutes ?? 0} menit (pukul ${res.serverTime ?? '-'}, jarak ${res.distanceMeters} m).`
          : `Presensi berhasil dicatat via ${res.method === 'qr' ? 'Scan QR Guru' : 'Sandi / Kode Acak Guru'} (pukul ${res.serverTime ?? '-'}, jarak ${res.distanceMeters} m).`,
      });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mencatat presensi.',
      });
    } finally {
      setCheckingIn(false);
    }
  }

  async function handleLeaveFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setLeaveFile(null);
      setLeaveFileProgress(null);
      return;
    }
    setLeaveFileProgress(5);
    setFeedback(null);
    try {
      const loaded = await readFileAsBase64(file, 2 * 1024 * 1024, {
        allowedExtensions: ALLOWED_LEAVE_EXTENSIONS,
        onProgress: (pct) => setLeaveFileProgress(pct),
      });
      setLeaveFile(loaded);
      setLeaveFileProgress(100);
    } catch (err) {
      setLeaveFile(null);
      setLeaveFileProgress(null);
      e.target.value = '';
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal membaca lampiran.',
      });
    }
  }

  async function handleLeaveSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submittingLeave) return;
    setSubmittingLeave(true);
    setFeedback(null);
    try {
      await apiRequest('/api/student/leaves', {
        method: 'POST',
        body: JSON.stringify({
          category: leaveCategory,
          date: leaveDate,
          durationDays: Number(leaveDays),
          reason: leaveReason,
          exitTime: leaveCategory === 'Izin Keluar' ? leaveExitTime : undefined,
          attachmentName: leaveFile?.name,
          attachmentBase64: leaveFile?.base64,
        }),
      });
      setLeaveReason('');
      setLeaveFile(null);
      setLeaveFileProgress(null);
      setFeedback({ type: 'ok', text: 'Pengajuan izin berhasil dikirim ke petugas sekolah.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengirim pengajuan izin.',
      });
    } finally {
      setSubmittingLeave(false);
    }
  }

  async function handleTaskFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setTaskFile(null);
      setTaskFileProgress(null);
      return;
    }
    setTaskFileProgress(5);
    setFeedback(null);
    try {
      const loaded = await readFileAsBase64(file, 2 * 1024 * 1024, {
        allowedExtensions: ALLOWED_TASK_EXTENSIONS,
        onProgress: (pct) => setTaskFileProgress(pct),
      });
      setTaskFile(loaded);
      setTaskFileProgress(100);
    } catch (err) {
      setTaskFile(null);
      setTaskFileProgress(null);
      e.target.value = '';
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal membaca berkas tugas.',
      });
    }
  }

  const submitPretestPayload = useCallback(
    async (task: StudentTask, allowUnanswered: boolean) => {
      if (submittingTask) return;
      const qLen = task.questions?.length ?? 0;
      const rawAnswers = answersRef.current[task.id] ?? [];
      const normalizedAnswers = Array.from({ length: qLen }, (_, idx) => {
        const val = rawAnswers[idx];
        return typeof val === 'number' && val >= 0 ? val : -1;
      });

      if (!allowUnanswered && normalizedAnswers.some((v) => v < 0)) {
        setFeedback({ type: 'err', text: 'Mohon jawab semua soal Pre-test sebelum mengumpulkan.' });
        return;
      }

      const violationLog = violationsRef.current[task.id] ?? [];
      const startedMs = startedAtRef.current[task.id];
      const elapsedSeconds = startedMs ? Math.max(0, Math.round((Date.now() - startedMs) / 1000)) : undefined;

      setSubmittingTask(true);
      setFeedback(null);
      try {
        const res = await apiRequest<{ graded: { score: number; correctCount: number; totalQuestions: number } }>(
          `/api/student/tasks/${task.id}/submit`,
          {
            method: 'POST',
            body: JSON.stringify({
              answers: normalizedAnswers,
              violationCount: violationLog.length,
              violationLog,
              elapsedSeconds,
            }),
          },
        );
        clearPretestDraft(user.id, task.id);
        stopLoudAlarmSiren();
        setAlarmBanner(null);
        setFeedback({
          type: 'ok',
          text: `${
            allowUnanswered ? 'Waktu pengerjaan habis! Pre-test otomatis dikumpulkan.' : 'Pre-test selesai!'
          } Skor Anda: ${res.graded.score} (${res.graded.correctCount}/${res.graded.totalQuestions} benar).`,
        });
        await loadData();
      } catch (err) {
        setFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : 'Gagal mengirim jawaban Pre-test.',
        });
      } finally {
        setSubmittingTask(false);
      }
    },
    [loadData, submittingTask, user.id],
  );

  // Identify active running timed Pre-test
  const runningPretestTask =
    activeTab === 'tugas' && activeTaskId && data
      ? data.tasks.find(
          (t) =>
            t.id === activeTaskId &&
            t.type === 'pretest' &&
            !t.mySubmission &&
            Boolean(startedAtMap[t.id]),
        ) ?? null
      : null;

  // Countdown timer interval for active Pre-test
  useEffect(() => {
    if (!runningPretestTask) return;
    const taskId = runningPretestTask.id;
    const durationMin = runningPretestTask.durationMinutes ?? 15;
    const startedMs = startedAtMap[taskId] ?? Date.now();

    const tick = () => {
      const rem = computePretestRemainingSeconds(startedMs, durationMin, Date.now());
      setRemainingSecsMap((prev) => ({ ...prev, [taskId]: rem }));
      if (rem <= 0 && !autoSubmittedRef.current.has(taskId)) {
        autoSubmittedRef.current.add(taskId);
        void submitPretestPayload(runningPretestTask, true);
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [runningPretestTask, startedAtMap, submitPretestPayload]);

  // App-exit / tab-switch detection with loud siren alarm during active Pre-test
  useEffect(() => {
    if (!runningPretestTask) return;
    const taskId = runningPretestTask.id;
    const taskTitle = runningPretestTask.title;

    const triggerViolation = (reason: string) => {
      const now = Date.now();
      if (now - lastViolationTsRef.current < 1200) return;
      lastViolationTsRef.current = now;

      startLoudAlarmSiren(5500);
      const stamp = `${new Date(now).toLocaleTimeString('id-ID')} — ${reason}`;
      const nextLog = [...(violationsRef.current[taskId] ?? []), stamp];
      setViolationsMap((prev) => ({
        ...prev,
        [taskId]: nextLog,
      }));
      writePretestDraft(user.id, taskId, {
        answers: answersRef.current[taskId] ?? [],
        startedAtMs: startedAtRef.current[taskId] ?? now,
        violationCount: nextLog.length,
        violationLog: nextLog,
        updatedAtIso: new Date(now).toISOString(),
      });
      setAlarmBanner({
        taskId,
        taskTitle,
        count: nextLog.length,
        lastReason: reason,
      });
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        triggerViolation('Berpindah tab atau menutup layar aplikasi');
      }
    };
    const handleWindowBlur = () => {
      triggerViolation('Keluar dari jendela aplikasi ujian');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      stopLoudAlarmSiren();
    };
  }, [runningPretestTask, user.id]);

  function handleStartPretest(task: StudentTask) {
    unlockAlarmAudio();
    const existingDraft = readPretestDraft(user.id, task.id);
    const now = existingDraft?.startedAtMs ?? Date.now();
    setStartedAtMap((prev) => ({ ...prev, [task.id]: now }));
    const initialAnswers = existingDraft?.answers ?? answersRef.current[task.id] ?? [];
    const initialViolations = existingDraft?.violationLog ?? violationsRef.current[task.id] ?? [];
    writePretestDraft(user.id, task.id, {
      answers: initialAnswers,
      startedAtMs: now,
      violationCount: initialViolations.length,
      violationLog: initialViolations,
      updatedAtIso: new Date(now).toISOString(),
    });
    setRemainingSecsMap((prev) => ({
      ...prev,
      [task.id]: computePretestRemainingSeconds(now, task.durationMinutes ?? 15, Date.now()),
    }));
    setActiveTaskId(task.id);
    setFeedback(null);
  }

  async function handleSubmitAssignment(task: StudentTask, e: React.FormEvent) {
    e.preventDefault();
    if (submittingTask) return;
    if (task.type === 'pretest') {
      await submitPretestPayload(task, false);
      return;
    }

    setSubmittingTask(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/student/tasks/${task.id}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          fileName: taskFile?.name,
          fileBase64: taskFile?.base64,
          note: taskNote,
        }),
      });
      setTaskFile(null);
      setTaskFileProgress(null);
      setTaskNote('');
      setActiveTaskId(null);
      setFeedback({ type: 'ok', text: 'Tugas berhasil diunggah dan dikumpulkan.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengirim tugas.',
      });
    } finally {
      setSubmittingTask(false);
    }
  }

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (savingPassword) return;
    setFeedback(null);
    if (newPassword.trim().length < 6) {
      setFeedback({ type: 'err', text: 'Kata sandi baru minimal 6 karakter.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFeedback({ type: 'err', text: 'Konfirmasi kata sandi baru tidak sama.' });
      return;
    }
    setSavingPassword(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword: newPassword.trim(),
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setFeedback({ type: 'ok', text: 'Kata sandi login berhasil diperbarui.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memperbarui kata sandi.',
      });
    } finally {
      setSavingPassword(false);
    }
  }

  const pendingTasksCount =
    data?.tasks.filter((t) => !t.mySubmission).length ?? 0;

  const navItems: NavItem[] = [
    { id: 'presensi', label: 'Presensi & Jadwal', icon: <CalendarCheck className="w-4 h-4" /> },
    {
      id: 'informasi',
      label: 'Informasi Guru',
      icon: <Megaphone className="w-4 h-4" />,
      badgeCount: data?.announcements?.length,
    },
    { id: 'izin', label: 'Perizinan Saya', icon: <ClipboardList className="w-4 h-4" /> },
    {
      id: 'tugas',
      label: 'Pre-test & Tugas',
      icon: <BookOpenCheck className="w-4 h-4" />,
      badgeCount: pendingTasksCount,
    },
    { id: 'sandi', label: 'Ubah Kata Sandi', icon: <KeyRound className="w-4 h-4" /> },
  ];

  const parsedLat = Number(latInput);
  const parsedLon = Number(lonInput);
  const liveRadiusCheck =
    data && Number.isFinite(parsedLat) && Number.isFinite(parsedLon)
      ? (() => {
          try {
            return checkSchoolRadius(parsedLat, parsedLon, data.settings);
          } catch {
            return null;
          }
        })()
      : null;

  const blockedOutOfRadius = Boolean(
    data?.settings.strictGeofence && liveRadiusCheck && !liveRadiusCheck.withinRadius,
  );

  const activeLeavesCount =
    data?.leaves.filter((l) => l.status === 'Menunggu' || l.status === 'Disetujui').length ?? 0;

  return (
    <PortalShell
      user={user}
      schoolName={data?.settings.schoolName ?? 'Portal Sekolah'}
      academicTerm={data?.settings.academicTerm ?? 'Semester Gasal 2026/2027'}
      roleTitle="Portal Siswa / Mahasiswa"
      navItems={navItems}
      activeTab={activeTab}
      onSelectTab={(tab) => {
        setActiveTab(tab);
        setFeedback(null);
      }}
      onLogout={onLogout}
    >
      {feedback && (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`mb-5 p-3.5 rounded-md border text-sm flex flex-wrap items-center justify-between gap-3 ${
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
          Memuat data akademik siswa...
        </div>
      ) : !data ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-3">
          <div className="text-sm font-semibold text-red-800">
            {loadError || 'Gagal memuat data portal siswa.'}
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
          {activeTab === 'presensi' && (
            <div className="space-y-6">
              {/* Classroom Header Banner */}
              <div className="relative rounded-lg overflow-hidden border border-slate-200 bg-slate-900">
                <img
                  src="/src/assets/images/academic_classroom_banner_1796636305887.jpg"
                  alt="Suasana Ruang Kelas Akademik"
                  referrerPolicy="no-referrer"
                  className="w-full h-44 object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-transparent p-5 flex flex-col justify-end">
                  <div className="text-xs text-amber-300 font-medium">
                    NISN {data.student.nis} · Kelas {data.student.className}
                  </div>
                  <h1 className="font-display font-bold text-xl sm:text-2xl text-white">
                    Selamat Datang, {user.name}
                  </h1>
                </div>
              </div>

              {/* 4-column Summary Strip (D.3: Kehadiran, Tugas Belum Dikumpulkan, Izin Aktif, Alpa) */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs font-medium text-slate-600">Kehadiran</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-emerald-700">
                    {data.summary.attendanceRate}%
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {data.summary.hadir} hadir dari {data.summary.total} pertemuan
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs font-medium text-slate-600">Tugas Belum Dikumpulkan</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-[var(--brand-primary,#0F2A4A)]">
                    {pendingTasksCount}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Dari {data.tasks.length} pre-test &amp; tugas aktif
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs font-medium text-slate-600">Izin Aktif</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-amber-700">
                    {activeLeavesCount}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Menunggu / Disetujui ({data.summary.izin + data.summary.sakit} hari tercatat)
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs font-medium text-slate-600">Alpa</div>
                  <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-red-700">
                    {data.summary.alpa}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {data.summary.alpa >= 3 ? 'Perlu perhatian BK' : 'Batas aman (<3 Alpa)'}
                  </div>
                </div>
              </div>

              {/* Highlighted Teacher Announcements */}
              {data.announcements && data.announcements.length > 0 && (
                <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Megaphone className="w-4 h-4 text-[var(--brand-primary,#0F2A4A)]" aria-hidden="true" />
                      <h2 className="font-display font-semibold text-sm text-slate-900">
                        Informasi Terbaru dari Guru ({data.announcements.length})
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('informasi')}
                      className="text-xs font-semibold text-[var(--brand-primary,#0F2A4A)] hover:underline"
                    >
                      Lihat Semua Informasi
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {data.announcements.slice(0, 2).map((ann) => (
                      <div key={ann.id} className="p-3.5 rounded-md bg-slate-50 border border-slate-200 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <StatusTag status={ann.category} />
                          <span className="text-slate-600 font-mono">
                            {new Date(ann.createdAt).toLocaleDateString('id-ID')}
                          </span>
                        </div>
                        <div className="font-semibold text-xs text-slate-900">{ann.title}</div>
                        <p className="text-xs text-slate-600 line-clamp-2">{ann.content}</p>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Self Check-in within School Radius */}
              <section className="bg-white border border-slate-200 rounded-lg p-6">
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 mb-5 border-b border-slate-200">
                  <div>
                    <h2 className="font-display font-semibold text-base text-slate-900">
                      Presensi Mandiri Lingkungan Sekolah
                    </h2>
                    <p className="text-xs text-slate-600 mt-1">
                      Batas jarak sekolah diatur Admin: maksimal{' '}
                      <strong className="font-mono tabular-nums text-slate-900">
                        {data.settings.radiusMeters} m
                      </strong>{' '}
                      dari titik koordinat ({data.settings.latitude}, {data.settings.longitude})
                    </p>
                  </div>
                  {liveRadiusCheck && (
                    <StatusTag
                      status={
                        liveRadiusCheck.withinRadius
                          ? `Dalam Radius (${liveRadiusCheck.distanceMeters} m)`
                          : `Di Luar Radius (${liveRadiusCheck.distanceMeters} m)`
                      }
                    />
                  )}
                </div>

                {/* Live Distance Info Strip */}
                {liveRadiusCheck && (
                  <div className="mb-4 p-4 rounded-lg border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-700">Jarak Lokasi Anda ke Sekolah</div>
                      <div className="text-lg font-display font-bold font-mono tabular-nums text-slate-900">
                        {liveRadiusCheck.distanceMeters} meter{' '}
                        <span className="text-xs font-normal text-slate-600">
                          / batas radius {liveRadiusCheck.maxRadiusMeters} m
                          {typeof gpsStatus?.accuracy === 'number'
                            ? ` · akurasi GPS ±${gpsStatus.accuracy} m`
                            : ''}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleDetectGps}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 rounded-md"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Perbarui GPS</span>
                    </button>
                  </div>
                )}

                {gpsStatus?.errorHint && (
                  <div
                    role="alert"
                    className="mb-4 p-3.5 rounded-md bg-amber-50 border border-amber-300 text-amber-950 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{gpsStatus.errorHint}</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleDetectGps}
                      className="px-3 py-1.5 bg-white border border-amber-300 rounded font-semibold text-amber-900 hover:bg-amber-100 shrink-0"
                    >
                      Coba lagi GPS
                    </button>
                  </div>
                )}

                {blockedOutOfRadius && liveRadiusCheck && (
                  <div
                    role="alert"
                    className="mb-4 p-4 rounded-md bg-red-50 border border-red-300 text-red-900 flex items-start gap-3"
                  >
                    <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="text-xs space-y-1">
                      <div className="font-bold text-sm">
                        Akses Presensi Diblokir: Anda Berada di Luar Jangkauan Sekolah
                      </div>
                      <p>
                        Jarak lokasi Anda saat ini{' '}
                        <strong className="font-mono">{liveRadiusCheck.distanceMeters} meter</strong> melebihi batas radius sekolah{' '}
                        <strong className="font-mono">{liveRadiusCheck.maxRadiusMeters} meter</strong>. Silakan mendekat ke lingkungan sekolah agar dapat melakukan presensi.
                      </p>
                    </div>
                  </div>
                )}

                <form onSubmit={handleCheckin} className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                    <div className="md:col-span-5">
                      <label
                        htmlFor="checkin-schedule"
                        className="block text-xs font-semibold text-slate-700 mb-1.5"
                      >
                        Pilih Mata Pelajaran / Jadwal
                      </label>
                      <select
                        id="checkin-schedule"
                        value={selectedScheduleId}
                        onChange={(e) => setSelectedScheduleId(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {data.schedules.map((sc) => {
                          const hasQr = data.activeQrScheduleIds?.includes(sc.id);
                          return (
                            <option key={sc.id} value={sc.id}>
                              {sc.subject} ({sc.dayOfWeek}, {sc.timeSlot}){hasQr ? ' · QR Aktif' : ''}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="md:col-span-2">
                      <label htmlFor="checkin-lat" className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Lintang (Lat)
                      </label>
                      <input
                        id="checkin-lat"
                        type="number"
                        step="0.000001"
                        value={latInput}
                        onChange={(e) => setLatInput(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                      />
                    </div>

                    <div className="md:col-span-2">
                      <label htmlFor="checkin-lon" className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Bujur (Lon)
                      </label>
                      <input
                        id="checkin-lon"
                        type="number"
                        step="0.000001"
                        value={lonInput}
                        onChange={(e) => setLonInput(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                      />
                    </div>

                    <div className="md:col-span-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleDetectGps}
                        title="Deteksi GPS Perangkat"
                        className="px-3 py-2 text-xs font-semibold border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <MapPin className="w-4 h-4 inline mr-1" aria-hidden="true" />
                        Deteksi GPS
                      </button>
                      <button
                        type="button"
                        onClick={() => setWatchingGps((v) => !v)}
                        title="Pantau Lokasi GPS Realtime"
                        className={`px-3 py-2 text-xs font-semibold border rounded-md whitespace-nowrap ${
                          watchingGps
                            ? 'bg-emerald-600 text-white border-emerald-700'
                            : 'border-slate-300 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <Radio className="w-3.5 h-3.5 inline mr-1" aria-hidden="true" />
                        {watchingGps ? 'Realtime Aktif' : 'GPS Realtime'}
                      </button>
                    </div>
                  </div>

                  <StudentQrScanner
                    value={qrOrCode}
                    onChange={setQrOrCode}
                    onScanSuccess={(decoded) => {
                      const parsed = parseQrPayload(decoded);
                      if (parsed?.scheduleId) {
                        setSelectedScheduleId(parsed.scheduleId);
                      }
                    }}
                  />

                  <button
                    type="submit"
                    disabled={checkingIn || blockedOutOfRadius}
                    className="w-full inline-flex items-center justify-center gap-2.5 px-6 py-3.5 text-base font-bold bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white rounded-lg shadow-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <CalendarCheck className="w-5 h-5" aria-hidden="true" />
                    <span>
                      {checkingIn
                        ? 'Mencatat Presensi...'
                        : liveRadiusCheck
                          ? `Presensi Sekarang · Jarak ${liveRadiusCheck.distanceMeters} m`
                          : 'Presensi Sekarang'}
                    </span>
                  </button>
                </form>
              </section>

              {/* Attendance History Table */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Riwayat Catatan Kehadiran Saya
                  </h2>
                  <span className="text-xs text-slate-600 font-mono tabular-nums">
                    {data.attendances.length} catatan
                  </span>
                </div>

                {data.attendances.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Belum ada riwayat presensi.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-6 py-3 font-semibold">Tanggal</th>
                          <th className="px-6 py-3 font-semibold">Mata Pelajaran</th>
                          <th className="px-6 py-3 font-semibold">Status</th>
                          <th className="px-6 py-3 font-semibold">Jarak / Keterangan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {data.attendances.map((att) => {
                          const sch = data.schedules.find((s) => s.id === att.scheduleId);
                          const displayStatus =
                            att.lateMinutes && att.lateMinutes > 0 ? 'Terlambat' : att.status;
                          return (
                            <tr key={att.id} className="hover:bg-slate-50">
                              <td className="px-6 py-3 font-mono tabular-nums text-slate-700">{att.date}</td>
                              <td className="px-6 py-3 font-medium text-slate-900">
                                {sch?.subject ?? att.scheduleId}
                              </td>
                              <td className="px-6 py-3">
                                <StatusTag status={displayStatus} />
                              </td>
                              <td className="px-6 py-3 text-xs text-slate-600">
                                {typeof att.distanceMeters === 'number'
                                  ? `${att.distanceMeters} m dari sekolah${att.lateMinutes ? ` · terlambat ${att.lateMinutes} mnt` : ''}`
                                  : att.note || 'Dicatat guru kelas'}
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

          {activeTab === 'informasi' && (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-lg p-6">
                <div className="flex items-center gap-2">
                  <Megaphone className="w-5 h-5 text-[var(--brand-primary,#0F2A4A)]" aria-hidden="true" />
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Informasi &amp; Pengumuman dari Guru
                  </h2>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Pengumuman terbaru untuk kelas {data.student.className} dan informasi umum sekolah.
                </p>
              </div>

              {!data.announcements || data.announcements.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
                  Belum ada pengumuman dari guru saat ini.
                </div>
              ) : (
                <div className="space-y-3">
                  {data.announcements.map((ann) => (
                    <article key={ann.id} className="bg-white border border-slate-200 rounded-lg p-6 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <StatusTag status={ann.category} />
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                            {ann.classId === 'ALL' ? 'Semua Kelas' : data.student.className}
                          </span>
                        </div>
                        <span className="text-xs text-slate-500 font-mono">
                          {new Date(ann.createdAt).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <h3 className="font-display font-semibold text-base text-slate-900">{ann.title}</h3>
                      <p className="text-sm text-slate-700 whitespace-pre-line">{ann.content}</p>
                      <div className="text-xs text-slate-500">Diterbitkan oleh: {ann.authorName}</div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'izin' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6">
                <h2 className="font-display font-semibold text-base text-slate-900 mb-1">
                  Ajukan Perizinan Siswa
                </h2>
                <p className="text-xs text-slate-500 mb-5">
                  Ajukan izin keluar pada jam pelajaran atau izin tidak masuk (sakit &gt; 2 hari wajib lampirkan surat dokter).
                </p>

                <form onSubmit={handleLeaveSubmit} className="space-y-4">
                  <div>
                    <label htmlFor="stu-leave-cat" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Jenis Izin
                    </label>
                    <select
                      id="stu-leave-cat"
                      value={leaveCategory}
                      onChange={(e) =>
                        setLeaveCategory(e.target.value as 'Izin Keluar' | 'Sakit' | 'Keperluan')
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="Izin Keluar">Izin Keluar (Jam Pelajaran)</option>
                      <option value="Sakit">Izin Sakit</option>
                      <option value="Keperluan">Izin Keperluan</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="stu-leave-date" className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Tanggal
                      </label>
                      <input
                        id="stu-leave-date"
                        type="date"
                        value={leaveDate}
                        onChange={(e) => setLeaveDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                        required
                      />
                    </div>
                    {leaveCategory === 'Izin Keluar' ? (
                      <div>
                        <label htmlFor="stu-leave-exit" className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Jam Keluar
                        </label>
                        <input
                          id="stu-leave-exit"
                          type="time"
                          value={leaveExitTime}
                          onChange={(e) => setLeaveExitTime(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                    ) : (
                      <div>
                        <label htmlFor="stu-leave-days" className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Durasi (Hari)
                        </label>
                        <input
                          id="stu-leave-days"
                          type="number"
                          min={1}
                          max={30}
                          value={leaveDays}
                          onChange={(e) => setLeaveDays(Number(e.target.value))}
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                          required
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <label htmlFor="stu-leave-reason" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Alasan Lengkap
                    </label>
                    <textarea
                      id="stu-leave-reason"
                      rows={3}
                      value={leaveReason}
                      onChange={(e) => setLeaveReason(e.target.value)}
                      placeholder="Tuliskan alasan izin dengan jelas..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      required
                    />
                  </div>

                  <div>
                    <label htmlFor="stu-leave-file" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Lampiran Bukti / Surat Dokter (PDF, PNG, JPG, WEBP — maks 2 MB)
                    </label>
                    <input
                      id="stu-leave-file"
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.webp"
                      onChange={handleLeaveFileChange}
                      className="w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-slate-300 file:bg-slate-50 file:text-xs file:font-medium"
                    />
                    {leaveFileProgress !== null && (
                      <div className="mt-2 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-600">
                          <span>{leaveFileProgress < 100 ? 'Memproses berkas...' : 'Berkas siap dikirim'}</span>
                          <span className="font-mono">{leaveFileProgress}%</span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[var(--brand-primary,#0F2A4A)] transition-all"
                            style={{ width: `${leaveFileProgress}%` }}
                          />
                        </div>
                      </div>
                    )}
                    {leaveFile && (
                      <div className="mt-1 text-xs text-emerald-700">Terlampir: {leaveFile.name}</div>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={submittingLeave}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md transition-colors disabled:opacity-60"
                  >
                    <Send className="w-4 h-4" aria-hidden="true" />
                    <span>{submittingLeave ? 'Mengirim...' : 'Kirim Pengajuan Izin'}</span>
                  </button>
                </form>
              </section>

              <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Riwayat &amp; Status Perizinan
                  </h2>
                </div>
                {data.leaves.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Belum ada pengajuan izin.</div>
                ) : (
                  <div className="divide-y divide-slate-200">
                    {data.leaves.map((lv) => (
                      <div key={lv.id} className="p-5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-semibold text-sm text-slate-900">
                            {lv.category} · <span className="font-mono tabular-nums">{lv.date}</span>
                            {lv.exitTime ? ` (Keluar ${lv.exitTime})` : ''}
                            {lv.returnTime ? ` · Kembali ${lv.returnTime}` : ''}
                          </div>
                          <StatusTag status={lv.status} />
                        </div>
                        <p className="text-sm text-slate-700">{lv.reason}</p>
                        {lv.decisionReason && (
                          <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-2.5">
                            Catatan Petugas ({lv.approverName ?? 'Guru'}): {lv.decisionReason}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'tugas' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-lg p-6">
                <h2 className="font-display font-semibold text-base text-slate-900">
                  Pre-test &amp; Pengumpulan Tugas Kelas {data.student.className}
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Pre-test dilengkapi timer hitung mundur &amp; deteksi keluar aplikasi otomatis (alarm berbunyi nyaring bila berpindah tab/aplikasi).
                </p>
              </div>

              {alarmBanner && (
                <div
                  role="alert"
                  data-alarm-active="true"
                  className="p-4 rounded-lg bg-red-600 text-white border-2 border-red-900 shadow-lg flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="flex items-start gap-3">
                    <BellRing className="w-6 h-6 shrink-0 mt-0.5 animate-bounce" aria-hidden="true" />
                    <div className="space-y-1">
                      <div className="font-bold text-sm">
                        PERINGATAN PENGAWAS PRE-TEST: TERDETEKSI KELUAR APLIKASI ({alarmBanner.count}x)
                      </div>
                      <p className="text-xs text-red-100">
                        {alarmBanner.lastReason} pada &ldquo;{alarmBanner.taskTitle}&rdquo;. Pelanggaran dicatat dan dilaporkan ke Guru!
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      stopLoudAlarmSiren();
                      setAlarmBanner(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-white text-red-800 text-xs font-bold hover:bg-red-50 shrink-0"
                  >
                    <Volume2 className="w-4 h-4" aria-hidden="true" />
                    <span>Matikan Alarm &amp; Lanjutkan</span>
                  </button>
                </div>
              )}

              {data.tasks.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
                  Belum ada Pre-test atau Tugas aktif saat ini.
                </div>
              ) : (
                <div className="space-y-4">
                  {data.tasks.map((task) => {
                    const sub = task.mySubmission;
                    const isOpen = activeTaskId === task.id;
                    const answers = pretestAnswers[task.id] ?? [];
                    const startedMs = startedAtMap[task.id];
                    const hasStartedPretest = Boolean(startedMs);
                    const durationMins = task.durationMinutes ?? 15;
                    const remainingSecs = remainingSecsMap[task.id] ?? durationMins * 60;
                    const violations = violationsMap[task.id] ?? [];

                    return (
                      <div key={task.id} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                        <div className="flex flex-wrap items-start justify-between gap-4">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span>
                                {task.type === 'pretest' ? 'Pre-test Daring' : 'Tugas Unggah Berkas'} ·{' '}
                                {task.subject} · Tenggat{' '}
                                <span className="font-mono tabular-nums">{task.deadline.replace('T', ' ')}</span>
                              </span>
                              {task.type === 'pretest' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-mono">
                                  <Clock className="w-3 h-3" aria-hidden="true" />
                                  Timer {durationMins} menit
                                </span>
                              )}
                            </div>
                            <h3 className="font-display font-semibold text-lg text-slate-900">
                              {task.title}
                            </h3>
                            <p className="text-sm text-slate-600 max-w-2xl">{task.description}</p>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            {sub ? (
                              <StatusTag
                                status={
                                  typeof sub.score === 'number'
                                    ? `Dinilai (${sub.score})`
                                    : sub.status
                                }
                              />
                            ) : (
                              <StatusTag status="Belum Dikerjakan" />
                            )}
                            <button
                              type="button"
                              onClick={() => setActiveTaskId(isOpen ? null : task.id)}
                              className="px-3.5 py-2 text-xs font-semibold bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white rounded-md transition-colors whitespace-nowrap"
                            >
                              {isOpen
                                ? 'Tutup'
                                : task.type === 'pretest'
                                ? sub
                                  ? 'Lihat Hasil'
                                  : 'Buka Pre-test'
                                : sub
                                ? 'Perbarui Unggahan'
                                : 'Upload Tugas'}
                            </button>
                          </div>
                        </div>

                        {sub && (
                          <div className="p-3.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span>
                                <strong>Status Pengumpulan:</strong> {sub.status} ·{' '}
                                <span className="font-mono tabular-nums">
                                  {new Date(sub.submittedAt).toLocaleString('id-ID')}
                                </span>
                              </span>
                              {sub.fileName && <span>· Berkas: {sub.fileName}</span>}
                              {sub.teacherFeedback && <span>· Umpan Balik: {sub.teacherFeedback}</span>}
                              {(sub.violationCount ?? 0) > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 font-semibold">
                                  <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                                  Terdeteksi keluar aplikasi {sub.violationCount}x
                                </span>
                              )}
                            </div>
                            {sub.filePath && sub.fileName && (
                              <button
                                type="button"
                                onClick={() => downloadAuthenticatedUpload(sub.filePath!, sub.fileName!)}
                                className="text-[var(--brand-primary,#0F2A4A)] font-medium hover:underline"
                              >
                                Unduh Berkas Saya
                              </button>
                            )}
                          </div>
                        )}

                        {isOpen && (
                          <div className="pt-4 border-t border-slate-200 space-y-4">
                            {task.type === 'pretest' && !sub && !hasStartedPretest ? (
                              <div className="p-5 rounded-lg bg-amber-50 border border-amber-200 space-y-3">
                                <div className="flex items-start gap-3">
                                  <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                                  <div className="space-y-1 text-xs text-amber-950">
                                    <div className="font-bold text-sm">
                                      Peraturan Pre-test Daring (Timer {durationMins} Menit)
                                    </div>
                                    <ul className="list-disc pl-4 space-y-1">
                                      <li>Waktu hitung mundur dimulai saat Anda menekan tombol mulai dan akan mengumpulkan jawaban otomatis saat waktu habis.</li>
                                      <li>Jangan berpindah tab, meminimalkan peramban, atau keluar aplikasi: sistem memicu alarm suara nyaring dan mencatat pelanggaran ke Guru.</li>
                                    </ul>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleStartPretest(task)}
                                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-xs font-semibold rounded-md"
                                >
                                  <Clock className="w-4 h-4" aria-hidden="true" />
                                  <span>Mulai Kerjakan Pre-test ({durationMins} Menit)</span>
                                </button>
                              </div>
                            ) : (
                              <form
                                onSubmit={(e) => handleSubmitAssignment(task, e)}
                                className="space-y-4"
                              >
                                {task.type === 'pretest' && task.questions ? (
                                  <div className="space-y-4">
                                    {!sub && (
                                      <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-md bg-slate-900 text-white">
                                        <div className="flex items-center gap-2 text-xs">
                                          <Clock className="w-4 h-4 text-amber-400" aria-hidden="true" />
                                          <span>Sisa Waktu Pengerjaan:</span>
                                          <strong
                                            data-testid={`pretest-timer-${task.id}`}
                                            className={`font-mono text-base tabular-nums ${
                                              remainingSecs <= 60 ? 'text-red-400' : 'text-amber-300'
                                            }`}
                                          >
                                            {formatTimerSeconds(remainingSecs)}
                                          </strong>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-900/60 border border-emerald-700 text-emerald-200">
                                            Tersimpan otomatis
                                          </span>
                                          <div
                                            data-violation-count={violations.length}
                                            className={`text-xs font-semibold px-2.5 py-1 rounded ${
                                              violations.length > 0
                                                ? 'bg-red-600 text-white'
                                                : 'bg-slate-800 text-slate-300'
                                            }`}
                                          >
                                            Status Pengawas: {violations.length} pelanggaran keluar aplikasi
                                          </div>
                                        </div>
                                      </div>
                                    )}

                                    {task.questions.map((q, qIdx) => (
                                      <div key={q.id} className="p-4 rounded-md bg-slate-50 border border-slate-200 space-y-2.5">
                                        <div className="text-sm font-semibold text-slate-900">
                                          {qIdx + 1}. {q.prompt}
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                          {q.options.map((opt, optIdx) => {
                                            const selected = (answers[qIdx] ?? sub?.answers?.[qIdx]) === optIdx;
                                            return (
                                              <label
                                                key={optIdx}
                                                className={`flex items-center gap-2.5 p-2.5 rounded border text-sm cursor-pointer ${
                                                  selected
                                                    ? 'border-[var(--brand-primary,#0F2A4A)] bg-slate-100 text-slate-900 font-medium'
                                                    : 'border-slate-200 bg-white text-slate-700'
                                                }`}
                                              >
                                                <input
                                                  type="radio"
                                                  name={`q-${task.id}-${q.id}`}
                                                  checked={selected}
                                                  disabled={Boolean(sub)}
                                                  onChange={() => {
                                                    const next = [...answers];
                                                    next[qIdx] = optIdx;
                                                    setPretestAnswers({ ...pretestAnswers, [task.id]: next });
                                                    writePretestDraft(user.id, task.id, {
                                                      answers: next,
                                                      startedAtMs: startedAtMap[task.id] ?? Date.now(),
                                                      violationCount: violations.length,
                                                      violationLog: violations,
                                                      updatedAtIso: new Date().toISOString(),
                                                    });
                                                  }}
                                                />
                                                <span>{opt}</span>
                                              </label>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    ))}
                                    {!sub && (
                                      <button
                                        type="submit"
                                        disabled={submittingTask}
                                        className="inline-flex items-center gap-2 px-4 py-2.5 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
                                      >
                                        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                                        <span>{submittingTask ? 'Menilai...' : 'Kumpulkan Jawaban Pre-test'}</span>
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <div className="space-y-4">
                                    <div>
                                      <label
                                        htmlFor={`upload-${task.id}`}
                                        className="block text-xs font-semibold text-slate-700 mb-1.5"
                                      >
                                        Unggah Berkas Tugas (PDF, DOCX, ZIP, Gambar — maks 2 MB)
                                      </label>
                                        <input
                                          id={`upload-${task.id}`}
                                          type="file"
                                          accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip"
                                          onChange={handleTaskFileChange}
                                          className="w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3.5 file:rounded file:border file:border-slate-300 file:bg-slate-50 file:text-xs file:font-semibold"
                                        />
                                        {taskFileProgress !== null && (
                                          <div className="mt-2 space-y-1">
                                            <div className="flex items-center justify-between text-[11px] text-slate-600">
                                              <span>{taskFileProgress < 100 ? 'Memproses berkas...' : 'Berkas siap diunggah'}</span>
                                              <span className="font-mono">{taskFileProgress}%</span>
                                            </div>
                                            <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                              <div
                                                className="h-full bg-[var(--brand-primary,#0F2A4A)] transition-all"
                                                style={{ width: `${taskFileProgress}%` }}
                                              />
                                            </div>
                                          </div>
                                        )}
                                        {taskFile && (
                                          <div className="mt-1.5 text-xs text-emerald-700">
                                            Siap diunggah: {taskFile.name}
                                          </div>
                                        )}
                                      </div>
                                      <div>
                                        <label
                                          htmlFor={`note-${task.id}`}
                                          className="block text-xs font-semibold text-slate-700 mb-1.5"
                                        >
                                          Catatan atau Jawaban Teks
                                        </label>
                                        <textarea
                                          id={`note-${task.id}`}
                                          rows={3}
                                          value={taskNote}
                                          onChange={(e) => setTaskNote(e.target.value)}
                                          placeholder="Tuliskan ringkasan pekerjaan atau tautan repository jika ada..."
                                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                                        />
                                      </div>
                                      <button
                                        type="submit"
                                        disabled={submittingTask}
                                        className="inline-flex items-center gap-2 px-4 py-2.5 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
                                      >
                                        <FileUp className="w-4 h-4" aria-hidden="true" />
                                        <span>{submittingTask ? 'Mengunggah...' : 'Kirim & Upload Tugas'}</span>
                                      </button>
                                    </div>
                                  )}
                                </form>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'sandi' && (
              <div className="max-w-lg bg-white border border-slate-200 rounded-lg p-6">
                <h2 className="font-display font-semibold text-base text-slate-900 mb-1">
                  Ubah Kata Sandi Login
                </h2>
                <p className="text-xs text-slate-600 mb-5">
                  Perbarui kata sandi akun NISN <span className="font-mono">{data.student.nis}</span> Anda secara berkala.
                </p>

                <form onSubmit={handlePasswordSubmit} className="space-y-4">
                  <div>
                    <label htmlFor="stu-old-pass" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Kata Sandi Saat Ini
                    </label>
                    <PasswordInput
                      id="stu-old-pass"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      autoComplete="current-password"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="stu-new-pass" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Kata Sandi Baru (min. 6 karakter)
                    </label>
                    <PasswordInput
                      id="stu-new-pass"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      autoComplete="new-password"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="stu-conf-pass" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Konfirmasi Kata Sandi Baru
                    </label>
                    <PasswordInput
                      id="stu-conf-pass"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingPassword}
                    className="px-4 py-2.5 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
                  >
                    {savingPassword ? 'Menyimpan...' : 'Simpan Kata Sandi Baru'}
                  </button>
                </form>
              </div>
            )}
          </>
        )}
      </PortalShell>
    );
  }
