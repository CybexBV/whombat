/**
 * A dashboard's control widgets on the web (docs/design-handoff/home-dashboard-widgets/next.html, Overview): a tile for
 * one device, Smart alerts and Using power. What each shows and offers comes from `@whombat/client/home-box-app`
 * (`dashControls.ts`). A tile's tap sends only what the device takes from here, asks first for a door, gate or lock,
 * and stays greyed in a preview. The power filter is the viewer's own and lasts while the card is open; the tile's
 * look and the alert rules change in the dashboard's editor, which `configureWidget` opens for those who may.
 */
import {
  DASH_TILE_TONE_TOKENS,
  type DashAlertRow,
  type DashControlTileView,
  type DashPowerFilter,
  type DashPowerRow,
  type DashTileGlyph,
  type DashTileIcon,
  type DashTileTone,
  type DashWidgetSection,
  dashAlertsView,
  dashAlertsWidget,
  dashControlsKey,
  dashControlsWords,
  dashPowerFilterStart,
  dashPowerFilterWidget,
  dashPowerView,
  dashPowerWatts,
  dashTileView,
  dashTileWidget,
  fillWords,
} from '@whombat/client/home-box-app';
import {
  ArrowUp,
  Bed,
  BellRing,
  Blinds,
  ChevronDown,
  ChevronRight,
  Droplets,
  Fan,
  LampFloor,
  Lightbulb,
  ListFilter,
  Lock,
  LockOpen,
  type LucideIcon,
  Music,
  PanelsTopLeft,
  Pause,
  Play,
  Plug,
  ShieldCheck,
  Sofa,
  Speaker,
  ToggleRight,
  Wind,
  Zap,
} from 'lucide-react';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalDescription, ModalTitle } from '../../components/Modal';
import c from './ControlWidgets.module.css';
import type { DashCtx } from './dashboardSections';

/** The tile, Smart alerts and Using power widgets; any other kind draws nothing here. */
export function ControlWidgets({ widget, ctx }: { widget: DashWidgetSection; ctx: DashCtx }) {
  const tile = dashTileWidget(widget);
  if (tile) return <TileCard widget={tile} ctx={ctx} />;
  const alerts = dashAlertsWidget(widget);
  if (alerts) return <AlertsCard widget={alerts} ctx={ctx} />;
  const power = dashPowerFilterWidget(widget);
  if (power) return <PowerCard widget={power} ctx={ctx} />;
  return null;
}

/* Shared pieces --------------------------------------------------------------------------------------------------- */

const TILE_ICON: Record<DashTileIcon, LucideIcon> = {
  lamp: LampFloor,
  blinds: Blinds,
  fan: Fan,
  speaker: Speaker,
  bulb: Lightbulb,
  wind: Wind,
  music: Music,
  sofa: Sofa,
  bed: Bed,
  switch: ToggleRight,
};

const GLYPH_ICON: Partial<Record<DashTileGlyph, LucideIcon>> = {
  play: Play,
  pause: Pause,
  open: ArrowUp,
  close: ChevronDown,
  lock: Lock,
  unlock: LockOpen,
};

const toneStyle = (tone: DashTileTone | null): CSSProperties =>
  ({ '--tone': tone ? `var(--${DASH_TILE_TONE_TOKENS[tone]})` : 'var(--mut)' }) as CSSProperties;

function Mini({ icon, tone }: { icon: LucideIcon; tone: DashTileTone | null }) {
  return (
    <span className={c.mini} style={toneStyle(tone)} aria-hidden="true">
      <Icon icon={icon} size={19} />
    </span>
  );
}

