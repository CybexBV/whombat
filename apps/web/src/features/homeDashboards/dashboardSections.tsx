/**
 * A dashboard page's sections on the web (docs/design-handoff/home-dashboards/, decisions 7–20 and 37): the greeting with
 * the mode chip, chips with All off, people, room tiles and rows, page rows, readings with today's line, lights with All lights, every
 * light on, scenes, blinds, climate, switches and a note. Energy and the charger are in `dashboardEnergy.tsx`. Every
 * control goes through the Home box's own calls; a value it can only read shows its reading.
 */

import { Link } from '@tanstack/react-router';
import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import type { HomeBoxApi } from '@whombat/client/home-box/api';
import type { DashboardView } from '@whombat/client/home-box-app';
import {
  type DashBlindView,
  type DashChipIcon,
  type DashChipView,
  type DashClimateView,
  type DashLightView,
  type DashSectionView,
  dashAllLights,
  dashLightToggle,
  type HomeAppApi,
  type HomeDashboardWords,
  homeModesSpoken,
  homeModesWords,
  homeModeView,
  homeMoveInLight,
  homeMoveInWords,
  type PlaceMode,
} from '@whombat/client/home-box-app';
import {
  type DashAct,
  type DashPress,
  type HomeMoveInTaps,
  useHomeDashboardSparks,
  useHomeMode,
  useHomeModeSet,
  useHomePresence,
} from '@whombat/client/home-box-app/react';
import {
  BatteryMedium,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  DoorOpen,
  Droplet,
  Flame,
  House,
  Lightbulb,
  type LucideIcon,
  Luggage,
  Minus,
  Moon,
  Plug,
  Plus,
  Power,
  Snowflake,
  Sun,
  Thermometer,
  Wind,
  Zap,
} from 'lucide-react';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { useRowMenu } from '../../app/shell/ContextMenu';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalDescription, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import { ChargerSection, EnergySection } from './dashboardEnergy';
import {
  Aic,
  DASH_ICONS,
  DashDimmer,
  DashSwitch,
  readsAhead,
  SCENE_ICON,
  SectionLabel,
  Spark,
  StopMark,
} from './dashParts';
import s from './HomeDashboards.module.css';

/** Everything a section needs besides its own view. */
export interface DashCtx {
  view: DashboardView;
  o: HomeViewOptions;
  w: HomeDashboardWords;
  app: HomeAppApi;
  api: HomeBoxApi;
  act: (key: string, what: DashAct) => void;
  press: DashPress | null;
  /** Where a page of this dashboard is. */
  link: (page: string) => { to: string; search: { page?: string } };
  /** Reads a page ahead, before it opens (from Home API 2.15). */
  prefetch?: (page: string) => void;
  homeLights: { on: number; of: number } | null;
  /**
   * While the home moves from Home Assistant (2.22, the owner's): the rows of this page's lights, so a light Home
   * reaches only through Home Assistant shows how a tap goes. Null for anyone else and older Home boxes.
   */
  moveIn?: HomeMoveInTaps | null;
}

/**
 * The values a page's lights name (their own, their switch's and their brightness's): what the owner's app asks the
 * move-in's rows for (`useHomeMoveInTaps`).
 */
export function dashLightValues(sections: readonly DashSectionView[]): string[] {
  const out = new Set<string>();
  const add = (l: DashLightView) => {
    out.add(l.key);
    if (l.switch) out.add(l.switch.value);
    if (l.dim) out.add(l.dim.value);
  };
  for (const section of sections) {
    if (section.kind === 'lights') {
      for (const l of section.lights) add(l);
      for (const l of section.all?.lights ?? []) add(l);
    } else if (section.kind === 'all_lights') for (const l of section.lights) add(l);
  }
  return [...out].sort();
}

/** The light as the move shows it while Home reaches it only through Home Assistant; null for one Home reaches itself. */
function movedLight(ctx: DashCtx, l: DashLightView) {
  return homeMoveInLight(l, ctx.moveIn?.rows.get(l.key), ctx.o);
}

const CHIP_ICONS: Record<DashChipIcon, LucideIcon> = {
  bolt: Zap,
  light: Lightbulb,
  wind: Wind,
  thermometer: Thermometer,
  drop: Droplet,
  battery: BatteryMedium,
  sun: Sun,
  plug: Plug,
  power: Power,
};

