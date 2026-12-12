import React, { useCallback, useEffect, useState } from 'react';
import { Bell, CalendarCheck, ClipboardList, KeyRound, RefreshCw, Send } from 'lucide-react';
import { apiRequest, readFileAsBase64, readStoredTab, writeStoredTab } from '../api/client.ts';
import { formatSchoolYmd } from '../shared/domain.ts';
import type {
  AttendanceRecord,
  LeaveRequest,
  NotificationItem,
  PublicUser,
  SchoolGeofenceSettings,
} from '../shared/types.ts';
import { PasswordInput, PortalShell, StatusTag, type NavItem } from './AcademicLogo.tsx';

interface ChildOverview {
  nis: string;
  name: string;
  className: string;
  summary: {
    hadir: number;
    izin: number;
    sakit: number;
    alpa: number;
    total: number;
    attendanceRate: number;
  };
  attendances: AttendanceRecord[];
  leaves: LeaveRequest[];
}

interface ParentDashboardData {
  settings: SchoolGeofenceSettings;
  children: ChildOverview[];
  notifications: NotificationItem[];
}

interface ParentWorkspaceProps {
  user: PublicUser;
  onLogout: () => void;
}

const PARENT_TABS = ['beranda', 'izin', 'sandi'] as const;

export function ParentWorkspace({ user, onLogout }: ParentWorkspaceProps) {
  const [activeTab, setActiveTabState] = useState(() => readStoredTab(user.id, PARENT_TABS, 'beranda'));
  const setActiveTab = (tab: string) => {
    setActiveTabState(tab);
    writeStoredTab(user.id, tab);
  };
  const [data, setData] = useState<ParentDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedNis, setSelectedNis] = useState('');
  const [category, setCategory] = useState<'Sakit' | 'Keperluan'>('Sakit');
  const [date, setDate] = useState(() => formatSchoolYmd());
  const [durationDays, setDurationDays] = useState(1);
  const [reason, setReason] = useState('');
  const [attachment, setAttachment] = useState<{ name: string; base64: string } | null>(null);
  const [fileProgress, setFileProgress] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  const loadData = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await apiRequest<ParentDashboardData>('/api/parent/dashboard');
      setData(res);
      if (res.children.length > 0) {
        setSelectedNis((prev) => prev || res.children[0]!.nis);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat portal orang tua.';
      setLoadError(msg);
      setFeedback({ type: 'err', text: msg });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleReadNotif(id: string) {
    await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
    await loadData();
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setAttachment(null);
      setFileProgress(null);
      return;
    }
    setFileProgress(5);
    setFeedback(null);
    try {
      setAttachment(
        await readFileAsBase64(file, 2 * 1024 * 1024, {
          allowedExtensions: ['.pdf', '.png', '.jpg', '.jpeg', '.webp'],
          onProgress: (pct) => setFileProgress(pct),
        }),
      );
      setFileProgress(100);
    } catch (err) {
      setAttachment(null);
      setFileProgress(null);
      e.target.value = '';
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Gagal membaca berkas.' });
    }
  }

  async function handleSubmitLeave(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiRequest('/api/parent/leaves', {
        method: 'POST',
        body: JSON.stringify({
          nis: selectedNis,
          category,
          date,
          durationDays: Number(durationDays),
          reason,
          attachmentName: attachment?.name,
          attachmentBase64: attachment?.base64,
        }),
      });
      setReason('');
      setAttachment(null);
      setFileProgress(null);
      setFeedback({ type: 'ok', text: 'Pengajuan izin berhasil dikirim ke wali kelas.' });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengajukan izin.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (savingPassword) return;
    setFeedback(null);
    if (newPassword.trim().length < 6) {
      setFeedback({ type: 'err', text: 'Kata sandi baru minimal 6 karakter.' });
      return;
    }
    setSavingPassword(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword: newPassword.trim() }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setFeedback({ type: 'ok', text: 'Kata sandi berhasil diperbarui.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengubah kata sandi.',
      });
    } finally {
      setSavingPassword(false);
    }
  }

  const unreadCount = data?.notifications.filter((n) => !n.read).length ?? 0;
  const navItems: NavItem[] = [
    { id: 'beranda', label: 'Notifikasi & Kehadiran', icon: <Bell className="w-4 h-4" />, badgeCount: unreadCount },
    { id: 'izin', label: 'Ajukan Izin Anak', icon: <ClipboardList className="w-4 h-4" /> },
    { id: 'sandi', label: 'Ubah Kata Sandi', icon: <KeyRound className="w-4 h-4" /> },
  ];

  const activeChild = data?.children.find((c) => c.nis === selectedNis) ?? data?.children[0];

  return (
    <PortalShell
      user={user}
      schoolName={data?.settings.schoolName ?? 'Portal Sekolah'}
      academicTerm={data?.settings.academicTerm ?? 'Semester Gasal 2026/2027'}
      roleTitle="Portal Orang Tua / Wali"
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
          Memuat data orang tua...
        </div>
      ) : !data ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-3">
          <div className="text-sm font-semibold text-red-800">
            {loadError || 'Gagal memuat data portal orang tua.'}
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
              {activeChild && (
                <div className="bg-white border border-slate-200 rounded-lg p-6">
                  <div className="flex flex-wrap items-center justify-between gap-4 pb-4 mb-4 border-b border-slate-200">
                    <div>
                      <div className="text-xs text-slate-600">Siswa Terhubung · {activeChild.className}</div>
                      <h1 className="font-display font-bold text-xl text-slate-900">
                        {activeChild.name} (<span className="font-mono">{activeChild.nis}</span>)
                      </h1>
                    </div>
                    <CalendarCheck className="w-6 h-6 text-[var(--brand-primary,#0F2A4A)]" aria-hidden="true" />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                      <div className="text-xs text-slate-600">Hadir</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-emerald-700">
                        {activeChild.summary.hadir}
                      </div>
                    </div>
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                      <div className="text-xs text-slate-600">Izin / Sakit</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-amber-700">
                        {activeChild.summary.izin + activeChild.summary.sakit}
                      </div>
                    </div>
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                      <div className="text-xs text-slate-600">Alpa</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-red-700">
                        {activeChild.summary.alpa}
                      </div>
                    </div>
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                      <div className="text-xs text-slate-600">Persentase</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-[var(--brand-primary,#0F2A4A)]">
                        {activeChild.summary.attendanceRate}%
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Pemberitahuan Kehadiran &amp; Izin
                  </h2>
                  <span className="text-xs text-slate-500 font-mono tabular-nums">
                    {unreadCount} belum dibaca
                  </span>
                </div>
                {data.notifications.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Belum ada pemberitahuan.</div>
                ) : (
                  <div className="divide-y divide-slate-200">
                    {data.notifications.map((n) => (
                      <div
                        key={n.id}
                        className={`p-5 flex flex-wrap items-start justify-between gap-4 ${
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
                            className="px-3 py-1.5 text-xs font-medium border border-slate-300 rounded bg-white hover:bg-slate-50"
                          >
                            Tandai Dibaca
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'izin' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6">
                <h2 className="font-display font-semibold text-base text-slate-900 mb-1">
                  Formulir Izin Tidak Masuk
                </h2>
                <p className="text-xs text-slate-500 mb-5">
                  Izin sakit lebih dari 2 hari wajib melampirkan surat keterangan dokter.
                </p>

                <form onSubmit={handleSubmitLeave} className="space-y-4">
                  <div>
                    <label htmlFor="par-child" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Nama Siswa
                    </label>
                    <select
                      id="par-child"
                      value={selectedNis}
                      onChange={(e) => setSelectedNis(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {data.children.map((ch) => (
                        <option key={ch.nis} value={ch.nis}>
                          {ch.name} ({ch.className})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="par-cat" className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Jenis Izin
                      </label>
                      <select
                        id="par-cat"
                        value={category}
                        onChange={(e) => setCategory(e.target.value as 'Sakit' | 'Keperluan')}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        <option value="Sakit">Sakit</option>
                        <option value="Keperluan">Keperluan Keluarga</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="par-days" className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Durasi (Hari)
                      </label>
                      <input
                        id="par-days"
                        type="number"
                        min={1}
                        max={30}
                        value={durationDays}
                        onChange={(e) => setDurationDays(Number(e.target.value))}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="par-date" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Tanggal Mulai
                    </label>
                    <input
                      id="par-date"
                      type="date"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                      required
                    />
                  </div>

                  <div>
                    <label htmlFor="par-reason" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Alasan Ketidakhadiran
                    </label>
                    <textarea
                      id="par-reason"
                      rows={3}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      required
                    />
                  </div>

                  <div>
                    <label htmlFor="par-file" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Lampiran Surat / Bukti (PDF, PNG, JPG, WEBP — maks 2 MB)
                    </label>
                    <input
                      id="par-file"
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.webp"
                      onChange={handleFileChange}
                      className="w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-slate-300 file:bg-slate-50"
                    />
                    {fileProgress !== null && (
                      <div className="mt-2 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-600">
                          <span>{fileProgress < 100 ? 'Memproses berkas...' : 'Berkas siap dikirim'}</span>
                          <span className="font-mono">{fileProgress}%</span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[var(--brand-primary,#0F2A4A)] transition-all"
                            style={{ width: `${fileProgress}%` }}
                          />
                        </div>
                      </div>
                    )}
                    {attachment && (
                      <div className="mt-1 text-xs text-emerald-700">Terlampir: {attachment.name}</div>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
                  >
                    <Send className="w-4 h-4" aria-hidden="true" />
                    <span>{submitting ? 'Mengirim...' : 'Kirim Pengajuan Izin'}</span>
                  </button>
                </form>
              </section>

              <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200">
                  <h2 className="font-display font-semibold text-base text-slate-900">
                    Keputusan Wali Kelas
                  </h2>
                </div>
                {!activeChild || activeChild.leaves.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Belum ada pengajuan izin.</div>
                ) : (
                  <div className="divide-y divide-slate-200">
                    {activeChild.leaves.map((lv) => (
                      <div key={lv.id} className="p-5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-semibold text-sm text-slate-900">
                            {lv.category} ({lv.durationDays} hari) ·{' '}
                            <span className="font-mono tabular-nums">{lv.date}</span>
                          </div>
                          <StatusTag status={lv.status} />
                        </div>
                        <p className="text-sm text-slate-700">{lv.reason}</p>
                        {lv.decisionReason && (
                          <div className="text-xs text-slate-600 bg-slate-50 p-2.5 rounded border border-slate-200">
                            Catatan Wali Kelas: {lv.decisionReason}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'sandi' && (
            <div className="max-w-lg bg-white border border-slate-200 rounded-lg p-6">
              <h2 className="font-display font-semibold text-base text-slate-900 mb-4">
                Ubah Kata Sandi Orang Tua
              </h2>
              <form onSubmit={handleChangePassword} className="space-y-4">
                <div>
                  <label htmlFor="par-old" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Kata Sandi Saat Ini
                  </label>
                  <PasswordInput
                    id="par-old"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="par-new" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Kata Sandi Baru (min. 6 karakter)
                  </label>
                  <PasswordInput
                    id="par-new"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="px-4 py-2.5 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
                >
                  {savingPassword ? 'Menyimpan...' : 'Simpan Kata Sandi'}
                </button>
              </form>
            </div>
          )}
        </>
      )}
    </PortalShell>
  );
}
