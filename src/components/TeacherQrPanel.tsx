import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, QrCode, RefreshCw, Square, Users } from 'lucide-react';
import { apiRequest } from '../api/client.ts';
import { QR_ROTATION_INTERVAL_MS } from '../shared/domain.ts';
import type { QrAttendanceSession } from '../shared/types.ts';

interface TeacherQrResponse {
  session: QrAttendanceSession;
  serverNow: number;
  presentCount: number;
  totalStudents: number;
}

interface TeacherQrPanelProps {
  scheduleId: string;
  subject: string;
  className: string;
  onPresenceUpdated?: () => void;
}

export function TeacherQrPanel({
  scheduleId,
  subject,
  className,
  onPresenceUpdated,
}: TeacherQrPanelProps) {
  const [active, setActive] = useState(false);
  const [session, setSession] = useState<QrAttendanceSession | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [presentCount, setPresentCount] = useState(0);
  const [totalStudents, setTotalStudents] = useState(0);
  const [remainingMs, setRemainingMs] = useState(QR_ROTATION_INTERVAL_MS);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const serverOffsetRef = useRef(0);
  const rotatingRef = useRef(false);

  const fetchQrSession = useCallback(
    async (forceRotate = false) => {
      if (!scheduleId || rotatingRef.current) return;
      rotatingRef.current = true;
      setLoading(true);
      setError(null);
      try {
        const res = await apiRequest<TeacherQrResponse>('/api/teacher/qr-session', {
          method: 'POST',
          body: JSON.stringify({ scheduleId, forceRotate }),
        });
        serverOffsetRef.current = res.serverNow - Date.now();
        setSession(res.session);
        setPresentCount(res.presentCount);
        setTotalStudents(res.totalStudents);
        setRemainingMs(Math.max(0, res.session.expiresAt - res.serverNow));

        const dataUrl = await QRCode.toDataURL(res.session.qrPayload, {
          width: 240,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: {
            dark: '#0F172A',
            light: '#FFFFFF',
          },
        });
        setQrDataUrl(dataUrl);
        if (onPresenceUpdated) {
          onPresenceUpdated();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Gagal membuat sesi QR presensi.');
      } finally {
        setLoading(false);
        rotatingRef.current = false;
      }
    },
    [scheduleId, onPresenceUpdated],
  );

  // Reset if teacher switches schedule
  useEffect(() => {
    setActive(false);
    setSession(null);
    setQrDataUrl('');
    setError(null);
  }, [scheduleId]);

  // 1-second countdown + automatic 30-second rotation
  useEffect(() => {
    if (!active || !session) return;

    const timer = window.setInterval(() => {
      const serverNowApprox = Date.now() + serverOffsetRef.current;
      const left = Math.max(0, session.expiresAt - serverNowApprox);
      setRemainingMs(left);
      if (left <= 0 && !rotatingRef.current) {
        fetchQrSession(false);
      }
    }, 500);

    return () => window.clearInterval(timer);
  }, [active, session, fetchQrSession]);

  // Periodic poll every 6s to refresh live student check-in count while QR is open
  useEffect(() => {
    if (!active || !scheduleId) return;
    const poller = window.setInterval(() => {
      if (!rotatingRef.current) {
        fetchQrSession(false);
      }
    }, 6000);
    return () => window.clearInterval(poller);
  }, [active, scheduleId, fetchQrSession]);

  async function handleStartQr() {
    setActive(true);
    await fetchQrSession(false);
  }

  async function handleStopQr() {
    setActive(false);
    setSession(null);
    setQrDataUrl('');
    try {
      await apiRequest(`/api/teacher/qr-session/${encodeURIComponent(scheduleId)}`, {
        method: 'DELETE',
      });
    } catch {
      // Ignore cleanup errors
    }
  }

  async function handleCopyCode() {
    if (!session?.code) return;
    try {
      await navigator.clipboard.writeText(session.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in headless/non-HTTPS fallback
    }
  }

  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const progressPct = Math.max(0, Math.min(100, (remainingMs / QR_ROTATION_INTERVAL_MS) * 100));

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-lg p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-[var(--brand-primary,#0F2A4A)]/10 text-[var(--brand-primary,#0F2A4A)] flex items-center justify-center shrink-0">
            <QrCode className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h3 className="font-display font-semibold text-sm text-slate-900">
              QR Code &amp; Sandi Presensi Sesi (Ganti Otomatis 30 Detik)
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Siswa wajib memindai QR Code atau memasukkan kode acak yang berganti setiap 30 detik untuk mencatat kehadiran pada{' '}
              <strong className="text-slate-800">{subject} ({className})</strong>.
            </p>
          </div>
        </div>

        {!active ? (
          <button
            type="button"
            onClick={handleStartQr}
            disabled={!scheduleId}
            className="inline-flex items-center gap-2 px-4 py-2 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-xs font-semibold rounded-md transition-colors shrink-0"
          >
            <QrCode className="w-4 h-4" aria-hidden="true" />
            <span>Tampilkan QR Presensi (30 Detik)</span>
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => fetchQrSession(true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 rounded-md"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Acak Kode Baru</span>
            </button>
            <button
              type="button"
              onClick={handleStopQr}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-md"
            >
              <Square className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Tutup Sesi QR</span>
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="mt-3 p-3 rounded border border-red-200 bg-red-50 text-xs text-red-900">
          {error}
        </div>
      )}

      {active && session && (
        <div className="mt-5 pt-5 border-t border-slate-200 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
          <div className="md:col-span-4 flex flex-col items-center">
            <div className="p-3 bg-white border border-slate-300 rounded-lg shadow-xs">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR Code Presensi ${subject}`}
                  data-testid="teacher-qr-image"
                  className="w-48 h-48 block"
                />
              ) : (
                <div className="w-48 h-48 flex items-center justify-center text-xs text-slate-400">
                  Membuat QR...
                </div>
              )}
            </div>
            {qrDataUrl && (
              <a
                href={qrDataUrl}
                download={`qr-${scheduleId}-${session.code}.png`}
                className="mt-2 text-xs text-[var(--brand-primary,#0F2A4A)] font-medium hover:underline"
              >
                Unduh Gambar QR
              </a>
            )}
          </div>

          <div className="md:col-span-8 space-y-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-medium text-slate-500">
                  Sandi / Kode Acak Sesi (Alternatif Jika Tanpa Kamera)
                </div>
                <div
                  data-testid="teacher-qr-code"
                  className="mt-1 font-mono font-bold text-3xl tracking-[0.22em] text-[var(--brand-primary,#0F2A4A)] select-all"
                >
                  {session.code}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopyCode}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 rounded bg-slate-50 hover:bg-slate-100 text-slate-700"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{copied ? 'Tersalin' : 'Salin Kode'}</span>
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700">
                  Pergantian kode otomatis dalam
                </span>
                <span
                  data-testid="teacher-qr-countdown"
                  className={`font-mono font-bold tabular-nums ${
                    remainingSeconds <= 5 ? 'text-red-600' : 'text-slate-900'
                  }`}
                >
                  {remainingSeconds} detik
                </span>
              </div>
              <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    remainingSeconds <= 5 ? 'bg-red-600' : 'bg-[var(--brand-primary,#0F2A4A)]'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <Users className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                <span>
                  Siswa tercatat Hadir hari ini:{' '}
                  <strong className="font-mono tabular-nums text-slate-900">
                    {presentCount}/{totalStudents}
                  </strong>
                </span>
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                Setiap kode hanya berlaku 30 detik.
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
