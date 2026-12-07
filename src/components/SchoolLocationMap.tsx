import React, { useEffect, useRef, useState } from 'react';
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
import { Crosshair, MapPin, Radio } from 'lucide-react';

interface SchoolLocationMapProps {
  latitude: number;
  longitude: number;
  radiusMeters: number;
  schoolName: string;
  primaryColor?: string;
  onSelectCoordinates: (lat: number, lon: number) => void;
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
  primaryColor = '#1D4ED8',
  liveCoords,
  onSelectCoordinates,
}: SchoolLocationMapProps & { liveCoords: { lat: number; lng: number } | null }) {
  const status = useApiLoadingStatus();
  const map = useMap();
  const lastCenteredRef = useRef<string>('');

  useEffect(() => {
    const key = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
    if (map && lastCenteredRef.current !== key) {
      map.panTo({ lat: latitude, lng: longitude });
      lastCenteredRef.current = key;
    }
  }, [map, latitude, longitude]);

  if (status === APILoadingStatus.FAILED || status === APILoadingStatus.AUTH_FAILURE) {
    return (
      <div className="h-[360px] w-full rounded-lg border border-amber-200 bg-amber-50 p-6 flex flex-col items-center justify-center text-center gap-2">
        <MapPin className="w-7 h-7 text-amber-700" aria-hidden="true" />
        <div className="text-sm font-semibold text-amber-950">
          Peta Google Maps tidak dapat dimuat saat ini
        </div>
        <p className="text-xs text-amber-900 max-w-md">
          Koordinat geofence ({latitude.toFixed(6)}, {longitude.toFixed(6)}) dan radius {radiusMeters} m tetap aktif dan dapat diatur secara manual atau lewat GPS perangkat.
        </p>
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
          <Pin background={primaryColor} borderColor="#0F2A4A" glyphColor="#FFFFFF" />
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
          primaryColor={primaryColor}
        />
      </GoogleMap>
      {status !== APILoadingStatus.LOADED && (
        <div className="absolute inset-0 bg-slate-100/80 flex items-center justify-center text-xs font-medium text-slate-600 pointer-events-none">
          Memuat peta Google Maps...
        </div>
      )}
    </div>
  );
}

export function SchoolLocationMap(props: SchoolLocationMapProps) {
  const apiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim();
  const [trackingLive, setTrackingLive] = useState(false);
  const [liveCoords, setLiveCoords] = useState<{ lat: number; lng: number; accuracy?: number } | null>(
    null,
  );
  const [gpsError, setGpsError] = useState('');
  const watchIdRef = useRef<number | null>(null);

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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-[var(--brand-primary,#1D4ED8)] text-white hover:opacity-90"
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

      {!apiKey ? (
        <div className="h-[240px] w-full rounded-lg border border-slate-300 bg-slate-50 p-6 flex flex-col items-center justify-center text-center gap-2">
          <MapPin className="w-7 h-7 text-slate-500" aria-hidden="true" />
          <div className="text-sm font-semibold text-slate-800">
            Kunci Google Maps belum aktif di lingkungan ini
          </div>
          <p className="text-xs text-slate-600 max-w-md">
            Koordinat sekolah aktif saat ini:{' '}
            <span className="font-mono font-semibold">{safeLat}, {safeLon}</span> · Radius{' '}
            <span className="font-mono font-semibold">{safeRadius} m</span>.
          </p>
        </div>
      ) : (
        <APIProvider apiKey={apiKey} libraries={['marker']} language="id" region="ID">
          <InteractiveMapSurface
            {...props}
            latitude={safeLat}
            longitude={safeLon}
            radiusMeters={safeRadius}
            liveCoords={liveCoords}
          />
        </APIProvider>
      )}
    </div>
  );
}
