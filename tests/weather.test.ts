import { describe, expect, it } from 'vitest';
import { localDate, resolveDate, normalizeWeather, formatWeatherAnswer } from '../src/shared/weather';
import { paris, weatherFixture } from './fixtures';
const now = new Date('2026-11-29T09:15:00Z');

describe('location calendar and validated weather', () => {
  it('uses the location calendar across UTC midnight and year rollover', () => {
    expect(localDate(new Date('2026-12-31T23:30:00Z'), 'Asia/Tokyo')).toBe('2027-01-01');
    expect(resolveDate({ relative: 1 }, new Date('2026-12-31T23:30:00Z'), 'America/New_York')).toBe('2027-01-01');
    expect(resolveDate({ relative: 1 }, new Date('2026-03-08T06:30:00Z'), 'America/New_York')).toBe('2026-03-09');
  });
  it('rejects impossible absolute dates', () => {
    expect(() => resolveDate({ absolute: '2026-02-30' }, now, 'Europe/Paris')).toThrow(/valid.*date/i);
  });
  it('keeps actual zero precipitation distinct from missing data', () => {
    const result = normalizeWeather(weatherFixture(), paris, 'metric', { relative: 1 }, now);
    expect(result.requestedDate).toBe('2026-11-30');
    expect(result.days[0].rainProbability).toBe(0);
    expect(result.days[2].rainProbability).toBeNull();
    expect(result.days[2].precipitation).toBeNull();
    expect(formatWeatherAnswer(result, 'rain')).toMatch(/forecast.*80%.*2.4 mm/is);
    expect(formatWeatherAnswer(result, 'rain')).toContain('2026-11-30');
    expect(result.retrievedAt).toBe('2026-11-29T09:15:00.000Z');
  });
  it('reports the available date range rather than fabricating a forecast', () => {
    expect(() => normalizeWeather(weatherFixture(), paris, 'metric', { absolute: '2027-01-01' }, now)).toThrow(/2026-11-29.*2026-12-01/);
    expect(() => normalizeWeather(weatherFixture(), paris, 'metric', { relative: -1 }, now)).toThrow(/past|histor/i);
  });
  it('rejects malformed arrays and missing required current conditions', () => {
    const raw = weatherFixture(); raw.daily.temperature_2m_min.pop();
    expect(() => normalizeWeather(raw, paris, 'metric', { relative: 0 }, now)).toThrow(/invalid|malformed/i);
    const missing = weatherFixture(); (missing.current.temperature_2m as unknown) = null;
    expect(() => normalizeWeather(missing, paris, 'metric', { relative: 0 }, now)).toThrow(/invalid|unavailable/i);
  });
  it.each(['2026-13-35T99:99', '2026-02-30T10:00', '2026-11-29T24:01'])('rejects invalid calendar/clock timestamps: %s', time => {
    const raw = weatherFixture(); raw.current.time = time;
    expect(() => normalizeWeather(raw, paris, 'metric', { relative: 0 }, now)).toThrow(/invalid/i);
  });
  it('uses returned imperial units in both the data and factual answer', () => {
    const raw = weatherFixture(); raw.current_units.temperature_2m = '°F'; raw.current_units.wind_speed_10m = 'mph'; raw.daily_units.temperature_2m_min = '°F'; raw.daily_units.temperature_2m_max = '°F'; raw.daily_units.precipitation_sum = 'inch'; raw.current_units.precipitation = 'inch'; raw.current.temperature_2m = 47.3;
    const result = normalizeWeather(raw, paris, 'imperial', { relative: 0 }, now);
    expect(result.units.temperature).toBe('°F');
    expect(formatWeatherAnswer(result, 'current')).toContain('47.3 °F');
    expect(formatWeatherAnswer(result, 'current')).toContain(paris.label);
  });
});
