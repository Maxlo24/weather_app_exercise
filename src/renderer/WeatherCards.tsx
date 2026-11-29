import { ArrowDown, ArrowUp, Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Droplets, MapPin, Sun, Wind } from 'lucide-react';
import type { WeatherResult } from '../shared/types';
import { conditions, valueWithUnit } from '../shared/weather';

export function WeatherIcon({ code, size = 28 }: { code: number | null; size?: number }) {
  const Icon = code === 0 ? Sun : code === 1 || code === 2 ? CloudSun : code === 3 ? Cloud : code === 45 || code === 48 ? CloudFog : code !== null && code >= 95 ? CloudLightning : code !== null && ((code >= 71 && code <= 77) || code === 85 || code === 86) ? CloudSnow : code !== null && code >= 61 ? CloudRain : code !== null && code >= 51 ? CloudDrizzle : Cloud;
  return <Icon size={size} strokeWidth={1.5} aria-hidden="true" />;
}
export function dateLabel(date: string, full = false) {
  return new Intl.DateTimeFormat('en', { weekday: full ? 'long' : 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}
export function WeatherCards({ result, saved = false }: { result: WeatherResult; saved?: boolean }) {
  const { current, units } = result;
  const selectedIndex = result.days.findIndex(d => d.date === result.requestedDate);
  const start = Math.max(0, selectedIndex - 3);
  const days = result.days.slice(start, Math.max(start + 5, selectedIndex + 1));
  return <div className="weather-card-grid">
    <section className="card current-card" aria-label="Current weather">
      <div className="card-heading"><h3>Current conditions</h3><span className="mini-tag">{saved ? 'Saved' : 'Now'}</span></div>
      <div className="current-date">{dateLabel(current.time.slice(0, 10))} <span>· {current.time.slice(11, 16)} local</span></div>
      <div className="temperature-row"><div className="big-temperature"><span>{Number(current.temperature.toFixed(1))}</span><sup>{units.temperature}</sup></div><div className="current-weather-icon"><WeatherIcon code={current.code} size={63} /></div></div>
      <div className="conditions-label">{conditions(current.code)}</div>
      <div className="feels-like">Feels like {valueWithUnit(current.feelsLike, units.temperature)}</div>
      <div className="weather-stats"><div><Wind size={16} /><span>Wind</span><strong>{valueWithUnit(current.wind, units.wind)}</strong></div><div><Droplets size={16} /><span>Humidity</span><strong>{valueWithUnit(current.humidity, '%')}</strong></div></div>
      <div className="card-footnote">{result.location.name} · {current.time.replace('T', ' ')}<br />{result.timezone} · Model-derived estimate</div>
    </section>
    <section className="card forecast-card" aria-label="Daily forecast">
      <div className="card-heading"><h3>Daily forecast</h3><span className="subtle-text">{days.length} days</span></div>
      <div className="forecast-caption">A look at what’s ahead <span>· {units.temperature}</span></div>
      <div className="forecast-list">{days.map(day => <div className={`forecast-row ${day.date === result.requestedDate ? 'selected' : ''}`} key={day.date} title={day.date}>
        <div className="forecast-day"><strong>{dateLabel(day.date).split(',')[0]}</strong><span>{day.date.slice(5)}</span></div>
        <div className="forecast-icon"><WeatherIcon code={day.code} size={24} /></div>
        <span className="rain-chance" title="Forecast precipitation probability"><Droplets size={12} />{day.rainProbability === null ? '—' : `${day.rainProbability}%`}</span>
        <div className="forecast-temperatures"><span>{day.low === null ? '—' : `${Number(day.low.toFixed(1))}°`}</span><strong>{day.high === null ? '—' : `${Number(day.high.toFixed(1))}°`}</strong></div>
      </div>)}</div>
      <div className="selected-forecast"><span className="forecast-for">Forecast for {result.requestedDate}</span><div><ArrowDown size={13} /> {valueWithUnit(result.days[selectedIndex].low, units.temperature)} <ArrowUp size={13} /> {valueWithUnit(result.days[selectedIndex].high, units.temperature)}</div><span>Precipitation: {valueWithUnit(result.days[selectedIndex].precipitation, units.precipitation)} · Forecasts may change</span></div>
    </section>
  </div>;
}
export function ResultHeading({ result, saved = false }: { result: WeatherResult; saved?: boolean }) {
  return <div className="result-heading"><div><div className="eyebrow"><span />YOUR WEATHER BRIEF</div><h2>{result.location.name}</h2><p><MapPin size={13} />{result.location.label}</p></div><div className="result-date"><span className="status-pill"><span className="status-dot" />{saved ? 'Saved result' : 'Latest available'}</span><div>{dateLabel(result.requestedDate)}</div></div></div>;
}
