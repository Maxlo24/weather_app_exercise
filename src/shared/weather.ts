import { z } from 'zod';
import type { DateRequest, LocationCandidate, UnitSystem, WeatherIntent, WeatherResult } from './types';

export function localDate(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function resolveDate(request: DateRequest, now: Date, timezone: string): string {
  if ('absolute' in request && request.absolute !== undefined) {
    const value = request.absolute;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) !== value) throw new Error('Please use a valid calendar date (YYYY-MM-DD).');
    return value;
  }
  if (!Number.isInteger(request.relative) || Math.abs(request.relative!) > 3660) throw new Error('Please use a valid relative date.');
  const calendar = new Date(`${localDate(now, timezone)}T12:00:00Z`);
  calendar.setUTCDate(calendar.getUTCDate() + request.relative!);
  return calendar.toISOString().slice(0, 10);
}

const nullableNumber = z.number().finite().nullable();
const timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/).refine(value => {
  const calendar = new Date(`${value}Z`);
  return Number.isFinite(calendar.getTime()) && calendar.toISOString().startsWith(value);
}, 'Invalid calendar date or clock time');
const rawSchema = z.object({
  timezone: z.string().min(1),
  current: z.object({ time: timestamp, temperature_2m: z.number().finite(), apparent_temperature: nullableNumber.optional(), relative_humidity_2m: nullableNumber.optional(), weather_code: nullableNumber.optional(), wind_speed_10m: nullableNumber.optional(), precipitation: nullableNumber.optional() }),
  current_units: z.object({ temperature_2m: z.enum(['°C', '°F']), wind_speed_10m: z.enum(['km/h', 'mph']), precipitation: z.enum(['mm', 'inch']) }),
  daily: z.object({ time: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1).max(16), temperature_2m_min: z.array(nullableNumber), temperature_2m_max: z.array(nullableNumber), weather_code: z.array(nullableNumber).optional(), precipitation_probability_max: z.array(z.number().min(0).max(100).nullable()).optional(), precipitation_sum: z.array(z.number().nonnegative().nullable()).optional(), sunrise: z.array(timestamp.nullable()).optional(), sunset: z.array(timestamp.nullable()).optional() }),
  daily_units: z.object({ temperature_2m_min: z.string(), temperature_2m_max: z.string(), precipitation_sum: z.string().optional() })
});

export function normalizeWeather(raw: unknown, location: LocationCandidate, units: UnitSystem, date: DateRequest, now: Date): WeatherResult {
  const parsed = rawSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Open-Meteo returned invalid weather data; current conditions or forecasts are unavailable. Please retry.');
  const data = parsed.data;
  const expectedTemperature = units === 'metric' ? '°C' : '°F';
  if (data.current_units.temperature_2m !== expectedTemperature || data.daily_units.temperature_2m_min !== expectedTemperature || data.daily_units.temperature_2m_max !== expectedTemperature || data.current_units.wind_speed_10m !== (units === 'metric' ? 'km/h' : 'mph') || data.current_units.precipitation !== (units === 'metric' ? 'mm' : 'inch') || (data.daily_units.precipitation_sum && data.daily_units.precipitation_sum !== data.current_units.precipitation)) throw new Error('Open-Meteo returned invalid or inconsistent units. Please retry.');
  for (const values of Object.values(data.daily)) if (values.length !== data.daily.time.length) throw new Error('Open-Meteo returned malformed forecast arrays. Please retry.');
  const dates = data.daily.time;
  if (new Set(dates).size !== dates.length || dates.some((d, i) => (i > 0 && d <= dates[i - 1]) || resolveDate({ absolute: d }, now, data.timezone) !== d)) throw new Error('Open-Meteo returned invalid forecast dates.');
  const requestedDate = resolveDate(date, now, data.timezone);
  if (requestedDate < localDate(now, data.timezone)) throw new Error(`Historical weather is not supported. Available forecasts: ${dates[0]} to ${dates.at(-1)} (${data.timezone}).`);
  if (!dates.includes(requestedDate)) throw new Error(`That date is outside the available forecast range: ${dates[0]} to ${dates.at(-1)} (${data.timezone}).`);
  const current = data.current;
  return {
    id: crypto.randomUUID(), location, timezone: data.timezone, requestedDate, retrievedAt: now.toISOString(), source: 'Open-Meteo', unitSystem: units,
    units: { temperature: data.current_units.temperature_2m, wind: data.current_units.wind_speed_10m, precipitation: data.current_units.precipitation },
    current: { time: current.time, temperature: current.temperature_2m, feelsLike: current.apparent_temperature ?? null, humidity: current.relative_humidity_2m ?? null, wind: current.wind_speed_10m ?? null, precipitation: current.precipitation ?? null, code: current.weather_code ?? null },
    days: dates.map((date, index) => ({ date, low: data.daily.temperature_2m_min[index], high: data.daily.temperature_2m_max[index], code: data.daily.weather_code?.[index] ?? null, rainProbability: data.daily.precipitation_probability_max?.[index] ?? null, precipitation: data.daily.precipitation_sum?.[index] ?? null, sunrise: data.daily.sunrise?.[index] ?? null, sunset: data.daily.sunset?.[index] ?? null }))
  };
}

export function conditions(code: number | null): string {
  if (code === 0) return 'Clear sky';
  if (code === 1) return 'Mainly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code !== null && code >= 51 && code <= 57) return 'Drizzle';
  if (code !== null && ((code >= 61 && code <= 67) || (code >= 80 && code <= 82))) return 'Rain';
  if (code !== null && ((code >= 71 && code <= 77) || code === 85 || code === 86)) return 'Snow';
  if (code !== null && code >= 95 && code <= 99) return 'Thunderstorms';
  return 'Conditions unavailable';
}
export const valueWithUnit = (value: number | null, unit: string) => value === null ? 'Unavailable' : `${Number(value.toFixed(1))} ${unit}`;

export function formatWeatherAnswer(result: WeatherResult, intent: WeatherIntent): string {
  const { location, requestedDate, timezone, current, units } = result;
  const day = result.days.find(d => d.date === requestedDate)!;
  let answer: string;
  if (intent === 'current') {
    answer = `${location.label}\n\nIt’s ${valueWithUnit(current.temperature, units.temperature)}${current.feelsLike !== null ? `, feeling like ${valueWithUnit(current.feelsLike, units.temperature)}` : ''}. ${conditions(current.code)}. Current conditions are model-derived estimates, valid at ${current.time.replace('T', ' ')} (${timezone}).`;
  } else {
    answer = `${location.label} · ${requestedDate} (${timezone})\n\n`;
    if (intent === 'rain') {
      const rain = [day.rainProbability === null ? '' : `${day.rainProbability}% precipitation probability`, day.precipitation === null ? '' : `${valueWithUnit(day.precipitation, units.precipitation)} total precipitation`].filter(Boolean);
      answer += rain.length ? `Rain forecast: ${rain.join('; ')}. This is a forecast and may change.` : 'Rain forecast information is unavailable for this day; precipitation probability and amount were not supplied.';
    } else answer += `Forecast: ${conditions(day.code)}. Low ${valueWithUnit(day.low, units.temperature)}, high ${valueWithUnit(day.high, units.temperature)}.${day.rainProbability !== null ? ` Precipitation probability: ${day.rainProbability}%.` : ''}${day.precipitation !== null ? ` Total precipitation: ${valueWithUnit(day.precipitation, units.precipitation)}.` : ''} Forecasts may change.`;
  }
  return `${answer}\n\nSource: Open-Meteo · Retrieved ${result.retrievedAt.replace('T', ' ').replace('.000Z', ' UTC')}`;
}