const MODE_ICONS: Record<PlaceMode, LucideIcon> = {
  home: House,
  away: DoorOpen,
  night: Moon,
  holiday: Luggage,
};
const CLIMATE_ICONS = { flame: Flame, snowflake: Snowflake, power: Power } as const;

/** A link to one of the dashboard's pages, or plain content when there is none. */
function PageLink({
  ctx,
  page,
  className,
  label,
  children,
}: {
  ctx: DashCtx;
  page: string | null;
  className: string | undefined;
  label?: string;
  children: ReactNode;
}) {
  if (!page) return <div className={className}>{children}</div>;
  const to = ctx.link(page);
  return (
    <Link
      to={to.to as never}
      search={to.search as never}
      className={className}
      aria-label={label}
      {...readsAhead(ctx.prefetch, page)}
    >
      {children}
    </Link>
  );
}

/**
 * An “All off” chip: it asks first with the count (a chip on a start page is easy to touch and may reach every light),
 * then switches its place's lights off. Busy while that runs; the page says what didn't go.
 */
function AllOffChip({
  chip,
  off,
  ctx,
}: {
  chip: DashChipView;
  off: NonNullable<DashChipView['off']>;
  ctx: DashCtx;
}) {
  const [asking, setAsking] = useState(false);
  const busy = ctx.press?.key === off.press && ctx.press.state === 'sending';
  return (
    <>
      <button
        type="button"
        className={cx(s.chip, s.chipOff)}
        aria-label={chip.spoken}
        aria-haspopup="dialog"
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={() => setAsking(true)}
        data-dash-lights-off={off.press}
      >
        <Icon icon={Power} size={16} />
        {chip.label ? (
          // A floor's or a room's chip names its place on every width: after “All off”, or under it when narrow.
          <span className={s.chipPlace}>
            {chip.figure}
            <small>{chip.label}</small>
          </span>
        ) : (
          chip.figure
        )}
      </button>
      <Modal open={asking} onOpenChange={setAsking} padded={false} className={s.askBox}>
        <div className={s.ask} data-dash-lights-off-ask={off.press}>
          <ModalTitle>{off.ask.title}</ModalTitle>
          <ModalDescription>{off.ask.text}</ModalDescription>
          <div className={s.askActs}>
            <button type="button" className={cx(s.btn, s.btnLg)} onClick={() => setAsking(false)}>
              {off.ask.no}
            </button>
            <button
              type="button"
              className={cx(s.btn, s.btnLg, s.btnPri)}
              onClick={() => {
                setAsking(false);
                ctx.act(off.press, { kind: 'lightsOff', where: off.where });
              }}
              data-dash-lights-off-yes=""
            >
              <Icon icon={Power} size={16} />
              {off.ask.yes}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}

export function DashSections({ sections, ctx }: { sections: readonly DashSectionView[]; ctx: DashCtx }) {
  return (
    <>
      {sections.map((section) => (
        <Section key={section.key} section={section} ctx={ctx} />
      ))}
    </>
  );
}

function Section({ section, ctx }: { section: DashSectionView; ctx: DashCtx }) {
  const { w } = ctx;
  const label = (fallback: string | null, right?: ReactNode) => {
    const title = section.title ?? fallback;
    return title ? <SectionLabel right={right}>{title}</SectionLabel> : null;
  };
  switch (section.kind) {
    case 'greeting':
      return <Greeting hello={section.hello} when={section.when} mode={section.mode} ctx={ctx} />;
    case 'chips':
      return (
        <>
          {label(null)}
          <div className={s.chips}>
            {section.chips.map((c) =>
              c.off ? (
                <AllOffChip key={c.key} chip={c} off={c.off} ctx={ctx} />
              ) : (
                <PageLink
                  key={c.key}
                  ctx={ctx}
                  page={c.page}
                  className={cx(s.chip, c.lit && s.lit, c.icon === 'bolt' && s.chipBolt)}
                  label={c.spoken}
                >
                  <Icon icon={CHIP_ICONS[c.icon]} size={16} />
                  {c.figure}
                  {c.unit ? ` ${c.unit}` : ''}
                  {c.label ? <small>{c.label}</small> : null}
                </PageLink>
              ),
            )}
          </div>
        </>
      );
    case 'people':
      return <People ctx={ctx} title={section.title} />;
    case 'rooms':
      return (
        <>
          {label(null)}
          {section.style === 'tiles' ? (
            <div className={s.tiles}>
              {section.tiles.map((t) => (
                <PageLink
                  key={t.room}
                  ctx={ctx}
                  page={t.page}
                  className={cx(s.tile, t.lit && s.lit)}
                  label={t.spoken}
                >
                  <Aic
                    icon={DASH_ICONS[t.icon]}
                    size="sm"
                    off={!t.lit}
                    accent={t.lit ? 'chart2' : undefined}
                  />
                  {t.lightsOn > 0 ? (
                    <span className={s.badge} aria-hidden="true">
                      <Icon icon={Lightbulb} size={13} />
                      {t.lightsOn}
                    </span>
                  ) : null}
                  <b>{t.name}</b>
                  {t.temperature ? (
                    <span className={s.t}>
                      {t.temperature.figure}
                      <small>{t.temperature.unit}</small>
                      {t.humidity ? <em>· {t.humidity.text}</em> : null}
                    </span>
                  ) : t.humidity ? (
                    <span className={s.t}>
                      {t.humidity.figure}
                      <small>{t.humidity.unit}</small>
                    </span>
                  ) : null}
                  {t.status ? <span className={s.ts}>{t.status}</span> : null}
                </PageLink>
              ))}
            </div>
          ) : (
            <div className={cx(s.card, s.rows)}>
              {section.tiles.map((t) => (
                <PageLink key={t.room} ctx={ctx} page={t.page} className={s.prow} label={t.spoken}>
                  <Aic icon={DASH_ICONS[t.icon]} size="sm" off />
                  <b>{t.name}</b>
                  <span className={cx(s.s, t.lit && s.litText)}>
                    {t.lit ? w.rooms.lightsOn(t.lightsOn) : (t.temperature?.text ?? t.status ?? '')}
                  </span>
                  {t.page ? <Icon icon={ChevronRight} size={16} /> : null}
                </PageLink>
              ))}
            </div>
          )}
        </>
      );
    case 'pages':
      return (
        <>
          {label(null)}
          <div className={cx(s.card, s.rows)}>
            {section.rows.map((r) => (
              <PageLink key={r.page} ctx={ctx} page={r.page} className={s.prow}>
                <Aic icon={DASH_ICONS[r.icon]} size="sm" off />
                <b>{r.title}</b>
                {r.status ? <span className={cx(s.s, r.lit && s.litText)}>{r.status}</span> : null}
                <Icon icon={ChevronRight} size={16} />
              </PageLink>
            ))}
          </div>
        </>
      );
    case 'readings':
      return (
        <>
          {label(w.room.readings)}
          <Readings items={section.items} ctx={ctx} />
        </>
      );
    case 'lights':
      return (
        <>
          {label(w.room.lights, section.lights.some((l) => movedLight(ctx, l)) ? null : section.count)}
          {section.all ? <AllLightsCard all={section.all} sectionKey={section.key} ctx={ctx} /> : null}
          <div className={s.lgrid}>
            {section.lights.map((l) => (
              <LightCard key={l.key} light={l} ctx={ctx} />
            ))}
          </div>
        </>
      );
    case 'all_lights':
      return <EveryLightOn lights={section.lights} title={section.title} ctx={ctx} />;
    case 'scenes':
      return (
        <>
          {label(null)}
          <div className={s.scenes}>
            {section.scenes.map((x) => {
              const key = `scene:${x.scene}`;
              // Lit once it is all set; one that went partly says so in its note instead.
              const done = ctx.press?.key === key && ctx.press.state === 'done' && !ctx.press.scene;
              return (
                <button
                  key={x.scene}
                  type="button"
                  className={cx(s.scene, done && s.sceneOn)}
                  aria-busy={ctx.press?.key === key && ctx.press.state === 'sending'}
                  onClick={() => ctx.act(key, { kind: 'scene', scene: x.scene, name: x.name })}
                >
                  <Icon icon={SCENE_ICON} size={18} />
                  <span>{x.name}</span>
                </button>
              );
            })}
          </div>
        </>
      );
    case 'blinds':
      return (
        <>
          {label(w.room.blinds)}
          {section.blinds.map((b) => (
            <Blind key={b.key} blind={b} ctx={ctx} />
          ))}
        </>
      );
    case 'climate':
      return (
        <>
          {label(w.room.climate)}
          <Climate climate={section.climate} sectionKey={section.key} ctx={ctx} />
        </>
      );
    case 'switches':
      return (
        <>
          {label(null)}
          <div className={s.swg}>
            {section.items.map((it) => (
              <div key={it.key} className={s.swi}>
                <Aic
                  icon={DASH_ICONS[it.icon]}
                  size="sm"
                  off={it.tone === 'quiet'}
                  tone={it.tone === 'quiet' ? undefined : it.tone}
                />
                <span className={s.tx}>
                  <b>{it.name}</b>
                  <small className={cx(it.tone === 'ok' && s.okText, it.tone === 'warn' && s.warnText)}>
                    {it.state}
                  </small>
                </span>
                {it.control ? (
                  <DashSwitch
                    on={it.control.on}
                    label={it.name}
                    onChange={(next) =>
                      it.control &&
                      ctx.act(it.key, { kind: 'control', target: it.control.target, value: next })
                    }
                  />
                ) : null}
              </div>
            ))}
          </div>
        </>
      );
    case 'energy':
      return <EnergySection title={section.title} ctx={ctx} />;
    case 'charger':
      return <ChargerSection title={section.title} ctx={ctx} />;
    case 'note':
      return (
        <>
          {label(null)}
          <p className={cx(s.card, s.note)}>{section.text}</p>
        </>
      );
  }
}

/* The greeting and the mode chip ------------------------------------------------------------------------------- */

function Greeting({ hello, when, mode, ctx }: { hello: string; when: string; mode: boolean; ctx: DashCtx }) {
  return (
    <div className={s.greet}>
      <div>
        <h1>{hello}</h1>
        <p className={s.when}>{when}</p>
      </div>
      {mode ? <ModeChip ctx={ctx} /> : null}
    </div>
  );
}

/** Home's mode as a chip that opens the mode menu; nothing on a Home box without modes. */
function ModeChip({ ctx }: { ctx: DashCtx }) {
  const spoken = homeModesSpoken({ major: 2, minor: 14 });
  const mode = useHomeMode(ctx.app, spoken);
  const set = useHomeModeSet(ctx.app);
  const menu = useRowMenu();
  const ref = useRef<HTMLButtonElement>(null);
  if (!mode.data) return null;
  const view = homeModeView(mode.data, { ...ctx.o, person: null });
  const label = ctx.w.greeting.modeLabel.replace('{mode}', view.label);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={s.mode}
        aria-label={label}
        aria-haspopup="menu"
        data-dash-mode={view.mode}
        onClick={() =>
          ref.current &&
          menu.openFrom(
            ref.current,
            'mode',
            homeModesWords(ctx.o.locale).mode.label,
            view.options.map((x) => ({
              label: x.label,
              checked: x.mode === view.mode,
              onSelect: () => set.mutate({ mode: x.mode }),
            })),
            'end',
          )
        }
      >
        <Icon icon={MODE_ICONS[view.mode]} size={16} />
        {view.label}
      </button>
      {menu.element}
    </>
  );
}

