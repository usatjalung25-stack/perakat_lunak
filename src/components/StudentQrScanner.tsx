import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, CheckCircle2, ImageUp, KeyRound, QrCode, X } from 'lucide-react';

interface StudentQrScannerProps {
  value: string;
  onChange: (nextVal: string) => void;
  onScanSuccess?: (decoded: string) => void;
}

export function StudentQrScanner({ value, onChange, onScanSuccess }: StudentQrScannerProps) {
  const [mode, setMode] = useState<'qr' | 'sandi'>('sandi');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const stopCamera = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  useEffect(() => {
    if (!value) {
      setScanNotice(null);
    }
  }, [value]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  async function startCameraScanner() {
    setScanError(null);
    setScanNotice(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanError(
        'Kamera tidak tersedia pada peramban ini. Gunakan unggah gambar QR atau masukkan Sandi / Kode Acak dari Guru.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);

      window.setTimeout(() => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        video.play().catch(() => {});

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        const scanFrame = () => {
          if (!streamRef.current || !videoRef.current) return;
          const vid = videoRef.current;
          if (vid.readyState === vid.HAVE_ENOUGH_DATA && ctx && vid.videoWidth > 0) {
            canvas.width = vid.videoWidth;
            canvas.height = vid.videoHeight;
            ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const decoded = jsQR(imgData.data, canvas.width, canvas.height);
            if (decoded && decoded.data) {
              onChange(decoded.data.trim());
              setScanNotice('QR Code dari Guru berhasil dipindai. Klik "Presensi Sekarang" untuk mengirim.');
              stopCamera();
              if (onScanSuccess) onScanSuccess(decoded.data.trim());
              return;
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame);
        };
        rafRef.current = requestAnimationFrame(scanFrame);
      }, 60);
    } catch {
      stopCamera();
      setScanError(
        'Izin kamera ditolak atau kamera tidak ditemukan. Anda dapat mengunggah foto QR atau memilih mode Sandi / Kode Acak.',
      );
    }
  }

  async function handleQrImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setScanError(null);
    setScanNotice(null);

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setScanError('Gagal memproses gambar QR.');
          return;
        }
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imageData.data, canvas.width, canvas.height);
        if (!decoded || !decoded.data) {
          setScanError('QR Code tidak terbaca pada gambar tersebut. Pastikan gambar jelas dan tidak terpotong.');
          return;
        }
        const payload = decoded.data.trim();
        onChange(payload);
        setScanNotice('QR Code dari gambar berhasil terbaca. Klik "Presensi Sekarang" untuk konfirmasi.');
        if (onScanSuccess) onScanSuccess(payload);
      };
      img.onerror = () => setScanError('Berkas gambar tidak valid.');
      img.src = String(reader.result ?? '');
    };
    reader.readAsDataURL(file);
  }

  const isQrScanned = value.trim().startsWith('SIAKAD-QR|');

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs font-semibold text-slate-800">
          Verifikasi Kehadiran dari Guru (Wajib Scan QR atau Masukkan Sandi)
        </div>
        <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5">
          <button
            type="button"
            onClick={() => {
              setMode('sandi');
              stopCamera();
              setScanError(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
              mode === 'sandi'
                ? 'bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Masukkan Sandi / Kode</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('qr');
              setScanError(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
              mode === 'qr'
                ? 'bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Scan QR Guru</span>
          </button>
        </div>
      </div>

      {mode === 'sandi' ? (
        <div className="space-y-1.5">
          <label htmlFor="stu-qr-sandi" className="block text-xs font-semibold text-slate-700">
            Sandi / Kode Acak Presensi dari Guru (berlaku 30 detik)
          </label>
          <input
            id="stu-qr-sandi"
            type="text"
            value={isQrScanned ? '' : value}
            onChange={(e) => {
              setScanNotice(null);
              onChange(e.target.value.toUpperCase());
            }}
            placeholder="Masukkan 6 karakter kode acak (misal: K7M9Q2)"
            maxLength={64}
            className="w-full px-3.5 py-2.5 text-sm font-mono tracking-widest uppercase border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#0F2A4A)]"
          />
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {!cameraOpen ? (
              <button
                type="button"
                onClick={startCameraScanner}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white rounded-md"
              >
                <Camera className="w-4 h-4" aria-hidden="true" />
                <span>Buka Kamera Scan QR</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={stopCamera}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-md"
              >
                <X className="w-4 h-4" aria-hidden="true" />
                <span>Hentikan Kamera</span>
              </button>
            )}

            <label className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 rounded-md cursor-pointer">
              <ImageUp className="w-4 h-4" aria-hidden="true" />
              <span>Unggah Gambar QR Guru</span>
              <input
                type="file"
                accept="image/*"
                aria-label="Unggah Gambar QR Guru"
                onChange={handleQrImageUpload}
                className="sr-only"
              />
            </label>
          </div>

          {cameraOpen && (
            <div className="relative rounded-md overflow-hidden border border-slate-300 bg-slate-900 max-w-sm">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-56 object-cover"
              />
              <div className="px-3 py-2 bg-slate-900/85 text-white text-xs">
                Arahkan kamera ke layar QR Code Guru...
              </div>
            </div>
          )}
        </div>
      )}

      {scanError && (
        <div role="alert" className="p-2.5 rounded border border-red-200 bg-red-50 text-xs text-red-900">
          {scanError}
        </div>
      )}

      {(scanNotice || isQrScanned) && (
        <div className="p-2.5 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
          <span>
            {scanNotice || 'QR Code presensi dari Guru siap dikirim. Klik "Presensi Sekarang".'}
          </span>
        </div>
      )}
    </div>
  );
}
