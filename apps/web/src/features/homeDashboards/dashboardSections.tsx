/**
 * A dashboard page's sections on the web, in Whombat Home's own look (docs/design-handoff/home-dashboards/, HOM-287):
 * a lighting summary on the start page, other readings as tiles, people as compact rows, and searchable
 * room cards or rows, and the rest as a room page's cards of 56px rows with each value and its control. Cards that
 * follow each other flow in two columns (`dashBlocks`). Energy and the charger are in `dashboardEnergy.tsx`. Every
 * control goes through the Home box's own calls; a value it can only read shows its reading.
 */

import { Link } from '@tanstack/react-router';
import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import { type HomeViewOptions, homeBoxWords } from '@whombat/client/home-box';
import type { HomeBoxApi } from '@whombat/client/home-box/api';
import type {
  DashBlindView,
  DashboardView,
  DashClimateView,
  DashLightSummary,
  DashLightView,
  DashPageInput,
  DashRoomPreviewSection,
  DashSectionView,
  DashSwitchView,
  HomeAppApi,
  HomeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  dashBlocks,
  dashboardSectionWidth,
  dashboardUsesGrid,
  dashLayoutWords,
  dashLightsOffNote,
  dashLightToggle,
  dashRoomPreview,
  dashSceneNote,
  homeModesSpoken,
  homeModesWords,
  homeModeView,
} from '@whombat/client/home-box-app';
import {
  type DashAct,
  type DashDimmers,
  type DashPress,
  dashGroupDimmer,
  useHomeDashboardSparks,
  useHomeMode,
  useHomeModeSet,
  useHomePresence,
} from '@whombat/client/home-box-app/react';
import {
  Blinds,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CloudSun,
  DoorOpen,
  FileText,
  Lightbulb,
  LightbulbOff,
  List,
  Minus,
  Plus,
  Sparkles,
  Thermometer,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { type CSSProperties, Fragment, type ReactNode, useId, useMemo, useRef } from 'react';
import { useRowMenu } from '../../app/shell/ContextMenu';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import {
  SceneMediaMark,
  SceneMediaOutcomes,
  sceneMarkId,
  useSceneMediaNames,
  useSceneMediaRows,
} from '../homeBox/HomeSceneMedia';
import { RoomDial, RoomWindow, TemperatureChoice } from '../homeBox/RoomCards';
import { ChartWidgets } from './ChartWidgets';
import { ComfortWidgets } from './ComfortWidgets';
import { ControlWidgets } from './ControlWidgets';
import { DashboardClock } from './DashboardClock';
import { AllOff, DashboardLights } from './DashboardLights';
import { DashboardGroup, RoomDisplay } from './DashboardRooms';
import { ChargerSection, EnergySection } from './dashboardEnergy';
import { CardHead, DashSlider, DashSwitch, Heading, readsAhead, Spark, StopMark } from './dashParts';
import { EverydayWidgets } from './EverydayWidgets';
import s from './HomeDashboards.module.css';
import { HouseholdWidgets } from './HouseholdWidgets';
import { InsightWidgets } from './InsightWidgets';
import { MediaWidgets } from './MediaWidgets';
import { OutdoorWidgets } from './OutdoorWidgets';
import { RoutineWidgets } from './RoutineWidgets';

/** Everything a section needs besides its own view. */
export interface DashCtx {
  configureWidget?: () => void;
  widgetRooms?: readonly { room: string; name: string }[];
  view: DashboardView;
  o: HomeViewOptions;
  w: HomeDashboardWords;
  app: HomeAppApi;
  api: HomeBoxApi;
  act: (key: string, what: DashAct) => void;
  press: DashPress | null;
  dimmers?: DashDimmers;
  /** Where a page of this dashboard is. */
  link: (page: string) => { to: string; search: { page?: string } };
  /** Reads a page ahead, before it opens (from Home API 2.15). */
  prefetch?: (page: string) => void;
  /** Home/Away remains available when device control is paused or watching. */
  canSetMode?: boolean;
  canSwitch?: boolean;
  startLights?: { section: string; summary: DashLightSummary } | null;
  homeLights: { on: number; of: number; rooms?: number } | null;
}

/** A link to one of the dashboard's pages, or plain content when there is none. */
function PageLink({
  ctx,
  page,
  className,
  label,
  style,
  children,
}: {
  ctx: DashCtx;
  page: string | null;
  className: string | undefined;
  label?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  if (!page)
    return (
      <div className={className} style={style}>
        {children}
      </div>
    );
  const to = ctx.link(page);
  return (
    <Link
      to={to.to as never}
      search={to.search as never}
      className={className}
      style={style}
      aria-label={label}
      {...readsAhead(ctx.prefetch, page)}
    >
      {children}
    </Link>
  );
}

/** A row with a value and its control: the name (and a line), the value, then a slider, a switch or ▲ ■ ▼. */
function DevRow({
  name,
  line,
  value,
  valueSub,
  off = false,
  slot,
  ctl,
  data,
}: {
  name: string;
  line?: string | null;
  value?: ReactNode;
  valueSub?: string | null;
  off?: boolean;
  slot?: ReactNode;
  ctl?: ReactNode;
  data?: Record<string, string>;
}) {
  return (
    <div className={cx(s.lr, s.dev)} {...data}>
      <span className={s.tx}>
        <b>{name}</b>
        {line ? <small>{line}</small> : null}
      </span>
      {value ? (
        <span className={cx(s.val, off && s.off)}>
          {value}
          {valueSub ? <small>{valueSub}</small> : null}
        </span>
      ) : null}
      {slot}
      {ctl}
    </div>
  );
}

const previewIcons: Partial<Record<DashRoomPreviewSection['kind'], typeof List>> = {
  lights: Lightbulb,
  scenes: Sparkles,
  climate: Thermometer,
  switches: DoorOpen,
  blinds: Blinds,
  note: FileText,
};

function previewCard(section: DashRoomPreviewSection) {
  return (
    <section key={section.key} className={s.card}>
      <CardHead icon={previewIcons[section.kind] ?? List} title={section.title} />
      {section.rows.map((row) => (
        <DevRow key={row.key} name={row.label} value={row.value ?? '—'} off={row.value === null} />
      ))}
    </section>
  );
}

/** Use the finished page's bands and columns. Controls and charts need the page's own answer. */
export function DashRoomPreview(input: DashPageInput) {
  const blocks = dashBlocks(dashRoomPreview(input));
  if (!blocks.length) return null;
  return (
    <div className={s.roomPreview} data-dash-room-preview="">
      {blocks.map((block) => {
        if (block.kind === 'cards')
          return (
            <div key={block.key} className={s.cols}>
              {block.sections.map(previewCard)}
            </div>
          );
        const band = block.section;
        if (band.kind !== 'readings' || !band.rows.length) return previewCard(band);
        return (
          <Fragment key={block.key}>
            <Heading>{band.title}</Heading>
            <div className={s.tiles} style={{ '--n': band.rows.length } as CSSProperties}>
              {band.rows.map((row) => (
                <div key={row.key} className={s.tile}>
                  <span className={s.label}>{row.label}</span>
                  <div className={s.v}>{row.value ?? '—'}</div>
                  <div className={s.sp} />
                </div>
              ))}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

/** A page's sections: bands and room cards across the width, cards that follow each other in two columns. */
export function DashSections({ sections, ctx }: { sections: readonly DashSectionView[]; ctx: DashCtx }) {
  const blocks = useMemo(() => dashBlocks(sections), [sections]);
  return (
    <RoomDisplay
      groups={sections.filter((s) => s.kind === 'rooms')}
      o={ctx.o}
      nav={ctx}
      active={!!ctx.canSwitch}
    >
      {dashboardUsesGrid(sections) ? (
        <div className={s.layout} data-dash-grid="">
          {sections.map((section, index) => {
            if (section.kind === 'greeting') return null;
            const next = sections[index + 1];
            const customise =
              section.kind === 'widget' &&
              section.widget.kind === 'heading' &&
              next?.kind === 'widget' &&
              next.widget.kind === 'tile' &&
              ctx.configureWidget;
            return (
              <div
                key={section.key}
                className={s.cell}
                data-span={dashboardSectionWidth(section)}
                data-kind={section.kind === 'widget' ? section.widget.kind : section.kind}
              >
                <Section section={section} ctx={ctx} />
                {customise ? (
                  <button type="button" className={s.customise} onClick={customise}>
                    {dashLayoutWords(ctx.o.locale).customise}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        blocks.map((b) =>
          b.kind === 'one' ? (
            <Section key={b.key} section={b.section} ctx={ctx} />
          ) : (
            <div
              key={b.key}
              className={b.sections.some((section) => section.kind === 'widget') ? s.widgetGrid : s.cols}
            >
              {b.sections.map((section) => (
                <Section key={section.key} section={section} ctx={ctx} />
              ))}
            </div>
          ),
        )
      )}
    </RoomDisplay>
  );
}

function Section({ section, ctx }: { section: DashSectionView; ctx: DashCtx }) {
  const { w } = ctx;
  switch (section.kind) {
    case 'widget': {
      const { widget } = section;
      switch (widget.kind) {
        case 'heading':
          return <h2 className={s.sectionHeading}>{widget.title}</h2>;
        case 'clock':
          return <DashboardClock widget={widget} ctx={ctx} />;
        case 'tile':
        case 'alerts':
        case 'power_filter':
          return <ControlWidgets widget={widget} ctx={ctx} />;
        case 'calendar':
        case 'list':
        case 'timers':
          return <HouseholdWidgets widget={widget} ctx={ctx} />;
        case 'timeline':
        case 'statistics':
        case 'distribution':
          return <InsightWidgets widget={widget} ctx={ctx} />;
        case 'open_now':
        case 'favourites':
        case 'health':
          return <EverydayWidgets widget={widget} ctx={ctx} />;
        case 'compare':
        case 'usage':
        case 'gauge':
          return <ChartWidgets widget={widget} ctx={ctx} />;
        case 'air':
        case 'colour_light':
          return <ComfortWidgets widget={widget} ctx={ctx} />;
        case 'camera':
        case 'media':
          return <MediaWidgets widget={widget} ctx={ctx} />;
        case 'activity':
        case 'holds':
          return <RoutineWidgets widget={widget} ctx={ctx} />;
        case 'weather':
        case 'garden':
        case 'alarm':
          return <OutdoorWidgets widget={widget} ctx={ctx} />;
        default:
          return null;
      }
    }
    case 'greeting':
      // Drawn under the title (`DashDateLine`), not among the sections.
      return null;
    case 'chips': {
      const start = ctx.startLights?.section === section.key ? ctx.startLights : null;
      const light = start ? section.tiles.find((t) => t.lights) : undefined;
      const tiles = section.tiles.filter((t) => t !== light);
      const offs =
        ctx.canSwitch === false ? [] : section.offs.filter((o) => !start || !('home' in o.off.where));
      return (
        <>
          {section.title || offs.length > 0 ? (
            <Heading
              end={offs.length > 0 ? offs.map((off) => <AllOff key={off.key} off={off} ctx={ctx} />) : null}
            >
              {section.title}
            </Heading>
          ) : null}
          {start && light ? (
            <DashboardLights
              summary={start.summary}
              canSwitch={!!ctx.canSwitch}
              ctx={ctx}
              page={light.page}
            />
          ) : null}
          {tiles.length > 0 ? (
            <div className={s.tiles} style={{ '--n': String(tiles.length) } as CSSProperties}>
              {tiles.map((t) => (
                <PageLink key={t.key} ctx={ctx} page={t.page} className={s.tile} label={t.spoken}>
                  <span className={s.label}>{t.label}</span>
                  <div className={s.v}>
                    {t.figure}
                    {t.unit ? <small>{t.unit}</small> : null}
                  </div>
                  {t.sub ? <span className={s.ts}>{t.sub}</span> : null}
                </PageLink>
              ))}
            </div>
          ) : null}
        </>
      );
    }
    case 'people':
      return <People ctx={ctx} title={section.title} />;
    case 'rooms':
      return <DashboardGroup group={section} />;
    case 'pages':
      return (
        <section className={s.card}>
          {section.title ? <CardHead icon={List} title={section.title} /> : null}
          {section.rows.map((r, i) => (
            <PageLink
              key={r.page}
              ctx={ctx}
              page={r.page}
              className={cx(s.lr, i === 0 && !section.title && s.first)}
            >
              <span className={s.tx}>
                <b>{r.title}</b>
              </span>
              {r.status ? (
                <span className={s.val}>
                  {r.lit ? (
                    <span className={s.valOn}>
                      <Icon icon={Lightbulb} size={15} />
                      {r.status}
                    </span>
                  ) : (
                    r.status
                  )}
                </span>
              ) : null}
              <Icon icon={ChevronRight} size={16} />
            </PageLink>
          ))}
        </section>
      );
    case 'readings':
      return (
        <>
          {section.title ? <Heading>{section.title}</Heading> : null}
          <Readings items={section.items} ctx={ctx} />
        </>
      );
    case 'lights':
      return (
        <section className={s.card}>
          <CardHead
            icon={Lightbulb}
            title={section.title ?? w.room.lights}
            sub={section.count}
            lit={section.lit}
          />
          {section.all ? <AllLightsRow all={section.all} sectionKey={section.key} ctx={ctx} /> : null}
          {section.lights.map((l) => (
            <LightRow key={l.key} light={l} ctx={ctx} />
          ))}
        </section>
      );
    case 'all_lights':
      return <EveryLightOn section={section} ctx={ctx} />;
    case 'scenes':
      return <Scenes section={section} ctx={ctx} />;
    case 'blinds':
      return (
        <section className={s.card}>
          <CardHead icon={Blinds} title={section.title ?? w.room.blinds} sub={section.sub} />
          {section.blinds.length === 1 && section.blinds[0]?.closed != null ? (
            <RoomWindow className={s.blindView} closed={section.blinds[0].closed} />
          ) : null}
          {section.blinds.map((b) => (
            <Blind key={b.key} blind={b} ctx={ctx} />
          ))}
        </section>
      );
    case 'climate':
      return (
        <section className={s.card}>
          <CardHead icon={Thermometer} title={section.title ?? w.room.climate} />
          <Climate climate={section.climate} sectionKey={section.key} ctx={ctx} />
        </section>
      );
    case 'switches':
      return (
        <section className={s.card}>
          {section.title ? <CardHead icon={DoorOpen} title={section.title} /> : null}
          {section.items.map((it, i) => (
            <SwitchRow key={it.key} item={it} first={i === 0 && !section.title} ctx={ctx} />
          ))}
        </section>
      );
    case 'energy':
      return <EnergySection title={section.title} ctx={ctx} />;
    case 'charger':
      return <ChargerSection title={section.title} ctx={ctx} />;
    case 'note':
      return (
        <section className={s.card}>
          {section.title ? <CardHead icon={FileText} title={section.title} /> : null}
          <p className={s.note}>{section.text}</p>
        </section>
      );
  }
}

/* The date line and the mode ----------------------------------------------------------------------------------- */

/** The quiet line under the dashboard's name: the date, outside and wind, and the mode, which opens its menu. */
export function DashDateLine({
  section,
  ctx,
}: {
  section: Extract<DashSectionView, { kind: 'greeting' }>;
  ctx: Pick<DashCtx, 'app' | 'o' | 'w' | 'canSetMode'>;
}) {
  return (
    <p className={s.sub} data-dash-date="">
      {section.parts.map((p, i) => (
        <span key={p}>
          {i === 1 && section.outside ? <Icon icon={CloudSun} size={16} /> : null}
          {p}
        </span>
      ))}
      {section.mode ? <ModeButton ctx={ctx} /> : null}
    </p>
  );
}

/** “Mode: Home ⌄”: Home's mode as a quiet button that opens the mode menu; nothing on a Home box without modes. */
function ModeButton({ ctx }: { ctx: Pick<DashCtx, 'app' | 'o' | 'w' | 'canSetMode'> }) {
  const spoken = homeModesSpoken({ major: 2, minor: 14 });
  const mode = useHomeMode(ctx.app, spoken);
  const set = useHomeModeSet(ctx.app);
  const menu = useRowMenu();
  const ref = useRef<HTMLButtonElement>(null);
  if (!mode.data) return null;
  const view = homeModeView(mode.data, { ...ctx.o, person: null });
  const label = ctx.w.greeting.mode.replace('{mode}', view.label);
  if (!ctx.canSetMode || mode.dataUpdatedAt <= 1 || mode.isError) return <span>{label}</span>;
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={s.mode}
        aria-label={ctx.w.greeting.modeLabel.replace('{mode}', view.label)}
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
          )
        }
      >
        {label}
        <Icon icon={ChevronDown} size={15} />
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
  const home = people.filter((p) => p.state === 'home').length;
  return (
    <section className={s.card} aria-label={title ?? w.label}>
      <CardHead
        icon={Users}
        title={title ?? w.label}
        sub={w.count.replace('{n}', String(home)).replace('{all}', String(people.length))}
      />
      {people.map((p) => {
        const here = p.state === 'home';
        const first = p.name.split(' ')[0] ?? p.name;
        return (
          <div key={p.person} className={cx(s.lr, s.pr)} data-dash-person={p.person}>
            <HumanAvatar initials={initialsFor(p.name)} tone={toneFor(p.person)} size={30} />
            <span className={s.tx}>
              <b>{first}</b>
            </span>
            <span className={cx(s.pst, !here && s.away)}>
              <i className={cx(s.dot, !here && s.ring)} aria-hidden="true" />
              {here ? w.home : w.away}
            </span>
          </div>
        );
      })}
    </section>
  );
}

/* Readings with today's line ------------------------------------------------------------------------------------ */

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
    <div className={s.tiles} style={{ '--n': String(items.length) } as CSSProperties}>
      {items.map((it) => {
        const spark = it.chart ? sparks.get(it.value) : undefined;
        return (
          <div key={it.value} className={s.tile}>
            <span className={s.label}>{it.label}</span>
            <div className={s.v}>
              {it.figure.figure}
              {it.figure.unit ? <small>{it.figure.unit}</small> : null}
            </div>
            {it.chart ? (
              <div className={s.sp}>{spark ? <Spark spark={spark} color="var(--chart1)" /> : null}</div>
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

const percentText = (v: number) => `${v} %`;

function LightRow({
  light: l,
  ctx,
  withRoom = false,
}: {
  light: DashLightView;
  ctx: DashCtx;
  withRoom?: boolean;
}) {
  const label = l.room ? `${l.name}, ${l.room}` : l.name;
  return (
    <DevRow
      name={l.name}
      line={withRoom ? l.room : null}
      value={l.state}
      off={!l.on}
      data={{ 'data-dash-light': l.key }}
      slot={
        l.dimmable && l.dim ? (
          <DashSlider
            value={l.on ? (l.level ?? 0) : 0}
            disabled={ctx.canSwitch === false}
            dimming={ctx.dimmers?.get(l.dim.value)}
            label={ctx.w.room.brightness.replace('{name}', label)}
            valueText={percentText}
            onSet={(level) => l.dim && ctx.act(l.key, { kind: 'control', target: l.dim, value: level })}
          />
        ) : null
      }
      ctl={
        <DashSwitch
          on={l.on}
          lit
          label={label}
          disabled={ctx.canSwitch === false || (!l.switch && !l.dim)}
          onChange={(next) => switchLight(ctx, l, next)}
        />
      }
    />
  );
}

function AllLightsRow({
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
  const switches = all.lights.filter((l) => dashLightToggle(l, true) !== null);
  const dims = all.lights.flatMap((l) => (l.dim ? [l.dim] : []));
  const on = all.on > 0;
  return (
    <DevRow
      name={w.all}
      value={all.value}
      valueSub={all.sub}
      off={!on}
      data={{ 'data-dash-all-lights': sectionKey }}
      slot={
        dims.length > 0 ? (
          <DashSlider
            value={on ? (all.level ?? 0) : 0}
            disabled={ctx.canSwitch === false}
            dimming={dashGroupDimmer(ctx.dimmers, key, dims)}
            label={w.brightness.replace('{name}', w.all)}
            valueText={percentText}
            onSet={(level) =>
              ctx.act(key, { kind: 'controls', targets: dims.map((t) => ({ target: t, value: level })) })
            }
          />
        ) : null
      }
      ctl={
        <DashSwitch
          on={on}
          lit
          label={w.all}
          disabled={ctx.canSwitch === false || switches.length === 0}
          onChange={(next) =>
            ctx.act(key, {
              kind: 'controls',
              targets: switches.flatMap((l) => dashLightToggle(l, next) ?? []),
            })
          }
        />
      }
    />
  );
}

/** Every light on now in the whole home, with All lights off at once in the card's head. */
function EveryLightOn({
  section,
  ctx,
}: {
  section: Extract<DashSectionView, { kind: 'all_lights' }>;
  ctx: DashCtx;
}) {
  const w = ctx.w.allLights;
  const key = 'lights-off:home';
  const press = ctx.press?.key === key ? ctx.press : null;
  const failed =
    press?.state === 'done' && press.lightsOff ? dashLightsOffNote(press.lightsOff, ctx.o) : null;
  const lit = section.lights.length > 0;
  return (
    <section className={s.card}>
      <CardHead
        icon={Lightbulb}
        title={section.title ?? w.title}
        sub={section.sub}
        lit={lit}
        end={
          <button
            type="button"
            className={cx(s.btn, s.btnSm)}
            aria-busy={press?.state === 'sending' || undefined}
            disabled={ctx.canSwitch === false || !lit || press?.state === 'sending'}
            onClick={() => ctx.act(key, { kind: 'lightsOff', where: { home: true } })}
            data-dash-all-off=""
          >
            <Icon icon={LightbulbOff} size={16} />
            {w.allOff}
          </button>
        }
      />
      {failed ? (
        <p className={cx(s.sline, s.pad)} role="status">
          <Icon icon={TriangleAlert} size={15} />
          <span>{failed}</span>
        </p>
      ) : null}
      {lit ? (
        section.lights.map((l) => <LightRow key={l.key} light={l} ctx={ctx} withRoom />)
      ) : (
        <p className={cx(s.quiet, s.pad)}>{w.noneOn}</p>
      )}
    </section>
  );
}

/* Scenes ------------------------------------------------------------------------------------------------------- */

/**
 * Buttons for scenes; one that went partly keeps a warn border, and the line under the buttons says what. From 2.40 each
 * of its player steps follows with how it went.
 */
function Scenes({ section, ctx }: { section: Extract<DashSectionView, { kind: 'scenes' }>; ctx: DashCtx }) {
  const title = section.title ?? ctx.w.room.scenes;
  const press = ctx.press?.key.startsWith('scene:') ? ctx.press : null;
  const partly = press?.state === 'done' && press.scene ? press : null;
  const note = partly?.scene ? dashSceneNote(partly.scene, ctx.o) : null;
  const mine = partly && section.scenes.some((x) => `scene:${x.scene}` === partly.key);
  const media = mine ? (partly?.scene?.output.media ?? null) : null;
  const names = useSceneMediaNames(!!media?.length, partly?.scene?.names ?? null);
  const sceneRow = useSceneMediaRows(ctx.app, section.scenes.length > 0);
  const listId = useId();
  return (
    <section className={s.card}>
      <CardHead icon={Sparkles} title={title} />
      <div className={s.pad}>
        {/* biome-ignore lint/a11y/useSemanticElements: a row of buttons, not a fieldset of inputs */}
        <div className={s.scenes} role="group" aria-label={title}>
          {section.scenes.map((x) => {
            const key = `scene:${x.scene}`;
            const part = mine && partly?.key === key;
            const row = sceneRow(x.scene);
            const markId = sceneMarkId(listId, x.scene);
            return (
              <button
                key={x.scene}
                type="button"
                className={cx(s.scene, part && s.part)}
                aria-busy={ctx.press?.key === key && ctx.press.state === 'sending'}
                aria-describedby={row?.media ? markId : undefined}
                onClick={() => ctx.act(key, { kind: 'scene', scene: x.scene, name: x.name })}
                disabled={ctx.canSwitch === false}
                data-dash-scene={x.scene}
              >
                {part ? <Icon icon={TriangleAlert} size={16} /> : null}
                {x.name}
                {row?.media ? <SceneMediaMark id={markId} row={row} o={ctx.o} /> : null}
              </button>
            );
          })}
        </div>
        <div aria-live="polite">
          {mine && note ? (
            <p className={s.sline}>
              <Icon icon={TriangleAlert} size={15} />
              <span>{note}</span>
            </p>
          ) : null}
        </div>
        {mine && note ? (
          <SceneMediaOutcomes media={media} steps={partly?.steps} names={names} o={ctx.o} />
        ) : null}
      </div>
    </section>
  );
}

/* Blinds, climate and switches --------------------------------------------------------------------------------- */

function Blind({ blind: b, ctx }: { blind: DashBlindView; ctx: DashCtx }) {
  const w = ctx.w.room;
  const position = b.position;
  const move = (dir: 'up' | 'down') => {
    if (!b.target || !b.kind) return;
    const value = b.kind === 'closed' ? (dir === 'up' ? 0 : 100) : b.kind === 'move' ? dir : dir === 'up';
    ctx.act(b.key, { kind: 'control', target: b.target, value });
  };
  return (
    <DevRow
      name={b.name}
      value={b.state}
      data={{ 'data-dash-blind': b.key }}
      slot={
        position && b.closed !== null ? (
          <DashSlider
            value={b.closed}
            min={position.min}
            max={position.max}
            step={position.step}
            label={b.name}
            valueText={percentText}
            disabled={ctx.canSwitch === false}
            onSet={(value) => ctx.act(b.key, { kind: 'control', target: position.target, value })}
          />
        ) : null
      }
      ctl={
        // biome-ignore lint/a11y/useSemanticElements: three buttons for one blind, not a fieldset of inputs
        <div className={s.udb} role="group" aria-label={b.name}>
          <button
            type="button"
            aria-label={w.up}
            disabled={ctx.canSwitch === false || !b.target || !b.kind}
            onClick={() => move('up')}
          >
            <Icon icon={ChevronUp} size={16} />
          </button>
          <button
            type="button"
            aria-label={w.stop}
            disabled={ctx.canSwitch === false || !b.stop}
            onClick={() => b.stop && ctx.act(b.key, { kind: 'control', target: b.stop, value: 'stop' })}
          >
            <StopMark />
          </button>
          <button
            type="button"
            aria-label={w.down}
            disabled={ctx.canSwitch === false || !b.target || !b.kind}
            onClick={() => move('down')}
          >
            <Icon icon={ChevronDown} size={16} />
          </button>
        </div>
      }
    />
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
    <>
      {c.dial ? <RoomDial dial={c.dial} nowLabel={homeBoxWords(ctx.o.locale).room.now} /> : null}
      <DevRow
        name={c.name}
        line={c.dial ? c.meta : null}
        value={c.dial ? (sp ? homeBoxWords(ctx.o.locale).room.target : null) : c.temperature?.text}
        valueSub={c.dial ? null : c.meta}
        ctl={
          sp ? (
            // biome-ignore lint/a11y/useSemanticElements: a set point between two buttons, not a fieldset of inputs
            <div className={s.stepper} role="group" aria-label={sp.name}>
              <button
                type="button"
                aria-label={w.setLower}
                disabled={ctx.canSwitch === false || sp.value <= sp.min}
                onClick={() => step(-1)}
              >
                <Icon icon={Minus} size={16} />
              </button>
              <span className={s.fig} aria-live="polite">
                {sp.text}
              </span>
              <button
                type="button"
                aria-label={w.setHigher}
                disabled={ctx.canSwitch === false || sp.value >= sp.max}
                onClick={() => step(1)}
              >
                <Icon icon={Plus} size={16} />
              </button>
            </div>
          ) : null
        }
      />
      {c.dial?.draft ? (
        <TemperatureChoice
          key={c.dial.draft.target.value}
          draft={c.dial.draft}
          w={homeBoxWords(ctx.o.locale).room}
          disabled={ctx.canSwitch === false}
          onSet={(target, value) => ctx.act(`${sectionKey}:set`, { kind: 'control', target, value })}
        />
      ) : null}
      {c.modes && c.mode ? (
        <DevRow
          name={w.mode}
          ctl={
            <div className={s.choices} role="radiogroup" aria-label={w.mode}>
              {c.modes.map((m) => (
                // biome-ignore lint/a11y/useSemanticElements: a choice of the thermostat's modes as Home draws them
                <button
                  key={m.word}
                  type="button"
                  role="radio"
                  aria-checked={m.on}
                  disabled={ctx.canSwitch === false}
                  onClick={() =>
                    !m.on &&
                    c.mode &&
                    ctx.act(`${sectionKey}:mode`, { kind: 'control', target: c.mode, value: m.word })
                  }
                >
                  {m.label}
                </button>
              ))}
            </div>
          }
        />
      ) : null}
    </>
  );
}

function SwitchRow({ item: it, first, ctx }: { item: DashSwitchView; first: boolean; ctx: DashCtx }) {
  return (
    <div className={cx(s.lr, s.dev, first && s.first)} data-dash-switch={it.key}>
      <span className={s.tx}>
        <b>{it.name}</b>
        {it.room ? <small>{it.room}</small> : null}
      </span>
      <span className={s.val}>{it.state}</span>
      {it.control ? (
        <DashSwitch
          on={it.control.on}
          label={it.name}
          disabled={ctx.canSwitch === false}
          onChange={(next) =>
            it.control && ctx.act(it.key, { kind: 'control', target: it.control.target, value: next })
          }
        />
      ) : null}
    </div>
  );
}
