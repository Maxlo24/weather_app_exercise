import type { WeatherResult } from "../src/shared/types";
export const paris = { id: 'osm:1', name: 'Paris', label: 'Paris, Île-de-France, France', latitude: 48.8535, longitude: 2.3484, country: 'France', region: 'Île-de-France', importance: 0.9 };
// Hand-authored wire result for renderer tests; backend normalization is tested in Python.
export const weatherResult: WeatherResult = {
  id: 'fixture-weather', location: paris, timezone: 'Europe/Paris', requestedDate: '2026-11-30', retrievedAt: '2026-11-29T09:15:00.000Z', source: 'Open-Meteo', unitSystem: 'metric',
  units: { temperature: '°C', wind: 'km/h', precipitation: 'mm' },
  current: { time: '2026-11-29T10:00', temperature: 8.5, feelsLike: 6.2, humidity: 72, code: 3, wind: 12, precipitation: 0 },
  days: [
    { date: '2026-11-29', low: 4, high: 10, code: 3, rainProbability: 0, precipitation: 0, sunrise: '2026-11-29T08:20', sunset: '2026-11-29T17:00' },
    { date: '2026-11-30', low: 5, high: 11, code: 61, rainProbability: 80, precipitation: 2.4, sunrise: '2026-11-30T08:22', sunset: '2026-11-30T17:00' },
    { date: '2026-12-01', low: 3, high: 9, code: 1, rainProbability: null, precipitation: null, sunrise: '2026-12-01T08:23', sunset: '2026-12-01T16:59' }
  ]
};
