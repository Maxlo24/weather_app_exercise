import { useEffect, useRef, useState } from 'react';
import { ExternalLink, MapPin } from 'lucide-react';
import type { LocationCandidate } from '../shared/types';
import 'leaflet/dist/leaflet.css';

export function LocationMap({ location }: { location: LocationCandidate }) {
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let dispose: (() => void) | undefined; let canceled = false; setError(false);
    import('leaflet').then(L => {
      if (canceled || !container.current) return;
      const map = L.map(container.current, { zoomControl: false, scrollWheelZoom: false }).setView([location.latitude, location.longitude], 11);
      L.control.zoom({ position: 'bottomright' }).addTo(map);
      const layer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>' }).addTo(map);
      layer.on('tileerror', () => { if (!canceled) setError(true); });
      const icon = L.divIcon({ className: 'home-map-marker', html: '<span></span>', iconSize: [30, 30], iconAnchor: [15, 15] });
      const tooltip = document.createElement('span'); tooltip.textContent = location.label;
      L.marker([location.latitude, location.longitude], { icon, title: location.label }).addTo(map).bindTooltip(tooltip);
      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => map.invalidateSize()) : undefined;
      observer?.observe(container.current);
      dispose = () => { observer?.disconnect(); map.remove(); };
    }).catch(() => { if (!canceled) setError(true); });
    return () => { canceled = true; dispose?.(); };
  }, [location.id, location.latitude, location.longitude]);
  return <section className="card map-card"><div className="map-heading"><div><MapPin size={16} /><h3>In the right place</h3></div><span>Location verified by Nominatim</span></div><div ref={container} className="location-map" aria-label={`Map showing ${location.label}`} role="region" />{error && <div className="map-error" role="status">Map tiles are unavailable. The resolved location and weather are still shown.</div>}<div className="map-location-label"><div><strong>{location.name}</strong><span>{Math.abs(location.latitude).toFixed(4)}°{location.latitude >= 0 ? ' N' : ' S'}, {Math.abs(location.longitude).toFixed(4)}°{location.longitude >= 0 ? ' E' : ' W'}</span></div><ExternalLink size={14} aria-hidden="true" /></div></section>;
}
