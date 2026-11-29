// Renderer presentation helpers. Date logic, validation, and answer formatting live in Python.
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
