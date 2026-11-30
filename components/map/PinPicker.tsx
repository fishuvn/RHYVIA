'use client';

import { useEffect, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import { getMapStyleUrlForTheme } from '@/lib/env';
import { useTheme } from '@/components/theme/ThemeProvider';

export interface PinPickerProps {
  lat: number;
  lng: number;
  onChange: (coords: { lat: number; lng: number }) => void;
  heightClassName?: string;
}

export function PinPicker({
  lat,
  lng,
  onChange,
  heightClassName = 'h-72',
}: PinPickerProps) {
  const { resolvedTheme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<import('maplibre-gl').Map | null>(null);
  const markerRef = useRef<import('maplibre-gl').Marker | null>(null);
  const currentStyleRef = useRef<string | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let mapInstance: import('maplibre-gl').Map | null = null;

    async function init() {
      if (!containerRef.current) return;
      try {
        const maplibregl = (await import('maplibre-gl')).default;
        if (!active || !containerRef.current) return;

        const initialStyle = getMapStyleUrlForTheme(resolvedTheme);
        currentStyleRef.current = initialStyle;

        mapInstance = new maplibregl.Map({
          container: containerRef.current,
          style: initialStyle,
          center: [lng, lat],
          zoom: 14,
        });

        mapInstance.addControl(new maplibregl.NavigationControl(), 'top-right');

        const marker = new maplibregl.Marker({
          color: '#D9361F',
          draggable: true,
        })
          .setLngLat([lng, lat])
          .addTo(mapInstance);

        marker.on('dragend', () => {
          const pos = marker.getLngLat();
          onChange({
            lat: Number(pos.lat.toFixed(6)),
            lng: Number(pos.lng.toFixed(6)),
          });
        });

        mapInstance.on('click', (event) => {
          marker.setLngLat(event.lngLat);
          onChange({
            lat: Number(event.lngLat.lat.toFixed(6)),
            lng: Number(event.lngLat.lng.toFixed(6)),
          });
        });

        mapInstance.on('error', () => {
          if (active) {
            setMapError('Map tiles failed to load. You can still enter coordinates manually below.');
          }
        });

        mapRef.current = mapInstance;
        markerRef.current = marker;
      } catch {
        if (active) {
          setMapError('Interactive map unavailable in this browser. Enter coordinates manually below.');
        }
      }
    }

    void init();

    return () => {
      active = false;
      mapInstance?.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const safeLat = Number.isFinite(lat) && lat >= -90 && lat <= 90 ? lat : 0;
  const safeLng = Number.isFinite(lng) && lng >= -180 && lng <= 180 ? lng : 0;

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const nextStyle = getMapStyleUrlForTheme(resolvedTheme);
    if (currentStyleRef.current !== nextStyle) {
      currentStyleRef.current = nextStyle;
      map.setStyle(nextStyle);
    }
  }, [resolvedTheme]);

  useEffect(() => {
    if (markerRef.current && mapRef.current) {
      markerRef.current.setLngLat([safeLng, safeLat]);
      mapRef.current.easeTo({ center: [safeLng, safeLat], duration: 350 });
    }
  }, [safeLat, safeLng]);

  return (
    <div className="space-y-2">
      <div className="relative overflow-hidden rounded-xl border border-line-strong bg-subtle">
        <div ref={containerRef} className={`${heightClassName} w-full`} />
        {mapError ? (
          <div className="absolute inset-x-3 bottom-3 rounded-lg border border-minor/30 bg-minor-bg px-3 py-2 text-xs text-minor">
            {mapError}
          </div>
        ) : null}
      </div>
      <p className="flex items-center gap-1.5 text-xs text-ink-secondary font-mono tabular-nums">
        <MapPin className="h-3.5 w-3.5 text-vermilion" aria-hidden="true" />
        Pin: {safeLat.toFixed(6)}, {safeLng.toFixed(6)} (click map or drag pin to refine)
      </p>
    </div>
  );
}
