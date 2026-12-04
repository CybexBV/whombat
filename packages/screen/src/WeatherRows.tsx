/**
 * The weather widget's rows (Whombat weather-news.md): the next hours as columns and the days ahead as rows, which
 * `<WidgetView>`'s weather form puts under the sky now.
 */
import { weatherHourPicks } from './forms';
import { cx, useEnv } from './parts';
import type { DeskWeatherView } from './types';
import { WeatherIcon } from './WeatherIcon';
import { weatherAmountText } from './weather';
import s from './widgets.module.css';
import { clockText, fillWords, screenWords, weekdayText } from './words';

export const degrees = (t: number, locale?: string) => `${weatherAmountText(t, locale)}°`;

/** The next hours as columns: “Now”, then each hour's time, its sign and its temperature (and its rain, with `rain`). */
export function WeatherHours({ v, inner, rain }: { v: DeskWeatherView; inner: number; rain?: boolean }) {
  const { timeZone, locale } = useEnv();
  const words = screenWords(locale);
  const picks = weatherHourPicks(v.hours.length, inner);
  return (
    <div className={s.wxHours} style={{ gridTemplateColumns: `repeat(${picks.length}, minmax(0, 1fr))` }}>
      {picks.map((i, n) => {
        const hour = v.hours[i];
        if (!hour) return null;
        const wet = rain && hour.rainMm !== undefined && hour.rainMm >= 0.1;
        return (
          <div key={hour.at} className={s.wxHour}>
            <span className={s.wxAt}>
              {n === 0 ? words.weather.now : clockText(Date.parse(hour.at), timeZone, locale)}
            </span>
            <WeatherIcon symbol={hour.symbol} size={28} />
            <b>{degrees(hour.temp, locale)}</b>
            {rain && (
              <span className={s.wxWet}>
                {wet
                  ? fillWords(words.weather.rain, { mm: weatherAmountText(hour.rainMm ?? 0, locale) })
                  : ''}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The days ahead as rows: the day, its sign, its rain, its lowest and highest on the week's scale. */
export function WeatherDays({ v, max, inner }: { v: DeskWeatherView; max: number; inner: number }) {
  const { locale } = useEnv();
  const words = screenWords(locale);
  // A narrow card leaves the rain out rather than squeeze it.
  const rain = inner >= 420;
  const days = v.days.slice(0, max);
  const lo = Math.min(...v.days.map((d) => d.low));
  const hi = Math.max(...v.days.map((d) => d.high));
  const span = hi - lo || 1;
  return (
    <div className={s.wxDays}>
      {days.map((d, i) => (
        <div key={d.date} className={cx(s.wxDay, !rain && s.wxDayDry)}>
          <span className={s.wxDayName}>{i === 0 ? words.weather.today : weekdayText(d.date, locale)}</span>
          <WeatherIcon symbol={d.symbol} size={26} />
          {rain && (
            <span className={s.wxWet}>
              {d.rainMm !== undefined && d.rainMm >= 0.1
                ? fillWords(words.weather.rain, { mm: weatherAmountText(d.rainMm, locale) })
                : ''}
            </span>
          )}
          <span className={s.wxLow}>{degrees(d.low, locale)}</span>
          <span className={s.wxRange} aria-hidden="true">
            <i
              className={s.wxSpan}
              style={{ left: `${((d.low - lo) / span) * 100}%`, right: `${((hi - d.high) / span) * 100}%` }}
            />
          </span>
          <b className={s.wxHigh}>{degrees(d.high, locale)}</b>
        </div>
      ))}
    </div>
  );
}
