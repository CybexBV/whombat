/** The charger's bars: the power of this charge, the price of the coming hours and the energy of each day. */
import type { ChargerBar, ChargerKey, ChargerMark, ChargerPriceChart } from '@whombat/client/home-box-app';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import s from './HomeCharger.module.css';

const at = (side: 'left' | 'bottom', percent: number): CSSProperties => ({ [side]: `${percent}%` });

function Frame({
  ticks,
  marks,
  height,
  spoken,
  thin = false,
  children,
}: {
  ticks: readonly ChargerMark[];
  marks: readonly ChargerMark[];
  height: number;
  spoken: string;
  /** Leaves out every other mark where the chart is narrow. */
  thin?: boolean;
  children: ReactNode;
}) {
  return (
    <div role="img" aria-label={spoken}>
      <div className={s.chart} style={{ height }}>
        {ticks.map((t) => (
          <span key={t.label} className={s.line} style={at('bottom', t.at)}>
            <span>{t.label}</span>
          </span>
        ))}
        {children}
      </div>
      <div className={cx(s.marks, thin && s.thin)}>
        {marks.map((m) => (
          <span key={m.at} style={at('left', m.at)}>
            {m.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function Keys({ keys }: { keys: readonly ChargerKey[] }) {
  if (keys.length === 0) return null;
  return (
    <span className={s.keys}>
      {keys.map((k) => (
        <span key={k.paint}>
          <i style={{ background: `var(--${k.paint})` }} />
          {k.label}
        </span>
      ))}
    </span>
  );
}

export function StackBars({
  bars,
  ticks,
  marks,
  height,
  spoken,
  thin,
}: {
  bars: readonly ChargerBar[];
  ticks: readonly ChargerMark[];
  marks: readonly ChargerMark[];
  height: number;
  spoken: string;
  thin?: boolean;
}) {
  return (
    <Frame ticks={ticks} marks={marks} height={height} spoken={spoken} {...(thin && { thin })}>
      <div className={cx(s.bars, bars.length > 48 && s.dense)}>
        {bars.map((b) => (
          <span key={b.key}>
            {b.parts.map((p) => (
              <i key={p.paint} style={{ height: `${p.height}%`, background: `var(--${p.paint})` }} />
            ))}
          </span>
        ))}
      </div>
    </Frame>
  );
}

export function PriceBars({ chart }: { chart: ChargerPriceChart }) {
  const [over, setOver] = useState<string | null>(null);
  const shown = chart.bars.find((b) => b.key === over)?.label ?? chart.now;
  return (
    <>
      <div className={s.rowHead}>
        <span className={s.rowTitle}>{chart.title}</span>
        <b>{shown}</b>
      </div>
      <Frame ticks={chart.ticks} marks={chart.marks} height={116} spoken={chart.spoken}>
        <div className={s.bars} onPointerLeave={() => setOver(null)}>
          {chart.bars.map((b) => (
            <span
              key={b.key}
              className={cx(s.hour, b.out && s.out)}
              onPointerEnter={() => setOver(b.key)}
              onPointerDown={() => setOver(b.key)}
            >
              {b.bar ? (
                <i className={s.price} style={{ bottom: `${b.bar.bottom}%`, height: `${b.bar.height}%` }}>
                  {b.picked.map(([from, to]) => (
                    <u key={from} style={{ left: `${from}%`, width: `${to - from}%` }} />
                  ))}
                </i>
              ) : null}
            </span>
          ))}
        </div>
        {chart.ready ? (
          <span
            className={cx(s.ready, chart.ready.at > 80 && s.readyLeft)}
            style={at('left', chart.ready.at)}
          >
            <span>{chart.ready.label}</span>
          </span>
        ) : null}
      </Frame>
      {chart.sub || chart.until ? (
        <p className={s.small}>{[chart.sub, chart.until].filter(Boolean).join(' ')}</p>
      ) : null}
    </>
  );
}