function Card({
  kind,
  icon,
  title,
  side,
  children,
}: {
  kind: string;
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={c.card} data-dash-widget={kind} aria-label={title}>
      <div className={c.head}>
        <Icon icon={icon} size={21} />
        <h2>{title}</h2>
        {side ? <div className={c.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Foot({ icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className={c.tail}>
      <div className={c.foot}>
        <Icon icon={icon} size={16} />
        <span>{children}</span>
      </div>
    </div>
  );
}

function Sheet({
  open,
  title,
  line,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  line?: string | null;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Modal open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <div className={c.sheet}>
        <ModalTitle>{title}</ModalTitle>
        {line ? <ModalDescription className={c.sheetLine}>{line}</ModalDescription> : null}
        {children}
      </div>
    </Modal>
  );
}

/** The home's clock, read again each minute so a window open long enough turns into an alert. */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** What came of the last press of a tile, when it didn't go. */
function PressNote({ ctx, pressKey }: { ctx: DashCtx; pressKey: string }) {
  const p = ctx.press?.key === pressKey ? ctx.press : null;
  if (!p || (p.state !== 'failed' && p.state !== 'paused')) return null;
  return (
    <p className={cx(c.note, p.state === 'failed' && c.bad)} role="status">
      {p.state === 'paused' ? ctx.w.page.paused : ctx.w.page.failedAct}
    </p>
  );
}

/* A tile --------------------------------------------------------------------------------------------------------- */

function TileCard({ widget, ctx }: { widget: NonNullable<ReturnType<typeof dashTileWidget>>; ctx: DashCtx }) {
  const o = useMemo(() => ({ ...ctx.o, rooms: ctx.widgetRooms }), [ctx.o, ctx.widgetRooms]);
  const t = useMemo(() => dashTileView(widget, ctx.view, o), [widget, ctx.view, o]);
  const w = dashControlsWords(ctx.o.locale).tile;
  const [sheet, setSheet] = useState<'details' | 'ask' | null>(null);
  const pressKey = dashControlsKey('tile', t.key, 'tap');
  const still = ctx.canSwitch === false;
  const sending = ctx.press?.key === pressKey && ctx.press.state === 'sending';
  const send = () => {
    if (!t.send || still) return;
    ctx.act(pressKey, { kind: 'control', target: t.send.target, value: t.send.value });
    setSheet(null);
  };
  const tap = () => {
    if (t.tap === 'details' || !t.send) return setSheet('details');
    if (t.send.ask) return setSheet('ask');
    send();
  };
  const glyph = t.tap === 'details' ? ChevronRight : GLYPH_ICON[t.glyph];
  const lit = t.on === true;
  return (
    <article
      className={cx(c.tile, lit && c.on)}
      style={toneStyle(lit ? t.tone : null)}
      data-dash-widget="tile"
      data-dash-tile={t.key}
    >
      <button
        type="button"
        className={c.primary}
        aria-pressed={t.tap === 'control' ? lit : undefined}
        aria-busy={sending || undefined}
        disabled={t.tap === 'control' && (still || sending)}
        onClick={tap}
      >
        <span className={c.pair}>
          <Icon icon={TILE_ICON[t.icon]} size={25} />
          {glyph ? <Icon icon={glyph} size={19} /> : <span className={c.switch} aria-hidden="true" />}
        </span>
        <b>{t.title}</b>
      </button>
      <button
        type="button"
        className={c.more}
        aria-label={fillWords(w.details, { name: t.title })}
        onClick={() => setSheet('details')}
      >
        <span>{sending ? w.sending : t.line}</span>
        <Icon icon={ChevronRight} size={14} />
      </button>
      <PressNote ctx={ctx} pressKey={pressKey} />
      <Sheet open={sheet === 'details'} title={t.title} onClose={() => setSheet(null)}>
        <TileDetails
          t={t}
          ctx={ctx}
          still={still}
          sending={sending}
          onSend={() => (t.send?.ask ? setSheet('ask') : send())}
        />
      </Sheet>
      <Sheet
        open={sheet === 'ask'}
        title={t.send?.ask ?? t.title}
        line={w.askLine}
        onClose={() => setSheet(null)}
      >
        <div className={c.steps}>
          <button type="button" className={cx(c.btn, c.solid)} disabled={still || sending} onClick={send}>
            {t.send?.label}
          </button>
          <button type="button" className={c.btn} onClick={() => setSheet(null)}>
            {w.cancel}
          </button>
        </div>
      </Sheet>
    </article>
  );
}

function TileDetails({
  t,
  ctx,
  still,
  sending,
  onSend,
}: {
  t: DashControlTileView;
  ctx: DashCtx;
  still: boolean;
  sending: boolean;
  onSend: () => void;
}) {
  const w = dashControlsWords(ctx.o.locale).tile;
  return (
    <>
      <div className={c.flex}>
        <Mini icon={TILE_ICON[t.icon]} tone={t.tone} />
        <div>
          {t.room ? <b>{t.room}</b> : null}
          <small>{t.status}</small>
        </div>
      </div>
      {t.note ? <p>{t.note}</p> : null}
      {still && t.send ? <p>{w.still}</p> : null}
      <div className={c.steps}>
        {t.send ? (
          <button type="button" className={cx(c.btn, c.solid)} disabled={still || sending} onClick={onSend}>
            {sending ? w.sending : t.send.label}
          </button>
        ) : null}
        {ctx.configureWidget ? (
          <button type="button" className={c.btn} onClick={ctx.configureWidget}>
            {w.customise}
          </button>
        ) : null}
      </div>
    </>
  );
}

/* Smart alerts --------------------------------------------------------------------------------------------------- */

function AlertsCard({
  widget,
  ctx,
}: {
  widget: NonNullable<ReturnType<typeof dashAlertsWidget>>;
  ctx: DashCtx;
}) {
  const now = useMinute();
  const o = useMemo(() => ({ ...ctx.o, rooms: ctx.widgetRooms, now }), [ctx.o, ctx.widgetRooms, now]);
  const v = useMemo(() => dashAlertsView(widget, ctx.view, o), [widget, ctx.view, o]);
  const w = dashControlsWords(ctx.o.locale).alerts;
  const [open, setOpen] = useState<DashAlertRow | 'rules' | null>(null);
  const row = open && open !== 'rules' ? open : null;
  return (
    <Card
      kind="alerts"
      icon={BellRing}
      title={v.title}
      side={
        <button type="button" className={c.link} onClick={() => setOpen('rules')}>
          {w.rules}
        </button>
      }
    >
      {v.rows.map((r) => (
        <button
          key={r.key}
          type="button"
          className={cx(c.alert, r.state === 'unknown' && c.unknown)}
          style={toneStyle(r.tone)}
          aria-label={fillWords(w.rowSpoken, { name: r.name })}
          data-dash-alert={r.state}
          onClick={() => setOpen(r)}
        >
          <Mini icon={r.kind === 'contact' ? PanelsTopLeft : Droplets} tone={r.tone} />
          <span className={c.grow}>
            <b>{r.name}</b>
            {r.line ? <small>{r.line}</small> : null}
          </span>
          <Icon icon={ChevronRight} size={16} />
        </button>
      ))}
      {v.empty ? <div className={c.empty}>{v.empty}</div> : null}
      {v.foot ? <Foot icon={ShieldCheck}>{v.foot}</Foot> : null}
      <Sheet open={row !== null} title={row?.detailTitle ?? ''} onClose={() => setOpen(null)}>
        <p>{row?.detail}</p>
        <div className={c.steps}>
          <button type="button" className={cx(c.btn, c.solid)} onClick={() => setOpen(null)}>
            {w.done}
          </button>
        </div>
      </Sheet>
      <Sheet open={open === 'rules'} title={w.rulesTitle} onClose={() => setOpen(null)}>
        {v.ruleLines.length ? v.ruleLines.map((line) => <p key={line}>{line}</p>) : <p>{w.noRules}</p>}
        <div className={c.steps}>
          {ctx.configureWidget ? (
            <button
              type="button"
              className={cx(c.btn, c.solid)}
              onClick={() => {
                setOpen(null);
                ctx.configureWidget?.();
              }}
            >
              {w.change}
            </button>
          ) : null}
          <button type="button" className={c.btn} onClick={() => setOpen(null)}>
            {w.done}
          </button>
        </div>
      </Sheet>
    </Card>
  );
}

/* Using power ---------------------------------------------------------------------------------------------------- */

function PowerCard({
  widget,
  ctx,
}: {
  widget: NonNullable<ReturnType<typeof dashPowerFilterWidget>>;
  ctx: DashCtx;
}) {
  const o = useMemo(() => ({ ...ctx.o, rooms: ctx.widgetRooms }), [ctx.o, ctx.widgetRooms]);
  const [filter, setFilter] = useState<DashPowerFilter>(() => dashPowerFilterStart(widget));
  // A change in the editor starts the viewer's filter again from the widget's own.
  useEffect(() => setFilter(dashPowerFilterStart(widget)), [widget]);
  const v = useMemo(() => dashPowerView(widget, ctx.view, filter, o), [widget, ctx.view, filter, o]);
  const w = dashControlsWords(ctx.o.locale).power;
  const [open, setOpen] = useState<DashPowerRow | 'filter' | null>(null);
  const row = open && open !== 'filter' ? open : null;
  return (
    <Card
      kind="power_filter"
      icon={Plug}
      title={v.title}
      side={
        <button
          type="button"
          className={c.chip}
          aria-label={v.chipSpoken}
          aria-haspopup="dialog"
          onClick={() => setOpen('filter')}
        >
          <Icon icon={ListFilter} size={15} />
          {v.chip}
        </button>
      }
    >
      {v.rows.map((r) => (
        <button
          key={r.key}
          type="button"
          className={cx(c.item, c.power)}
          aria-label={r.spoken}
          onClick={() => setOpen(r)}
        >
          <Mini icon={Zap} tone={r.tone} />
          <span className={c.grow}>
            <b>{r.name}</b>
            <span className={c.meter} aria-hidden="true">
              <span style={{ ...toneStyle(r.tone), width: `${r.fill}%` }} />
            </span>
          </span>
          <span className={c.num}>{r.figure}</span>
        </button>
      ))}
      {v.empty ? <div className={c.empty}>{v.empty}</div> : null}
      <Foot icon={Zap}>{v.foot}</Foot>
      <Sheet open={row !== null} title={row?.name ?? ''} onClose={() => setOpen(null)}>
        {row ? (
          <div className={c.flex}>
            <Mini icon={Zap} tone={row.tone} />
            <div>
              <b>{row.room ?? w.noRoom}</b>
              <small>{row.detail}</small>
            </div>
          </div>
        ) : null}
        <div className={c.steps}>
          <button type="button" className={cx(c.btn, c.solid)} onClick={() => setOpen(null)}>
            {w.done}
          </button>
        </div>
      </Sheet>
      <Sheet open={open === 'filter'} title={w.filterTitle} onClose={() => setOpen(null)}>
        {open === 'filter' ? (
          <PowerFilterForm
            v={v}
            w={w}
            onApply={(next) => {
              setFilter(next);
              setOpen(null);
            }}
            onCancel={() => setOpen(null)}
          />
        ) : null}
      </Sheet>
    </Card>
  );
}

function PowerFilterForm({
  v,
  w,
  onApply,
  onCancel,
}: {
  v: ReturnType<typeof dashPowerView>;
  w: ReturnType<typeof dashControlsWords>['power'];
  onApply: (filter: DashPowerFilter) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [mode, setMode] = useState(v.filter.mode);
  const [watts, setWatts] = useState(String(v.filter.watts));
  const parsed = dashPowerWatts(watts);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'above' && parsed === null) return;
    onApply({ mode, watts: parsed ?? v.filter.watts });
  };
  return (
    <form className={c.form} onSubmit={submit}>
      <label htmlFor={`${id}-mode`}>
        {w.show}
        <select
          id={`${id}-mode`}
          value={mode}
          onChange={(e) => setMode(e.target.value as DashPowerFilter['mode'])}
        >
          {v.modes.map((m) => (
            <option key={m.mode} value={m.mode}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      {mode === 'above' ? (
        <label htmlFor={`${id}-watts`}>
          {w.limit}
          <input
            id={`${id}-watts`}
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            required
            value={watts}
            aria-invalid={parsed === null || undefined}
            onChange={(e) => setWatts(e.target.value)}
          />
        </label>
      ) : null}
      <div className={c.steps}>
        <button type="submit" className={cx(c.btn, c.solid)} disabled={mode === 'above' && parsed === null}>
          {w.apply}
        </button>
        <button type="button" className={c.btn} onClick={onCancel}>
          {w.cancel}
        </button>
      </div>
    </form>
  );
}
