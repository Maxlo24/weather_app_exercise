export const paris = { id: 'osm:1', name: 'Paris', label: 'Paris, Île-de-France, France', latitude: 48.8535, longitude: 2.3484, country: 'France', region: 'Île-de-France', importance: 0.9 };
export function weatherFixture() {
  return {
    timezone: 'Europe/Paris', utc_offset_seconds: 3600,
    current: { time: '2026-11-29T10:00', interval: 900, temperature_2m: 8.5, apparent_temperature: 6.2, relative_humidity_2m: 72, weather_code: 3, wind_speed_10m: 12, precipitation: 0 },
    current_units: { time: 'iso8601', temperature_2m: '°C', apparent_temperature: '°C', relative_humidity_2m: '%', weather_code: 'wmo code', wind_speed_10m: 'km/h', precipitation: 'mm' },
    daily: { time: ['2026-11-29', '2026-11-30', '2026-12-01'], temperature_2m_min: [4, 5, 3], temperature_2m_max: [10, 11, 9], weather_code: [3, 61, 1], precipitation_probability_max: [0, 80, null], precipitation_sum: [0, 2.4, null], sunrise: ['2026-11-29T08:20', '2026-11-30T08:22', '2026-12-01T08:23'], sunset: ['2026-11-29T17:00', '2026-11-30T17:00', '2026-12-01T16:59'] },
    daily_units: { time: 'iso8601', temperature_2m_min: '°C', temperature_2m_max: '°C', weather_code: 'wmo code', precipitation_probability_max: '%', precipitation_sum: 'mm', sunrise: 'iso8601', sunset: 'iso8601' }
  };
}
export const nominatimFixture = [{ place_id: 1, osm_type: 'relation', osm_id: 1, lat: '48.8535', lon: '2.3484', name: 'Paris', display_name: paris.label, type: 'administrative', class: 'boundary', addresstype: 'city', importance: 0.9, address: { city: 'Paris', state: 'Île-de-France', country: 'France', country_code: 'fr' } }];
