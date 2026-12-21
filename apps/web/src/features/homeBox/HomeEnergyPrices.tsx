import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeEnergyPriceQuarter,
  type HomeEnergyPricesView,
  homeEnergyWords,
  homePowers,
} from '@whombat/client/home-box-app';
import { type HomeEnergyPricesState, useHomeEnergyPrices } from '@whombat/client/home-box-app/react';
import { ChevronLeft, ChevronRight, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { EnergySettings } from './HomeEnergyPeriod';
import s from './HomeEnergyPrices.module.css';
import styles from './HomeSection.module.css';

type Words = HomeEnergyPricesState['words'];

export function HomeEnergyPrices({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const connected = here.state.phase === 'open';
  const prices = useHomeEnergyPrices(here.app, {
    box: here.box,
    connecting: here.state.phase === 'connecting',
    version: here.version,
    connected,
    locale: o.locale,
  });
  const { words: w, view, error, loading } = prices;
  const admin = connected && homePowers(here.role ?? 'member').setUp;
  if (!prices.supported) return null;
  return (
    <section className={cx(styles.card, s.prices)} aria-label={w.title} data-home-energy-prices="">
      <header className={s.head}>
        <div>
          <h2>{w.title}</h2>
          <small>{w.zone}</small>
        </div>
        <div className={s.actions}>
          <Button
            aria-label={w.refresh}
            title={w.refresh}
            className={s.icon}
            variant="ghost"
            onClick={prices.refresh}
            disabled={!connected || prices.refreshing}
          >
            <Icon icon={RefreshCw} size={17} />
          </Button>
          {admin ? <PriceSettings key={here.role} here={here} today={prices.today} o={o} /> : null}
        </div>
      </header>
      {error ? (
        <p className={s.warning} role="alert">
          {error}
        </p>
      ) : null}
      {!view && loading ? <p role="status">{w.loading}</p> : null}
      {prices.fixed ? (
        <p>
          <strong>{prices.fixed.headline}</strong> · {prices.fixed.detail}
        </p>
      ) : null}
      {view?.status === 'disabled' ? (
        <p role="status">
          {view.statusText} {w.enableHint}
        </p>
      ) : view ? (
        <>
          <div className={s.overview}>
            <LiveQuarter title={w.now} remaining={view.remaining} quarter={view.current} w={w} />
            <LiveQuarter title={w.next} quarter={view.next} w={w} />
            <div className={s.windows}>
              <h3>{w.cheapest}</h3>
              {view.windows.length ? (
                <>
                  <ul>
                    {view.windows.map((win) => (
                      <li key={win.hours} data-home-price-window={win.hours}>
                        <span>
                          <b>{win.duration}</b> · {win.range}
                        </span>
                        <strong>{win.price}</strong>
                      </li>
                    ))}
                  </ul>
                  <small>{w.windowNote}</small>
                </>
              ) : (
                <p>{w.noWindow}</p>
              )}
            </div>
          </div>
          <PriceDay prices={prices} />
          <p role="status" className={s.coverage}>
            {loading ? w.loading : view.statusText}
            {!loading && view.settlementText ? ` ${view.settlementText}` : null}
          </p>
          {view.selected ? <PriceChart view={view} w={w} select={prices.select} /> : null}
          <footer className={s.source}>
            <div>
              {w.source} ·{' '}
              <a href={view.source.url} target="_blank" rel="noreferrer">
                {view.source.attribution}
              </a>
              {' · '}
              <a href={view.source.licenseUrl} target="_blank" rel="noreferrer">
                {view.source.license}
              </a>
            </div>
            <div>{w.derived}</div>
            <div>{[view.fetched, view.asOf].filter(Boolean).join(' · ')}</div>
          </footer>
        </>
      ) : null}
    </section>
  );
}

/** Losing the session or admin role closes the editor, including any unsaved changes. */
function PriceSettings({ here, today, o }: { here: HomeBoxHere; today: string; o: HomeViewOptions }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)} data-home-energy-settings="">
        <Icon icon={SlidersHorizontal} size={16} />
        {homeEnergyWords(o.locale).settings.open}
      </Button>
      {open ? (
        <EnergySettings open app={here.app} contract={{ here, today }} o={o} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function LiveQuarter({
  title,
  quarter,
  remaining,
  w,
}: {
  title: string;
  quarter: HomeEnergyPriceQuarter | null;
  remaining?: string | null;
  w: Words;
}) {
  return (
    <div data-home-price-live={quarter?.start}>
      <h3>
        {title}
        {remaining ? <small>{remaining}</small> : null}
      </h3>
      {quarter ? (
        <>
          <small>{quarter.range}</small>
          <Rates quarter={quarter} />
          {quarter.notes.length ? <small className={s.warning}>{quarter.notes.join(' ')}</small> : null}
        </>
      ) : (
        <p>{w.unknown}</p>
      )}
    </div>
  );
}

function Rates({ quarter }: { quarter: HomeEnergyPriceQuarter }) {
  return (
    <dl className={s.rates}>
      {quarter.rates.map((rate) => (
        <div key={rate.key} data-home-price-rate={rate.key}>
          <dt>
            <i style={{ background: `var(--${rate.swatch})` }} />
            {rate.name}
          </dt>
          <dd>{rate.text}</dd>
        </div>
      ))}
    </dl>
  );
}

function PriceDay({ prices }: { prices: HomeEnergyPricesState }) {
  const { words: w, tab, day, view } = prices;
  const [invalid, setInvalid] = useState(false);
  const step = (by: -1 | 1) => setInvalid(!prices.step(by));
  return (
    <>
      <div className={s.day}>
        <SegmentedControl
          variant="soft"
          className={s.tabs}
          label={w.day}
          options={(['today', 'tomorrow', 'history'] as const).map((value) => ({ value, label: w[value] }))}
          value={tab}
          onChange={(value) => {
            setInvalid(false);
            prices.setTab(value);
          }}
        />
        <div className={s.actions}>
          <Button aria-label={w.previousDay} className={s.icon} onClick={() => step(-1)}>
            <Icon icon={ChevronLeft} size={18} />
          </Button>
          {tab === 'history' ? (
            <input
              type="date"
              aria-label={w.day}
              aria-invalid={invalid || undefined}
              value={day}
              max={prices.tomorrow}
              onChange={(event) => setInvalid(!prices.showDay(event.target.value))}
            />
          ) : (
            <b>{view?.date}</b>
          )}
          <Button
            aria-label={w.nextDay}
            className={s.icon}
            disabled={!prices.hasNextDay}
            onClick={() => step(1)}
          >
            <Icon icon={ChevronRight} size={18} />
          </Button>
        </div>
      </div>
      {tab !== 'today' ? (
        <div>
          <Button
            variant="link"
            onClick={() => {
              setInvalid(false);
              prices.setTab('today');
            }}
          >
            {w.follow}
          </Button>
        </div>
      ) : null}
      {invalid ? (
        <p role="alert" className={s.warning}>
          {w.invalidDay}
        </p>
      ) : null}
    </>
  );
}

/** A quarter is flat for its entire width. Start a new path after each missing price. */
function stepPath(values: (number | null)[], y: (value: number) => number) {
  return values
    .map((value, i) =>
      value === null ? '' : `${values[i - 1] == null ? 'M' : 'L'}${i} ${y(value)}H${i + 1}`,
    )
    .join('');
}

function PriceChart({
  view,
  w,
  select,
}: {
  view: HomeEnergyPricesView;
  w: Words;
  select: HomeEnergyPricesState['select'];
}) {
  const { chart, selected, selectedIndex: index, quarters, currentIndex } = view;
  if (!selected) return null;
  const count = quarters.length;
  // A gap can affect a whole hour, while a conditional credit can be missing on its own.
  const priced = (key: 'import' | 'export') =>
    quarters.filter((q) => q.rates.some((r) => r.key === key && r.value !== null)).length;
  const imports = priced('import');
  const exports = priced('export');
  const x = (i: number) => `${(i / count) * 100}%`;
  const y = (v: number) => ((chart.max - v) / (chart.max - chart.min)) * 100;
  return (
    <div className={s.chart}>
      {view.settlement && (imports < view.count || exports < view.count) ? (
        <small className={s.missing}>
          {w.import} · {imports}/{count} · {w.export} · {exports}/{count}
        </small>
      ) : null}
      <div className={s.plot}>
        {chart.ticks.map((value) => (
          <div key={value} className={cx(s.grid, value === 0 && s.zero)} style={{ top: `${y(value)}%` }}>
            <span>{chart.formatValue(value)}</span>
          </div>
        ))}
        <svg
          aria-hidden="true"
          width="100%"
          height="100%"
          viewBox={`0 0 ${count} 100`}
          preserveAspectRatio="none"
        >
          {chart.series.map((series) => (
            <path
              key={series.key}
              d={stepPath(series.values, y)}
              stroke={`var(--${series.swatch})`}
              fill="none"
              vectorEffect="non-scaling-stroke"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          ))}
        </svg>
        {chart.timeTicks.map((tick) => (
          <span key={tick.index} className={s.time} style={{ left: x(tick.index) }}>
            {tick.label}
          </span>
        ))}
        {currentIndex >= 0 && currentIndex !== index ? (
          <div className={s.now} style={{ left: x(currentIndex + 0.5) }} />
        ) : null}
        <div className={s.cursor} style={{ left: x(index + 0.5) }}>
          {selected.rates.map((rate) =>
            rate.value === null ? null : (
              <i key={rate.key} style={{ top: `${y(rate.value)}%`, background: `var(--${rate.swatch})` }} />
            ),
          )}
        </div>
        <input
          type="range"
          min={0}
          max={count - 1}
          value={index}
          aria-label={chart.label}
          aria-valuetext={selected.label}
          onChange={(event) => select(event.target.valueAsNumber)}
        />
      </div>
      <div className={s.detail} data-home-price-selected={selected.start}>
        <div className={s.actions}>
          <Button
            className={s.icon}
            aria-label={w.previousQuarter}
            disabled={index === 0}
            onClick={() => select(index - 1)}
          >
            <Icon icon={ChevronLeft} size={18} />
          </Button>
          <div aria-live="polite">
            <small>{w.quarter}</small>
            <b>{selected.range}</b>
          </div>
          <Button
            className={s.icon}
            aria-label={w.nextQuarter}
            disabled={index === count - 1}
            onClick={() => select(index + 1)}
          >
            <Icon icon={ChevronRight} size={18} />
          </Button>
        </div>
        <Rates quarter={selected} />
        {currentIndex >= 0 && currentIndex !== index ? (
          <Button variant="link" onClick={() => select(null)}>
            {w.follow}
          </Button>
        ) : null}
      </div>
      {selected.notes.length ? <p className={s.notes}>{selected.notes.join(' ')}</p> : null}
    </div>
  );
}