/* People --------------------------------------------------------------------------------------------------------- */

function People({ ctx, title }: { ctx: DashCtx; title: string | null }) {
  const presence = useHomePresence(ctx.app);
  const people = presence.data?.people ?? [];
  if (people.length === 0) return null;
  const w = ctx.w.people;
  return (
    <>
      {title ? <SectionLabel>{title}</SectionLabel> : null}
      {/* biome-ignore lint/a11y/useSemanticElements: avatars laid out by the grid, read as a list */}
      <div className={s.people} aria-label={title ?? w.label} role="list">
        {people.map((p) => {
          const home = p.state === 'home';
          const first = p.name.split(' ')[0] ?? p.name;
          return (
            // biome-ignore lint/a11y/useSemanticElements: one avatar of the list above
            <div key={p.person} className={cx(s.person, !home && s.away)} role="listitem">
              <span className={s.av}>
                <HumanAvatar initials={initialsFor(p.name)} tone={toneFor(p.person)} size={38} />
                <i className={home ? s.atHome : s.atAway} />
              </span>
              <span>
                <b>{first}</b>
                <small>{home ? w.home : w.away}</small>
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}

/* Readings with today's line ------------------------------------------------------------------------------------ */

const TONE_COLOR = { chart1: 'var(--chart1)', chart2: 'var(--chart2)', chart3: 'var(--chart3)' } as const;

/** Today's lines for some values (the shared reads). */
export function useDashSparks(api: HomeBoxApi, values: readonly string[], o: HomeViewOptions) {
  return useHomeDashboardSparks(api, values, o);
}

function Readings({
  items,
  ctx,
}: {
  items: Extract<DashSectionView, { kind: 'readings' }>['items'];
  ctx: DashCtx;
}) {
  const charted = useMemo(() => items.filter((i) => i.chart).map((i) => i.value), [items]);
  const sparks = useDashSparks(ctx.api, charted, ctx.o);
  return (
    <div className={s.reads}>
      {items.map((it) => {
        const spark = it.chart ? sparks.get(it.value) : undefined;
        return (
          <div key={it.value} className={s.read}>
            <span className={s.label}>{it.label}</span>
            <div className={s.v}>
              {it.figure.figure}
              {it.figure.unit ? <small>{it.figure.unit}</small> : null}
            </div>
            {it.chart ? (
              <div className={s.sp}>{spark ? <Spark spark={spark} color={TONE_COLOR[it.tone]} /> : null}</div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/* Lights ------------------------------------------------------------------------------------------------------- */

function switchLight(ctx: DashCtx, l: DashLightView, next: boolean) {
  const set = dashLightToggle(l, next);
  if (set) ctx.act(l.key, { kind: 'control', ...set });
}

function LightCard({ light, ctx }: { light: DashLightView; ctx: DashCtx }) {
  const moved = movedLight(ctx, light);
  if (moved) return <MovedLightCard light={moved.light} via={moved.via} ctx={ctx} />;
  const l = light;
  const label = l.room ? `${l.name}, ${l.room}` : l.name;
  return (
    <div className={cx(s.lcard, l.on && s.lit)} data-dash-light={l.key}>
      <div className={s.lhead}>
        <Aic icon={Lightbulb} size="sm" off={!l.on} accent={l.on ? 'chart2' : undefined} />
        <span className={s.tx}>
          <b>{l.name}</b>
          <small>{l.room ? `${l.room} · ${l.state}` : l.state}</small>
        </span>
        <DashSwitch
          on={l.on}
          lit
          label={label}
          disabled={!l.switch && !l.dim}
          onChange={(next) => switchLight(ctx, l, next)}
        />
      </div>
      {l.dimmable && l.dim ? (
        <DashDimmer
          level={l.level ?? 0}
          on={l.on}
          label={ctx.w.room.brightness.replace('{name}', label)}
          onSet={(level) => l.dim && ctx.act(l.key, { kind: 'control', target: l.dim, value: level })}
        />
      ) : null}
    </div>
  );
}

/**
 * A light Home reaches only through Home Assistant while the home moves: its last reading and where a tap goes, On and
 * Off as two buttons (nobody watches Home Assistant, so the card never takes its state for a fact to toggle from), and
 * brightness where its row allows it. Each tap is sent once; how it went comes back as the page's note.
 */
function MovedLightCard({ light: l, via, ctx }: { light: DashLightView; via: string; ctx: DashCtx }) {
  const { t, tag } = useWebI18n();
  const mw = useMemo(() => homeMoveInWords(tag), [tag]);
  const label = l.room ? `${l.name}, ${l.room}` : l.name;
  const lit = l.on === true;
  const busy = ctx.press?.key === l.key && ctx.press.state === 'sending';
  const target = l.switch;
  return (
    <div className={cx(s.lcard, lit && s.lit)} data-dash-light={l.key} data-dash-light-moved="">
      <div className={s.lhead}>
        <Aic icon={Lightbulb} size="sm" off={!lit} accent={lit ? 'chart2' : undefined} />
        <span className={s.tx}>
          <b>{l.name}</b>
          <small>{l.room ? `${l.room} · ${l.state}` : l.state}</small>
          <small className={s.lvia} data-dash-light-via="">
            {via}
          </small>
        </span>
      </div>
      {target ? (
        <div className={s.lonoff}>
          <button
            type="button"
            className={cx(s.btn, s.btnSm)}
            disabled={busy}
            aria-label={t('hmi.light.on', { name: label })}
            onClick={() => ctx.act(l.key, { kind: 'control', target, value: true })}
            data-dash-light-on=""
          >
            {mw.compatibility.on}
          </button>
          <button
            type="button"
            className={cx(s.btn, s.btnSm)}
            disabled={busy}
            aria-label={t('hmi.light.off', { name: label })}
            onClick={() => ctx.act(l.key, { kind: 'control', target, value: false })}
            data-dash-light-off=""
          >
            {mw.compatibility.off}
          </button>
        </div>
      ) : null}
      {l.dimmable && l.dim ? (
        <DashDimmer
          level={l.level ?? 0}
          on={l.level !== null}
          label={ctx.w.room.brightness.replace('{name}', label)}
          disabled={busy}
          onSet={(level) => l.dim && ctx.act(l.key, { kind: 'control', target: l.dim, value: level })}
        />
      ) : null}
    </div>
  );
}

function AllLightsCard({
  all,
  sectionKey,
  ctx,
}: {
  all: NonNullable<Extract<DashSectionView, { kind: 'lights' }>['all']>;
  sectionKey: string;
  ctx: DashCtx;
}) {
  const w = ctx.w.room;
  const key = `all:${sectionKey}`;
  // A light that goes through Home Assistant while the home moves is switched on its own card only: All lights never
  // sends a batch of commands through Home Assistant.
  const own = all.lights.filter((l) => movedLight(ctx, l) === null);
  if (!own.length) return null;
  const group = dashAllLights(own, ctx.o);
  const switches = own.filter((l) => dashLightToggle(l, true) !== null);
  const dims = own.flatMap((l) => (l.dim ? [l.dim] : []));
  const on = group.on > 0;
  return (
    <div className={cx(s.allrow, on && s.lit)}>
      <div className={s.lhead}>
        <Aic icon={Lightbulb} size="sm" off={!on} accent={on ? 'chart2' : undefined} />
        <span className={s.tx}>
          <b>{w.all}</b>
          <small>{group.sub}</small>
        </span>
        <DashSwitch
          on={on}
          lit
          label={w.all}
          disabled={switches.length === 0}
          onChange={(next) =>
            ctx.act(key, {
              kind: 'controls',
              targets: switches.flatMap((l) => dashLightToggle(l, next) ?? []),
            })
          }
        />
      </div>
      {dims.length > 0 ? (
        <DashDimmer
          level={group.level ?? 0}
          on={on}
          label={w.brightness.replace('{name}', w.all)}
          onSet={(level) =>
            ctx.act(key, { kind: 'controls', targets: dims.map((t) => ({ target: t, value: level })) })
          }
        />
      ) : null}
    </div>
  );
}

function EveryLightOn({
  lights,
  title,
  ctx,
}: {
  lights: DashLightView[];
  title: string | null;
  ctx: DashCtx;
}) {
  const w = ctx.w.allLights;
  const key = 'lights-off:home';
  const pressed = ctx.press?.key === key ? ctx.press.state : null;
  return (
    <>
      {title ? <SectionLabel>{title}</SectionLabel> : null}
      <button
        type="button"
        className={s.alloff}
        aria-busy={pressed === 'sending'}
        disabled={lights.length === 0}
        onClick={() => ctx.act(key, { kind: 'lightsOff', where: { home: true } })}
        data-dash-all-off=""
      >
        <Icon icon={Power} size={18} />
        {w.allOff}
      </button>
      {lights.length > 0 ? (
        <>
          <SectionLabel>{w.onNow.replace('{n}', String(lights.length))}</SectionLabel>
          <div className={s.lgrid}>
            {lights.map((l) => (
              <LightCard key={l.key} light={l} ctx={ctx} />
            ))}
          </div>
        </>
      ) : (
        <p className={s.quiet}>{w.noneOn}</p>
      )}
    </>
  );
}

/* Blinds and climate ------------------------------------------------------------------------------------------- */

function Blind({ blind: b, ctx }: { blind: DashBlindView; ctx: DashCtx }) {
  const w = ctx.w.room;
  const move = (dir: 'up' | 'down') => {
    if (!b.target || !b.kind) return;
    const value = b.kind === 'closed' ? (dir === 'up' ? 0 : 100) : b.kind === 'move' ? dir : dir === 'up';
    ctx.act(b.key, { kind: 'control', target: b.target, value });
  };
  return (
    <div className={s.bl} data-dash-blind={b.key}>
      <Aic icon={DASH_ICONS.blinds} size="sm" off />
      <span className={s.tx}>
        <b>{b.name}</b>
        <small>{b.state}</small>
      </span>
      {/* biome-ignore lint/a11y/useSemanticElements: three buttons for one blind, not a fieldset of inputs */}
      <div className={s.udb} role="group" aria-label={b.name}>
        <button type="button" aria-label={w.up} disabled={!b.target || !b.kind} onClick={() => move('up')}>
          <Icon icon={ChevronUp} size={16} />
        </button>
        <button
          type="button"
          aria-label={w.stop}
          disabled={!b.stop}
          onClick={() => b.stop && ctx.act(b.key, { kind: 'control', target: b.stop, value: 'stop' })}
        >
          <StopMark />
        </button>
        <button
          type="button"
          aria-label={w.down}
          disabled={!b.target || !b.kind}
          onClick={() => move('down')}
        >
          <Icon icon={ChevronDown} size={16} />
        </button>
      </div>
    </div>
  );
}

function Climate({
  climate: c,
  sectionKey,
  ctx,
}: {
  climate: DashClimateView;
  sectionKey: string;
  ctx: DashCtx;
}) {
  const w = ctx.w.room;
  const sp = c.setpoint;
  const step = (by: number) => {
    if (!sp) return;
    const next = Math.round(Math.min(sp.max, Math.max(sp.min, sp.value + by * sp.step)) * 100) / 100;
    if (next !== sp.value) ctx.act(`${sectionKey}:set`, { kind: 'control', target: sp.target, value: next });
  };
  return (
    <div className={s.clim}>
      <div className={s.climTop}>
        <div>
          <span className={s.label}>{w.inside}</span>
          {c.temperature ? (
            <div className={s.big}>
              {c.temperature.figure}
              {c.temperature.unit ? <small>{c.temperature.unit}</small> : null}
            </div>
          ) : null}
          {c.meta ? <div className={s.meta}>{c.meta}</div> : null}
        </div>
        {sp ? (
          // biome-ignore lint/a11y/useSemanticElements: a set point between two buttons, not a fieldset of inputs
          <div className={s.setp} role="group" aria-label={sp.name}>
            <button
              type="button"
              aria-label={w.setLower}
              disabled={sp.value <= sp.min}
              onClick={() => step(-1)}
            >
              <Icon icon={Minus} size={18} />
            </button>
            <span className={cx(c.heating && s.heat)} aria-live="polite">
              {sp.text}
            </span>
            <button
              type="button"
              aria-label={w.setHigher}
              disabled={sp.value >= sp.max}
              onClick={() => step(1)}
            >
              <Icon icon={Plus} size={18} />
            </button>
          </div>
        ) : null}
      </div>
      {c.modes && c.mode ? (
        // biome-ignore lint/a11y/useSemanticElements: a group of mode buttons, not a fieldset of inputs
        <div className={s.cmodes} role="group" aria-label={w.climate}>
          {c.modes.map((m) => (
            <button
              key={m.word}
              type="button"
              aria-pressed={m.on}
              onClick={() =>
                !m.on &&
                c.mode &&
                ctx.act(`${sectionKey}:mode`, { kind: 'control', target: c.mode, value: m.word })
              }
            >
              {m.icon ? <Icon icon={CLIMATE_ICONS[m.icon]} size={16} /> : null}
              {m.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
