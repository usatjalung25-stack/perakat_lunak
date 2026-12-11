import React, { Component, useEffect, useRef, useState } from 'react';
import {
  APILoadingStatus,
  APIProvider,
  AdvancedMarker,
  Map as GoogleMap,
  Pin,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { AlertTriangle, Crosshair, MapPin, Radio } from 'lucide-react';
import { isHexColor, isUsableMapsApiKey } from '../shared/domain.ts';

interface SchoolLocationMapProps {
  latitude: number;
  longitude: number;
  radiusMeters: number;
  schoolName: string;
  primaryColor?: string;
  onSelectCoordinates: (lat: number, lon: number) => void;
}

class MapsErrorBoundary extends Component<
  {
    children: React.ReactNode;
    onError: (err: unknown) => void;
    fallback: React.ReactNode;
  },
  { hasError: boolean }
> {
  constructor(props: {
    children: React.ReactNode;
    onError: (err: unknown) => void;
    fallback: React.ReactNode;
  }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function getMapsFallbackDescription(
  code: string,
  hasKey: boolean,
  safeLat: number,
  safeLon: number,
  safeRadius: number,
): { title: string; detail: string } {
  if (!hasKey) {
    return {
      title: 'Kunci Google Maps belum dikonfigurasi dengan benar',
      detail: `Atur kunci VITE_GOOGLE_MAPS_API_KEY yang valid agar peta interaktif tampil. Koordinat sekolah (${safeLat.toFixed(6)}, ${safeLon.toFixed(6)}) dan radius ${safeRadius} m tetap aktif melalui input manual atau GPS perangkat.`,
    };
  }
  if (
    code === 'InvalidKeyMapError' ||
    code === 'ExpiredKeyMapError' ||
    code === 'DeletedApiProjectMapError'
  ) {
    return {
      title: 'Kunci Google Maps tidak valid atau kedaluwarsa',
      detail: `Terdeteksi ${code}. Perbarui kunci VITE_GOOGLE_MAPS_API_KEY pada pengaturan aplikasi agar peta interaktif kembali tampil. Pengaturan koordinat manual dan pelacakan GPS perangkat (${safeLat.toFixed(6)}, ${safeLon.toFixed(6)} · radius ${safeRadius} m) tetap berjalan normal.`,
    };
  }
  if (code === 'RefererNotAllowedMapError' || code === 'InvalidKeyOrUnauthorizedURLMapError') {
    return {
      title: 'Domain belum diizinkan oleh kunci Google Maps',
      detail: `Terdeteksi ${code}. Tambahkan URL domain aplikasi ini pada pembatasan HTTP referrer di Google Cloud Console. Koordinat (${safeLat.toFixed(6)}, ${safeLon.toFixed(6)}) dan radius ${safeRadius} m tetap aktif.`,
    };
  }
  if (
    code === 'ApiNotActivatedMapError' ||
    code === 'ProjectDeniedMapError' ||
    code === 'BillingNotEnabledMapError'
  ) {
    return {
      title: 'Layanan Maps JavaScript API belum aktif di Google Cloud',
      detail: `Terdeteksi ${code}. Aktifkan Maps JavaScript API dan penagihan proyek pada Google Cloud Console. Koordinat (${safeLat.toFixed(6)}, ${safeLon.toFixed(6)}) dan radius ${safeRadius} m tetap berfungsi lewat GPS atau input manual.`,
    };
  }
  return {
    title: 'Peta Google Maps tidak dapat dimuat saat ini',
    detail: `Koordinat geofence (${safeLat.toFixed(6)}, ${safeLon.toFixed(6)}) dan radius ${safeRadius} m tetap aktif dan dapat diatur secara manual atau lewat GPS perangkat.`,
  };
}

function MapsFallbackCard({
  code,
  hasKey,
  latitude,
  longitude,
  radiusMeters,
}: {
  code: string;
  hasKey: boolean;
  latitude: number;
  longitude: number;
  radiusMeters: number;
}) {
  const copy = getMapsFallbackDescription(code, hasKey, latitude, longitude, radiusMeters);
  return (
    <div className="h-[280px] w-full rounded-lg border border-amber-200 bg-amber-50 p-6 flex flex-col items-center justify-center text-center gap-2">
      <AlertTriangle className="w-7 h-7 text-amber-700" aria-hidden="true" />
      <div className="text-sm font-semibold text-amber-950">{copy.title}</div>
      <p className="text-xs text-amber-900 max-w-lg leading-relaxed">{copy.detail}</p>
      <div className="mt-1 inline-flex items-center gap-2 rounded bg-white/80 border border-amber-200 px-3 py-1 text-xs font-mono text-amber-950">
        <MapPin className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
        <span>
          {latitude.toFixed(6)}, {longitude.toFixed(6)} · Radius {radiusMeters} m
        </span>
      </div>
    </div>
  );
}

function GeofenceCircleOverlay({
  latitude,
  longitude,
  radiusMeters,
  primaryColor,
}: {
  latitude: number;
  longitude: number;
  radiusMeters: number;
  primaryColor: string;
}) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const circleRef = useRef<{
    setOptions: (opts: Record<string, unknown>) => void;
    setMap: (map: unknown) => void;
  } | null>(null);

  useEffect(() => {
    if (!map || !mapsLib) return;
    if (!circleRef.current) {
      circleRef.current = new mapsLib.Circle({
        map,
        center: { lat: latitude, lng: longitude },
        radius: radiusMeters,
        strokeColor: primaryColor,
        strokeOpacity: 0.9,
        strokeWeight: 2,
        fillColor: primaryColor,
        fillOpacity: 0.18,
        clickable: false,
      });
    } else {
      circleRef.current.setOptions({
        map,
        center: { lat: latitude, lng: longitude },
        radius: radiusMeters,
        strokeColor: primaryColor,
        fillColor: primaryColor,
      });
    }
  }, [map, mapsLib, latitude, longitude, radiusMeters, primaryColor]);

  useEffect(() => {
    return () => {
      if (circleRef.current) {
        circleRef.current.setMap(null);
        circleRef.current = null;
      }
    };
  }, []);

  return null;
}

function InteractiveMapSurface({
  latitude,
  longitude,
  radiusMeters,
  schoolName,
  primaryColor = '#0F2A4A',
  liveCoords,
  onSelectCoordinates,
  authErrorCode,
}: SchoolLocationMapProps & {
  liveCoords: { lat: number; lng: number } | null;
  authErrorCode: string;
}) {
  const status = useApiLoadingStatus();
  const map = useMap();
  const lastCenteredRef = useRef<string>('');
  const safeColor = isHexColor(primaryColor) ? primaryColor : '#0F2A4A';

  useEffect(() => {
    const key = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
    if (map && lastCenteredRef.current !== key) {
      map.panTo({ lat: latitude, lng: longitude });
      lastCenteredRef.current = key;
    }
  }, [map, latitude, longitude]);

  if (
    authErrorCode ||
    status === APILoadingStatus.FAILED ||
    status === APILoadingStatus.AUTH_FAILURE
  ) {
    return (
      <MapsFallbackCard
        code={authErrorCode || status}
        hasKey
        latitude={latitude}
        longitude={longitude}
        radiusMeters={radiusMeters}
      />
    );
  }

  // Only mount GoogleMap, AdvancedMarker, and GeofenceCircleOverlay once the API script is LOADED
  if (status !== APILoadingStatus.LOADED) {
    return (
      <div className="h-[360px] w-full rounded-lg border border-slate-300 bg-slate-100 flex items-center justify-center text-xs font-medium text-slate-600">
        Memuat peta Google Maps...
      </div>
    );
  }

  return (
    <div className="h-[360px] w-full rounded-lg overflow-hidden border border-slate-300 relative bg-slate-100">
      <GoogleMap
        mapId="DEMO_MAP_ID"
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        defaultCenter={{ lat: latitude, lng: longitude }}
        defaultZoom={16}
        gestureHandling="greedy"
        onClick={(ev) => {
          const latLng = ev.detail.latLng;
          if (latLng) {
            onSelectCoordinates(
              Number(latLng.lat.toFixed(6)),
              Number(latLng.lng.toFixed(6)),
            );
          }
        }}
      >
        <AdvancedMarker
          position={{ lat: latitude, lng: longitude }}
          title={`Titik Pusat Sekolah: ${schoolName}`}
        >
          <Pin background={safeColor} borderColor="#0F2A4A" glyphColor="#FFFFFF" />
        </AdvancedMarker>

        {liveCoords && (
          <AdvancedMarker
            position={liveCoords}
            title="Lokasi Realtime Perangkat Admin (GPS)"
          >
            <Pin background="#059669" borderColor="#064E3B" glyphColor="#FFFFFF" scale={0.9} />
          </AdvancedMarker>
        )}

        <GeofenceCircleOverlay
          latitude={latitude}
          longitude={longitude}
          radiusMeters={radiusMeters}
          primaryColor={safeColor}
        />
      </GoogleMap>
    </div>
  );
}

export function SchoolLocationMap(props: SchoolLocationMapProps) {
  const rawApiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim();
  const hasUsableKey = isUsableMapsApiKey(rawApiKey);

  const [authErrorCode, setAuthErrorCode] = useState<string>(() => {
    const win = window as unknown as { __gmpLastAuthErrorCode?: string };
    return win.__gmpLastAuthErrorCode ?? '';
  });
  const [trackingLive, setTrackingLive] = useState(false);
  const [liveCoords, setLiveCoords] = useState<{ lat: number; lng: number; accuracy?: number } | null>(
    null,
  );
  const [gpsError, setGpsError] = useState('');
  const watchIdRef = useRef<number | null>(null);

  useEffect(() => {
    const handleAuthError = (ev: Event) => {
      const detail = (ev as CustomEvent<{ code?: string }>).detail;
      setAuthErrorCode(detail?.code || 'InvalidKeyMapError');
    };
    window.addEventListener('gmp-auth-error', handleAuthError);
    return () => window.removeEventListener('gmp-auth-error', handleAuthError);
  }, []);

  useEffect(() => {
    if (!trackingLive) {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      return;
    }

    if (!navigator.geolocation) {
      setGpsError('Peramban tidak mendukung pelacakan GPS realtime.');
      setTrackingLive(false);
      return;
    }

    setGpsError('');
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        setLiveCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.round(pos.coords.accuracy),
        });
        setGpsError('');
      },
      () => {
        setGpsError('Izin lokasi realtime ditolak atau sinyal GPS belum tersedia.');
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 },
    );

    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [trackingLive]);

  const safeLat = Number.isFinite(props.latitude) ? props.latitude : -7.7872;
  const safeLon = Number.isFinite(props.longitude) ? props.longitude : 110.4085;
  const safeRadius = Number.isFinite(props.radiusMeters) ? Math.max(20, props.radiusMeters) : 150;

  const fallbackElement = (
    <MapsFallbackCard
      code={authErrorCode || 'FAILED'}
      hasKey={hasUsableKey}
      latitude={safeLat}
      longitude={safeLon}
      radiusMeters={safeRadius}
    />
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5">
        <div className="text-xs text-slate-700">
          <span className="font-semibold text-slate-900">Peta Interaktif Google Maps:</span>{' '}
          Klik titik lokasi di peta untuk menentukan pusat sekolah (lingkaran menunjukkan jangkauan radius{' '}
          <strong className="font-mono">{safeRadius} m</strong>).
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setTrackingLive((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border transition-colors ${
              trackingLive
                ? 'bg-emerald-600 text-white border-emerald-700'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
            }`}
          >
            <Radio className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{trackingLive ? 'Pelacakan Realtime Aktif' : 'Pantau Lokasi Realtime (GPS)'}</span>
          </button>

          {liveCoords && (
            <button
              type="button"
              onClick={() => props.onSelectCoordinates(liveCoords.lat, liveCoords.lng)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-[var(--brand-primary,#0F2A4A)] text-white hover:opacity-90"
            >
              <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Jadikan Lokasi Sekolah ({liveCoords.lat}, {liveCoords.lng})</span>
            </button>
          )}
        </div>
      </div>

      {liveCoords && (
        <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <span>
            Posisi GPS Realtime Terdeteksi:{' '}
            <strong className="font-mono">{liveCoords.lat}, {liveCoords.lng}</strong>
            {typeof liveCoords.accuracy === 'number' ? ` (akurasi ±${liveCoords.accuracy} m)` : ''}
          </span>
        </div>
      )}

      {gpsError && (
        <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded px-3 py-2">
          {gpsError}
        </div>
      )}

      {!hasUsableKey || authErrorCode ? (
        fallbackElement
      ) : (
        <MapsErrorBoundary
          fallback={fallbackElement}
          onError={() => setAuthErrorCode((prev) => prev || 'ScriptLoadError')}
        >
          <APIProvider
            apiKey={rawApiKey}
            libraries={['marker']}
            language="id"
            region="ID"
            onError={() => setAuthErrorCode((prev) => prev || 'ScriptLoadError')}
          >
            <InteractiveMapSurface
              {...props}
              latitude={safeLat}
              longitude={safeLon}
              radiusMeters={safeRadius}
              liveCoords={liveCoords}
              authErrorCode={authErrorCode}
            />
          </APIProvider>
        </MapsErrorBoundary>
      )}
    </div>
  );
}
