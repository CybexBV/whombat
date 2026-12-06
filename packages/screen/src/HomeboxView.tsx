/**
 * A paired Home box's widget on a screen (Whombat home.md HOM-17; the design's kitchen wall screen): its view as the
 * runtime worded it, drawn in the form its cells have room for. One row high it is its big value and a line; higher
 * it adds the rows (a room's lights, the blinds, a room each) and Energy now's figures with where the power comes
 * from. A light that is on is lit in the chart's orange, never a status colour. It only reads: nothing here switches.
 */
import type { CSSProperties } from 'react';
import { fitFont, rowsThatFit } from './forms';
import hb from './homebox.module.css';
import { cx, Header, IconTile, keyed } from './parts';
import type {
  DeskHomeboxFigure,
  DeskHomeboxRow,
  DeskHomeboxShare,
  DeskHomeboxSign,
  DeskHomeboxView,
} from './types';
import s from './widgets.module.css';

/** The header: Home's sign (a door's own for a door), the widget's title, and what it says beside it. */
export function HomeboxHeader({ v }: { v: DeskHomeboxView }) {
  return (
    <Header
      mark={<IconTile name={v.show === 'door' ? 'door' : 'home'} />}
      name={v.title}
      right={v.asOf ?? v.side}
    />
  );
}

/** The big value: “21.8 °C” with “49 %” after it; a word (“Connected”) a little smaller than a figure. */
function Big({ v, width, small }: { v: DeskHomeboxView; width: number; small: boolean }) {
  const big = v.big;
  if (!big) return null;
  const value = big.unit ? `${big.value} ${big.unit}` : big.value;
  const max = big.unit ? (small ? 30 : 34) : small ? 24 : 28;
  const room = big.rest ? width - 70 : width;
  return (
    <div className={hb.bigRow}>
      <span className={hb.big} style={{ fontSize: fitFont(value, room, max) }}>
        {value}
      </span>
      {big.rest ? <span className={hb.rest}>{big.rest}</span> : null}
    </div>
  );
}

function Row({ r }: { r: DeskHomeboxRow }) {
  return (
    <div className={s.rw}>
      {r.lit !== undefined ? <span className={hb.light} data-on={r.lit || undefined} /> : null}
      <span className={cx(s.rwL, hb.rowTitle)}>{r.title}</span>
      <span className={hb.value} data-on={r.lit === true || undefined}>
        {r.value}
      </span>
    </div>
  );
}

const SIGN_PATHS: Record<DeskHomeboxSign, string> = {
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  battery:
    'M5 7.5h12a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM21.5 11v2M6.5 10.5v3M9.5 10.5v3',
  grid: 'M8.5 21 12 3l3.5 18M6 8h12M5 13.5h14M9.4 13.5l5.2 5M14.6 13.5l-5.2 5',
  using: 'M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z',
};

function Sign({ sign }: { sign: DeskHomeboxSign }) {
  return (
    <svg
      className={hb.sign}
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={SIGN_PATHS[sign]} />
    </svg>
  );
}

function Figures({ figures, inline }: { figures: DeskHomeboxFigure[]; inline: boolean }) {
  return (
    <div className={cx(hb.figures, inline && hb.figuresInline)}>
      {figures.map((f) => (
        <div key={f.sign} className={hb.figure}>
          <span className={hb.figureLabel}>
            <Sign sign={f.sign} />
            {f.label}
          </span>
          <span className={hb.figureValue}>{f.value}</span>
        </div>
      ))}
    </div>
  );
}

/** Where the power comes from: one bar in parts, the first part's words on the left and the last's on the right. */
function Share({ share }: { share: DeskHomeboxShare }) {
  const parts = share.parts.filter((p) => p.pct > 0);
  const first = share.parts[0];
  const last = share.parts.length > 1 ? share.parts[share.parts.length - 1] : undefined;
  return (
    <div className={hb.share}>
      <span className={hb.shareLabel}>{share.label}</span>
      <div className={hb.bar}>
        {parts.map((p) => (
          <span
            key={p.sign}
            className={hb.part}
            data-sign={p.sign}
            style={{ flexGrow: p.pct } as CSSProperties}
          />
        ))}
      </div>
      <div className={hb.legend}>
        {first ? <span>{first.label}</span> : null}
        {last ? <span>{last.label}</span> : null}
      </div>
    </div>
  );
}

export function HomeboxBody({
  v,
  w,
  h,
  pw,
  ph,
}: {
  v: DeskHomeboxView;
  w: number;
  h: number;
  pw: number;
  ph: number;
}) {
  const rows = v.rows ?? [];
  const width = pw - 36;
  // One row high: the big value and its line, Energy now's first figures, or how many are on and which.
  if (h <= 1) {
    if (v.figures?.length)
      return (
        <>
          <HomeboxHeader v={v} />
          <Figures figures={v.figures.slice(0, w >= 4 ? 4 : 2)} inline />
        </>
      );
    const lit = rows.filter((r) => r.lit).map((r) => r.title);
    const line = v.big
      ? v.line
      : (lit.length > 0 ? lit : rows.map((r) => `${r.title} ${r.value}`)).join(', ');
    return (
      <>
        <HomeboxHeader v={v} />
        {v.big ? (
          <Big v={v} width={width} small />
        ) : (
          <div className={hb.big} style={{ fontSize: 24, marginTop: 8 }}>
            {v.side ?? v.empty ?? ''}
          </div>
        )}
        {line ? <div className={s.d}>{line}</div> : null}
      </>
    );
  }
  if (v.figures?.length)
    return (
      <>
        <HomeboxHeader v={v} />
        <Figures figures={v.figures} inline={false} />
        {v.share && ph >= 260 ? <Share share={v.share} /> : null}
      </>
    );
  // The header, the big value and its line take this much; the rows have the rest.
  const used = 54 + (v.big ? 50 : 0) + (v.line ? 26 : 0);
  const max = rowsThatFit(ph, used, 38);
  return (
    <>
      <HomeboxHeader v={v} />
      <Big v={v} width={width} small={false} />
      {v.line ? <div className={cx(s.d, hb.line)}>{v.line}</div> : null}
      {rows.length > 0 ? (
        <div className={cx(s.rows, v.big && hb.rowsLow)}>
          {keyed(rows.slice(0, max), (r) => r.title).map(([key, r]) => (
            <Row key={key} r={r} />
          ))}
        </div>
      ) : !v.big ? (
        <div className={s.empty}>{v.empty ?? ''}</div>
      ) : null}
    </>
  );
}
