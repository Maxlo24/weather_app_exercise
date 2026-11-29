import { z } from 'zod';
import type { DateRequest, LocationCandidate, SearchResult, UnitSystem, WeatherResult } from '../shared/types';
import { normalizeWeather } from '../shared/weather';

const locationSchema = z.array(z.object({ osm_type: z.string(), osm_id: z.number(), lat: z.string(), lon: z.string(), name: z.string().optional(), display_name: z.string(), importance: z.number().optional(), address: z.record(z.string(), z.string()).optional() }));
const fold = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal?.throwIfAborted();
  const done = () => { signal?.removeEventListener('abort', abort); resolve(); };
  const timer = setTimeout(done, ms);
  const abort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('Canceled')); };
  signal?.addEventListener('abort', abort, { once: true });
});

export class WeatherServices {
  private readonly fetcher: typeof fetch;
  readonly now: () => Date;
  private readonly minInterval: number;
  private searchQueue: Promise<unknown> = Promise.resolve();
  private lastSearchStart = 0;
  private searches = new Map<string, { at: number; candidates: LocationCandidate[] }>();
  private pending = new Map<string, { location: LocationCandidate; at: number }>();
  private resolutions = new Map<string, { location: LocationCandidate; at: number }>();
  private weather = new Map<string, { at: number; raw: unknown }>();
  constructor(options: { fetch?: typeof fetch; now?: () => Date; minSearchIntervalMs?: number } = {}) {
    this.fetcher = options.fetch ?? fetch; this.now = options.now ?? (() => new Date()); this.minInterval = options.minSearchIntervalMs ?? 1100;
  }
  private async json(url: URL, service: string, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    try {
      const response = await this.fetcher(url, { signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]), headers: { Accept: 'application/json', 'User-Agent': 'HomeAgent/1.0 (desktop weather application; explicit user searches)' } });
      if (response.status === 429) throw new Error(`${service} rate limit reached. Please wait${response.headers.get('Retry-After') ? ` (${response.headers.get('Retry-After')} seconds suggested)` : ''} before retrying.`);
      if (!response.ok) throw new Error(`${service} is unavailable (HTTP ${response.status}). Please retry later.`);
      return await response.json();
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new Error(`${service} timed out. Check your connection and retry.`);
      if (error instanceof TypeError) throw new Error(`Cannot reach ${service}. Check your internet connection and retry.`);
      if (error instanceof SyntaxError) throw new Error(`${service} returned invalid data. Please retry.`);
      throw error;
    }
  }
  async search(query: string, signal?: AbortSignal): Promise<SearchResult> {
    signal?.throwIfAborted();
    const clean = query.trim(); if (clean.length < 2 || clean.length > 200) throw new Error('Enter a place name between 2 and 200 characters.');
    const key = fold(clean);
    // Prune short-lived state to keep long-running desktop sessions bounded.
    const now = this.now().getTime();
    for (const cache of [this.searches, this.pending, this.resolutions, this.weather]) for (const [id, item] of cache) if (now - item.at > 600000) cache.delete(id);
    let cached = this.searches.get(key);
    if (!cached) {
      const operation = this.searchQueue.catch(() => {}).then(async () => {
        signal?.throwIfAborted();
        const existing = this.searches.get(key); if (existing) return existing;
        await pause(Math.max(0, this.minInterval - (Date.now() - this.lastSearchStart)), signal);
        this.lastSearchStart = Date.now();
        const url = new URL('https://nominatim.openstreetmap.org/search');
        url.search = new URLSearchParams({ q: clean, format: 'jsonv2', addressdetails: '1', limit: '6', 'accept-language': 'en' }).toString();
        const parsed = locationSchema.safeParse(await this.json(url, 'Nominatim', signal));
        if (!parsed.success) throw new Error('Nominatim returned invalid location data. Please retry.');
        const candidates: LocationCandidate[] = parsed.data.map(row => {
          const latitude = Number(row.lat), longitude = Number(row.lon);
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error('Nominatim returned invalid location coordinates.');
          return { id: `${row.osm_type}:${row.osm_id}`, name: row.name ?? row.display_name.split(',')[0], label: row.display_name, latitude, longitude, country: row.address?.country ?? '', region: row.address?.state ?? '', importance: row.importance ?? 0 };
        }).sort((a, b) => b.importance - a.importance);
        const unique = candidates.filter((c, i) => !candidates.slice(0, i).some(p => fold(c.name) === fold(p.name) && c.country === p.country && Math.abs(c.latitude - p.latitude) < 0.1 && Math.abs(c.longitude - p.longitude) < 0.1));
        const value = { candidates: unique, at: this.now().getTime() }; this.searches.set(key, value); return value;
      });
      this.searchQueue = operation; cached = await operation;
    }
    const candidates = cached.candidates;
    if (!candidates.length) return { status: 'not_found', candidates, message: 'No matching location found. Please include a city, region, or country.' };
    for (const location of candidates) this.pending.set(location.id, { location, at: now });
    const first = candidates[0];
    const exact = fold(first.name) === key.split(',')[0].trim();
    const dominant = exact && first.importance - (candidates[1]?.importance ?? 0) >= 0.15;
    if (candidates.length === 1 || dominant) return { status: 'resolved', candidates, resolutionId: this.acceptCandidate(first.id).resolutionId };
    return { status: 'clarification_required', candidates, message: 'Which location did you mean? Please select a place or add its region/country.' };
  }
  acceptCandidate(id: string): { location: LocationCandidate; resolutionId: string } {
    const selected = this.pending.get(id);
    if (!selected || this.now().getTime() - selected.at > 600000) throw new Error('Please search again and select a returned location.');
    const resolutionId = crypto.randomUUID(); this.resolutions.set(resolutionId, selected);
    return { location: selected.location, resolutionId };
  }
  async getWeather(args: { resolutionId: string; latitude: number; longitude: number; units: UnitSystem; date: DateRequest }, signal?: AbortSignal): Promise<WeatherResult> {
    signal?.throwIfAborted();
    const accepted = this.resolutions.get(args.resolutionId);
    if (!accepted || this.now().getTime() - accepted.at > 600000) throw new Error('Resolve and select an accepted location before requesting weather.');
    if (Math.abs(accepted.location.latitude - args.latitude) > 0.00001 || Math.abs(accepted.location.longitude - args.longitude) > 0.00001) throw new Error('Weather coordinates do not match the accepted location.');
    const key = `${args.latitude}:${args.longitude}:${args.units}`;
    let entry = this.weather.get(key);
    if (!entry || this.now().getTime() - entry.at > 120000) {
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.search = new URLSearchParams({ latitude: String(args.latitude), longitude: String(args.longitude), timezone: 'auto', forecast_days: '16', temperature_unit: args.units === 'metric' ? 'celsius' : 'fahrenheit', wind_speed_unit: args.units === 'metric' ? 'kmh' : 'mph', precipitation_unit: args.units === 'metric' ? 'mm' : 'inch', current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,precipitation', daily: 'temperature_2m_min,temperature_2m_max,weather_code,precipitation_probability_max,precipitation_sum,sunrise,sunset' }).toString();
      entry = { at: this.now().getTime(), raw: await this.json(url, 'Open-Meteo', signal) };
      // Validate before caching; unavailable dates must not poison the response cache.
      normalizeWeather(entry.raw, accepted.location, args.units, { relative: 0 }, this.now());
      this.weather.set(key, entry);
    }
    const result = normalizeWeather(entry.raw, accepted.location, args.units, args.date, this.now());
    result.retrievedAt = new Date(entry.at).toISOString(); return result;
  }
}
