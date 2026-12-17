/**
 * A Home dashboard's sections in the phone app, in Whombat Home's own look (docs/design-handoff/home-dashboards/,
 * HOM-287): figures as a band of Home's tiles with All off above them at the right, people as compact rows, rooms as
 * Rooms' room cards or rows, and the rest as a room page's cards of rows with each value and its control (a slider on
 * its own line under its light, ▲ ■ ▼ for a blind, the set point under its thermostat). Controls send through the
 * dashboard's tap hook and stay greyed while control is paused. A page is drawn as rows (`dashRows`) for a list that
 * draws only what is on screen: a page may list 96 lights, so a lights card is a row for its head and a row per light.
 */

import { initialsFor, toneFor } from '@whombat/avatars';
import { type HomeViewOptions, homeBoxWords, homeDay } from '@whombat/client/home-box';
import type { HomeBoxApi } from '@whombat/client/home-box/api';
import { useHomeDevice, useHomeEnergy, useHomeHistory } from '@whombat/client/home-box/react';
import {
  type DashAllOffView,
  type DashBlindView,
  type DashboardView,
  type DashClimateView,
  type DashLightView,
  type DashRoomCardView,
  type DashSectionView,
  type DashSwitchView,
  type DashTileView,
  dashboardSectionWidth,
  dashChargerView,
  dashEnergyView,
  dashLayoutWords,
  dashLightSummary,
  dashLightsOffNote,
  dashLightToggle,
  dashOffAction,
  dashSceneNote,
  type HomeAppApi,
  type HomeDashboardWords,
  homeModesSpoken,
  homeModesWords,
  homeModeView,
} from '@whombat/client/home-box-app';
import {
  type DashAct,
  type DashPress,
  useHomeDashboardSparks,
  useHomeMode,
  useHomeModeSet,
  useHomePresence,
} from '@whombat/client/home-box-app/react';
import List from 'lucide-react-native/icons/list';
import { type ReactNode, useMemo } from 'react';
import { Alert, View } from 'react-native';
import { HumanAvatar } from '../../../avatars/Avatars';
import { type HomeChartLine, homeChartPlan } from '../../../data/homeSection';
import { useMobileT } from '../../../i18n';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import {
  Blinds,
  Car,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  DoorOpen,
  FileText,
  Lightbulb,
  LightbulbOff,
  Minus,
  Plug,
  Plus,
  Sparkles,
  Sun,
  Thermometer,
  TriangleAlert,
  Users,
} from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { hitSlopFor } from '../../../ui/touchTarget';
import { HomeDayChart, HomeLegend, homeDayOf } from '../HomeChart';
import { HomeCard, HomeCardHead, HomeHeading } from '../parts';
import { RoomDial, RoomWindow, TemperatureChoice } from '../RoomCards';
import { ChartWidgets } from './ChartWidgets';
import { ComfortWidgets } from './ComfortWidgets';
import { ControlWidgets } from './ControlWidgets';
import { DashboardClock } from './DashboardClock';
import { EverydayWidgets } from './EverydayWidgets';
import { HouseholdWidgets } from './HouseholdWidgets';
import { InsightWidgets } from './InsightWidgets';
import { LightsHero, type RoomActions, RoomGroups } from './luminous';
import { MediaWidgets } from './MediaWidgets';
import { OutdoorWidgets } from './OutdoorWidgets';
import {
  DashButton,
  DashFacts,
  DashMenu,
  DashQuiet,
  DashSlider,
  DashSparkLine,
  DashSwitch,
  DashTiles,
  DevRow,
  SquareButton,
} from './parts';
import { RoutineWidgets } from './RoutineWidgets';

/** Everything a section needs besides its own view. */
export interface DashCtx {
  configureWidget?: () => void;
  homeLightsOn?: number | undefined;
  widgetRooms?: readonly { room: string; name: string }[];
  view: DashboardView;
  o: HomeViewOptions;
  w: HomeDashboardWords;
  app: HomeAppApi;
  api: HomeBoxApi;
  act: (key: string, what: DashAct) => void;
  press: DashPress | null;
  /** Opens one of the dashboard's pages. */
  open: (page: string) => void;
  /** Reads a page ahead, before it opens (from Home API 2.15). */
  prefetch?: (page: string) => void;
  /** Control is paused or the Home box can't be reached: controls are greyed. */
  still: boolean;
  /**
   * The dashboard's first page in the default dashboard's look (Pulse Luminous): the lights figure as the hero, rooms as
   * tiles by group. Absent on other pages, which keep Home's room cards.
   */
  luminous?: DashLuminous;
}

/** What the first page's hero and room tiles read and open, from the overview the page already has. */
export interface DashLuminous {
  overview: Parameters<typeof dashLightSummary>[0];
  hero: string | undefined;
  /** Every rooms section of the page, for Find a room; the first of them has the tools. */
  groups: readonly Extract<DashSectionView, { kind: 'rooms' }>[];
  /** Opens a room's own screen, with its controls. */
  openRoom: (room: string) => void;
}

/** The space between a page's sections. */
export const DASH_ROW_GAP = 16;

type LightsSection = Extract<DashSectionView, { kind: 'lights' }>;
type EverySection = Extract<DashSectionView, { kind: 'all_lights' }>;

/**
 * A page as rows for a list: a section is one row, except that a lights card (a section's or the lights on now) is a
 * row for its head and a row per light, so a long page draws only the lights on screen. `open`: the next row goes on
 * with the same card, so no gap comes between them.
 */
export type DashRow =
  | { key: string; kind: 'pair'; section: DashSectionView; other: DashSectionView | null; open: false }
  | { key: string; kind: 'section'; section: DashSectionView; open: false; customise?: boolean }
  | { key: string; kind: 'lightsTop'; section: LightsSection; open: boolean }
  | { key: string; kind: 'everyTop'; section: EverySection; open: boolean }
  | {
      key: string;
      kind: 'light';
      light: DashLightView;
      /** Its room under its name (the lights on now, from all over the home). */
      withRoom: boolean;
      /** Straight under the card's head: no line above it. */
      first: boolean;
      open: boolean;
    };

export function dashRows(sections: readonly DashSectionView[]): DashRow[] {
  let paired = -1;
  return sections.flatMap((section, index): DashRow[] => {
    if (paired === index) return [];
    const next = sections[index + 1];
    if (
      section.kind === 'widget' &&
      section.widget.kind === 'heading' &&
      next?.kind === 'widget' &&
      next.widget.kind === 'tile'
    )
      return [{ key: section.key, kind: 'section', section, open: false, customise: true }];
    if (
      section.kind === 'widget' &&
      section.widget.kind === 'tile' &&
      dashboardSectionWidth(section) === 'small'
    ) {
      const other =
        next?.kind === 'widget' && next.widget.kind === 'tile' && dashboardSectionWidth(next) === 'small'
          ? next
          : null;
      if (other) paired = index + 1;
      return [{ key: section.key, kind: 'pair', section, other, open: false }];
    }
    // The date line is drawn under the title, not among the sections.
    if (section.kind === 'greeting') return [];
    const lights = (list: readonly DashLightView[], withRoom: boolean, afterHead: boolean) =>
      list.map(
        (light, i): DashRow => ({
          key: `${section.key}:${light.key}`,
          kind: 'light',
          light,
          withRoom,
          first: afterHead && i === 0,
          open: i < list.length - 1,
        }),
      );
    if (section.kind === 'lights')
      return [
        { key: `${section.key}:top`, kind: 'lightsTop', section, open: section.lights.length > 0 },
        ...lights(section.lights, false, !section.all),
      ];
    if (section.kind === 'all_lights')
      return [
        { key: `${section.key}:top`, kind: 'everyTop', section, open: section.lights.length > 0 },
        ...lights(section.lights, true, true),
      ];
    return [{ key: section.key, kind: 'section', section, open: false }];
  });
}

/** A piece of a card drawn over several rows of the list: its top with the head, its rows, its bottom. */
function CardPart({
  top = false,
  bottom = false,
  children,
}: {
  top?: boolean;
  bottom?: boolean;
  children: ReactNode;
}) {
  const theme = useTheme();
  const r = (on: boolean) => (on ? 16 : 0);
  return (
    <View
      style={{
        backgroundColor: theme.colors.sf,
        borderColor: theme.colors.line,
        borderLeftWidth: 1,
        borderRightWidth: 1,
        borderTopWidth: top ? 1 : 0,
        borderBottomWidth: bottom ? 1 : 0,
        borderTopLeftRadius: r(top),
        borderTopRightRadius: r(top),
        borderBottomLeftRadius: r(bottom),
        borderBottomRightRadius: r(bottom),
        overflow: 'hidden',
      }}
    >
      {children}
    </View>
  );
}

/** One row of a page. */
export function DashRowView({ row, ctx }: { row: DashRow; ctx: DashCtx }) {
  switch (row.kind) {
    case 'pair':
      return (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Section section={row.section} ctx={ctx} />
          </View>
          <View style={{ flex: 1 }}>{row.other ? <Section section={row.other} ctx={ctx} /> : null}</View>
        </View>
      );
    case 'section':
      if (row.customise && ctx.configureWidget)
        return (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Section section={row.section} ctx={ctx} />
            </View>
            <Touchable
              accessibilityRole="button"
              feedback="fade"
              onPress={ctx.configureWidget}
              hitSlop={{ top: 12, bottom: 12, left: 5, right: 5 }}
            >
              <Text size={14} weight={600}>
                {dashLayoutWords(ctx.o.locale).customise}
              </Text>
            </Touchable>
          </View>
        );
      return <Section section={row.section} ctx={ctx} />;
    case 'lightsTop':
      return (
        <CardPart top bottom={!row.open}>
          <LightsTop section={row.section} ctx={ctx} />
        </CardPart>
      );
    case 'everyTop':
      return (
        <CardPart top bottom={!row.open}>
          <EveryLightOnTop section={row.section} ctx={ctx} />
        </CardPart>
      );
    case 'light':
      return (
        <CardPart bottom={!row.open}>
          <LightRow light={row.light} withRoom={row.withRoom} first={row.first} ctx={ctx} />
        </CardPart>
      );
  }
}

/** A page's sections without a list (a short page, a test). */
export function DashSections({ sections, ctx }: { sections: readonly DashSectionView[]; ctx: DashCtx }) {
  const rows = dashRows(sections);
  return (
    <View>
      {rows.map((row, i) => (
        <View key={row.key} style={{ marginTop: i > 0 && !rows[i - 1]?.open ? DASH_ROW_GAP : 0 }}>
          <DashRowView row={row} ctx={ctx} />
        </View>
      ))}
    </View>
  );
}

/* Rows in cards ------------------------------------------------------------------------------------------------ */

/** A line in the warning's text colour with its triangle: what didn't go. */
function WarnLine({ text, pad = false }: { text: string; pad?: boolean }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        paddingHorizontal: pad ? 16 : 0,
        paddingBottom: pad ? 12 : 0,
      }}
    >
      <View style={{ marginTop: 2 }}>
        <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={1.75} />
      </View>
      <Text size={13} lh={1.45} color={theme.colors.warnText} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** A pressable that opens a page, or plain content when it has none. */
function PageTap({
  ctx,
  page,
  label,
  style,
  children,
}: {
  ctx: DashCtx;
  page: string | null;
  label?: string;
  style: object;
  children: ReactNode;
}) {
  if (!page)
    return (
      <View style={style} accessible={!!label} accessibilityLabel={label}>
        {children}
      </View>
    );
  return (
    <Touchable
      accessibilityRole="link"
      accessibilityLabel={label}
      onPressIn={() => ctx.prefetch?.(page)}
      onPress={() => ctx.open(page)}
      feedback="wash"
      style={style}
    >
      {children}
    </Touchable>
  );
}

/* The sections ------------------------------------------------------------------------------------------------- */

function Section({ section, ctx }: { section: DashSectionView; ctx: DashCtx }) {
  const theme = useTheme();
  const { w } = ctx;
  switch (section.kind) {
    case 'widget': {
      const { widget } = section;
      switch (widget.kind) {
        case 'heading':
          return (
            <Text size={16} weight={600} accessibilityRole="header">
              {widget.title}
            </Text>
          );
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
    case 'lights':
    case 'all_lights':
      // The date line is drawn under the title; lights are rows of their own (`dashRows`).
      return null;
    case 'chips':
      return <Figures section={section} ctx={ctx} />;
    case 'people':
      return <People ctx={ctx} title={section.title} />;
    case 'rooms':
      if (ctx.luminous) return <LuminousRooms section={section} luminous={ctx.luminous} ctx={ctx} />;
      return (
        <View style={{ gap: 10 }}>
          {section.title ? <HomeHeading title={section.title} count={section.count} /> : null}
          {section.style === 'tiles' ? (
            section.rooms.map((r) => <RoomCard key={r.room} room={r} ctx={ctx} />)
          ) : (
            <HomeCard>
              {section.rooms.map((r, i) => (
                <RoomRow key={r.room} room={r} first={i === 0} ctx={ctx} />
              ))}
            </HomeCard>
          )}
        </View>
      );
    case 'pages':
      return (
        <HomeCard>
          {section.title ? <HomeCardHead icon={List} title={section.title} /> : null}
          {section.rows.map((r, i) => (
            <PageTap
              key={r.page}
              ctx={ctx}
              page={r.page}
              label={[r.title, r.status].filter(Boolean).join(', ')}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 56,
                paddingVertical: 10,
                paddingHorizontal: 16,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Text size={14.5} weight={600} numberOfLines={1} style={{ flex: 1 }}>
                {r.title}
              </Text>
              {r.status ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 }}>
                  {r.lit ? <Lightbulb size={15} color={theme.chart.chart2} strokeWidth={1.75} /> : null}
                  <Text size={14} weight={500} mono numberOfLines={1}>
                    {r.status}
                  </Text>
                </View>
              ) : null}
              <ChevronRight size={16} color={theme.colors.mut} />
            </PageTap>
          ))}
        </HomeCard>
      );
    case 'readings':
      return (
        <View style={{ gap: 10 }}>
          {section.title ? <HomeHeading title={section.title} /> : null}
          <Readings items={section.items} ctx={ctx} />
        </View>
      );
    case 'scenes':
      return <Scenes section={section} ctx={ctx} />;
    case 'blinds':
      return (
        <HomeCard>
          <HomeCardHead icon={Blinds} title={section.title ?? w.room.blinds} sub={section.sub} />
          {section.blinds.length === 1 && section.blinds[0]?.closed != null ? (
            <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
              <RoomWindow closed={section.blinds[0].closed} />
            </View>
          ) : null}
          {section.blinds.map((b, i) => (
            <Blind key={b.key} blind={b} first={i === 0} ctx={ctx} />
          ))}
        </HomeCard>
      );
    case 'climate':
      return (
        <HomeCard>
          <HomeCardHead icon={Thermometer} title={section.title ?? w.room.climate} />
          <Climate climate={section.climate} sectionKey={section.key} ctx={ctx} />
        </HomeCard>
      );
    case 'switches':
      return (
        <HomeCard>
          {section.title ? <HomeCardHead icon={DoorOpen} title={section.title} /> : null}
          {section.items.map((it, i) => (
            <SwitchRow key={it.key} item={it} first={i === 0} ctx={ctx} />
          ))}
        </HomeCard>
      );
    case 'energy':
      return <EnergySection title={section.title} ctx={ctx} />;
    case 'charger':
      return <ChargerSection title={section.title} ctx={ctx} />;
    case 'note':
      return (
        <HomeCard>
          {section.title ? <HomeCardHead icon={FileText} title={section.title} /> : null}
          <Text
            size={14.5}
            lh={1.5}
            color={theme.colors.ink2}
            style={{ paddingHorizontal: 16, paddingTop: section.title ? 0 : 14, paddingBottom: 16 }}
          >
            {section.text}
          </Text>
        </HomeCard>
      );
  }
}

/* Figures and All off ------------------------------------------------------------------------------------------ */

type ChipsSection = Extract<DashSectionView, { kind: 'chips' }>;

/**
 * A band of figures, with its title and All off above it at the right. On the first page in the default dashboard's look,
 * the home's lights figure is the hero, with the band's whole-home All off as its Turn all off.
 */
function Figures({ section, ctx }: { section: ChipsSection; ctx: DashCtx }) {
  const lights = ctx.luminous?.hero === section.key ? section.tiles.find((t) => t.lights) : undefined;
  const summary = ctx.luminous && lights ? dashLightSummary(ctx.luminous.overview, ctx.o) : null;
  if (!ctx.luminous || !lights || !summary) return <FigureBand section={section} ctx={ctx} />;
  const home =
    section.offs.find((x) => 'home' in x.off.where) ?? dashOffAction({ home: true }, summary.on, null, ctx.w);
  const rest: ChipsSection = {
    ...section,
    tiles: section.tiles.filter((t) => t !== lights),
    offs: section.offs.filter((x) => !('home' in x.off.where)),
  };
  const press = ctx.press?.key === home.off.press ? ctx.press : null;
  const busy = press?.state === 'sending';
  const failed =
    press?.state === 'done' && press.lightsOff ? dashLightsOffNote(press.lightsOff, ctx.o) : null;
  const page = lights.page;
  return (
    <View style={{ gap: 14 }}>
      {section.title ? <HomeHeading title={section.title} /> : null}
      <LightsHero
        summary={summary}
        o={ctx.o}
        onHeadline={page ? () => ctx.open(page) : null}
        onRoom={ctx.luminous.openRoom}
        off={
          summary.on > 0 || busy
            ? {
                spoken: home.spoken,
                busy,
                disabled: busy || ctx.still,
                onPress: () => askAllOff(home, ctx),
              }
            : null
        }
        note={failed ? { text: failed, warn: true } : null}
      />
      {rest.tiles.length > 0 || rest.offs.length > 0 ? (
        <FigureBand section={{ ...rest, title: null }} ctx={ctx} />
      ) : null}
    </View>
  );
}

/** All off asks first with how many are on, then has the Home box switch its place's lights off. */
function askAllOff(off: DashAllOffView, ctx: DashCtx) {
  const ask = off.off.ask;
  Alert.alert(ask.title, ask.text, [
    { text: ask.no, style: 'cancel' },
    { text: ask.yes, onPress: () => ctx.act(off.off.press, { kind: 'lightsOff', where: off.off.where }) },
  ]);
}

function FigureBand({ section, ctx }: { section: ChipsSection; ctx: DashCtx }) {
  return (
    <View style={{ gap: 10 }}>
      {section.title || section.offs.length > 0 ? (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 8,
          }}
        >
          {section.title ? (
            <View style={{ flexGrow: 1, flexShrink: 1 }}>
              <HomeHeading title={section.title} />
            </View>
          ) : null}
          {section.offs.map((off) => (
            <AllOff key={off.key} off={off} ctx={ctx} />
          ))}
        </View>
      ) : null}
      {section.tiles.length > 0 ? <DashTiles tiles={section.tiles} onOpen={ctx.open} /> : null}
    </View>
  );
}

/**
 * All off: an outline button that asks first with the count (it may reach every light in the home), then switches its
 * place's lights off. Busy while that runs; the lights that didn't go are named beside it.
 */
function AllOff({ off, ctx }: { off: DashAllOffView; ctx: DashCtx }) {
  const theme = useTheme();
  const press = ctx.press?.key === off.off.press ? ctx.press : null;
  const busy = press?.state === 'sending';
  const failed =
    press?.state === 'done' && press.lightsOff ? dashLightsOffNote(press.lightsOff, ctx.o) : null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 }}>
      <DashButton
        icon={LightbulbOff}
        label={off.label}
        accessibilityLabel={off.spoken}
        busy={busy}
        disabled={busy || ctx.still}
        onPress={() => askAllOff(off, ctx)}
        testID={`dash-lights-off-${off.off.press}`}
      />
      {failed ? (
        <Text
          size={13}
          lh={1.4}
          color={theme.colors.warnText}
          accessibilityLiveRegion="polite"
          style={{ flexShrink: 1 }}
        >
          {failed}
        </Text>
      ) : null}
    </View>
  );
}

/* The date line and the mode ----------------------------------------------------------------------------------- */

/** The quiet line under the dashboard's name: the date, outside and wind; then the mode, which opens its menu. */
export function DashDateLine({
  section,
  ctx,
}: {
  section: Extract<DashSectionView, { kind: 'greeting' }>;
  ctx: Pick<DashCtx, 'app' | 'o' | 'w'>;
}) {
  const theme = useTheme();
  return (
    <View>
      {section.parts.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14 }} testID="dash-date">
          {section.parts.map((p) => (
            <Text key={p} size={14} lh={1.45} color={theme.colors.mut}>
              {p}
            </Text>
          ))}
        </View>
      ) : null}
      {section.mode ? <ModeButton ctx={ctx} /> : null}
    </View>
  );
}

/** “Mode: Home ⌄”: Home's mode as a quiet button that opens the mode menu; nothing on a Home box without modes. */
function ModeButton({ ctx }: { ctx: Pick<DashCtx, 'app' | 'o' | 'w'> }) {
  const theme = useTheme();
  const spoken = homeModesSpoken({ major: 2, minor: 14 });
  const mode = useHomeMode(ctx.app, spoken);
  const set = useHomeModeSet(ctx.app);
  if (!mode.data) return null;
  const view = homeModeView(mode.data, { ...ctx.o, person: null });
  return (
    <DashMenu
      label={ctx.w.greeting.modeLabel.replace('{mode}', view.label)}
      title={homeModesWords(ctx.o.locale).mode.label}
      items={view.options.map((x) => ({
        id: x.mode,
        title: x.label,
        checked: x.mode === view.mode,
        onPick: () => set.mutate({ mode: x.mode }),
      }))}
      style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44 }}
    >
      <Text size={14} color={theme.colors.mut}>
        {ctx.w.greeting.mode.replace('{mode}', view.label)}
      </Text>
      <ChevronDown size={15} color={theme.colors.mut} />
    </DashMenu>
  );
}

/* People and rooms ----------------------------------------------------------------------------------------------- */

function People({ ctx, title }: { ctx: DashCtx; title: string | null }) {
  const theme = useTheme();
  const presence = useHomePresence(ctx.app);
  const people = presence.data?.people ?? [];
  if (people.length === 0) return null;
  const w = ctx.w.people;
  const home = people.filter((p) => p.state === 'home').length;
  return (
    <HomeCard>
      <HomeCardHead
        icon={Users}
        title={title ?? w.label}
        sub={w.count.replace('{n}', String(home)).replace('{all}', String(people.length))}
      />
      {people.map((p, i) => {
        const here = p.state === 'home';
        const first = p.name.split(' ')[0] ?? p.name;
        return (
          <View
            key={p.person}
            accessible
            accessibilityLabel={`${p.name}, ${here ? w.home : w.away}`}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 48,
              paddingVertical: 8,
              paddingHorizontal: 16,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <HumanAvatar initials={initialsFor(p.name)} tone={toneFor(p.person)} size={30} />
            <Text size={14.5} weight={600} numberOfLines={1} style={{ flex: 1 }}>
              {first}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  borderWidth: here ? 0 : 1.5,
                  borderColor: theme.colors.mut,
                  backgroundColor: here ? theme.colors.ok : 'transparent',
                }}
              />
              <Text size={13.5} color={here ? theme.colors.ink2 : theme.colors.mut}>
                {here ? w.home : w.away}
              </Text>
            </View>
          </View>
        );
      })}
    </HomeCard>
  );
}

/** The room's own controls stay reachable even when its card opens a dashboard page. */
function LuminousRooms({
  section,
  luminous,
  ctx,
}: {
  section: Extract<DashSectionView, { kind: 'rooms' }>;
  luminous: DashLuminous;
  ctx: DashCtx;
}) {
  const actions: RoomActions = {
    open: (r) => (r.page ? ctx.open(r.page) : luminous.openRoom(r.room)),
    lights: (r) => luminous.openRoom(r.room),
  };
  return (
    <RoomGroups
      groups={[section]}
      findIn={luminous.groups}
      o={ctx.o}
      actions={actions}
      tools={luminous.groups[0]?.key === section.key}
    />
  );
}

/** A room as Rooms' room card: its name and temperature, then what stands out there; it opens the room's page. */
function RoomCard({ room: r, ctx }: { room: DashRoomCardView; ctx: DashCtx }) {
  return (
    <HomeCard>
      <PageTap
        ctx={ctx}
        page={r.page}
        label={r.spoken}
        style={{ minHeight: 56, paddingVertical: 14, paddingHorizontal: 16, gap: 8 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }} testID={`dash-room-${r.room}`}>
          <Text size={16.5} weight={700} tracking={-0.01} numberOfLines={1} style={{ flex: 1 }}>
            {r.name}
          </Text>
          {r.temperature ? (
            <Text size={19} weight={500} mono tracking={-0.02}>
              {r.temperature}
            </Text>
          ) : null}
        </View>
        <DashFacts facts={r.facts} />
      </PageTap>
    </HomeCard>
  );
}

/** A room as a row: its name with its facts under it, its temperature and a chevron. */
function RoomRow({ room: r, first, ctx }: { room: DashRoomCardView; first: boolean; ctx: DashCtx }) {
  const theme = useTheme();
  return (
    <PageTap
      ctx={ctx}
      page={r.page}
      label={r.spoken}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 56,
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text size={14.5} weight={600} numberOfLines={1}>
          {r.name}
        </Text>
        <DashFacts facts={r.facts} />
      </View>
      {r.temperature ? (
        <Text size={14} weight={500} mono>
          {r.temperature}
        </Text>
      ) : null}
      {r.page ? <ChevronRight size={16} color={theme.colors.mut} /> : null}
    </PageTap>
  );
}

/* Readings ----------------------------------------------------------------------------------------------------- */

function Readings({
  items,
  ctx,
}: {
  items: Extract<DashSectionView, { kind: 'readings' }>['items'];
  ctx: DashCtx;
}) {
  const theme = useTheme();
  const charted = useMemo(() => items.filter((i) => i.chart).map((i) => i.value), [items]);
  const sparks = useHomeDashboardSparks(ctx.api, charted, ctx.o);
  const tiles = useMemo(
    () =>
      items.map(
        (it): DashTileView => ({
          key: it.value,
          label: it.label,
          figure: it.figure.figure,
          unit: it.figure.unit,
          sub: null,
          spoken: `${it.label} ${it.figure.text}`,
          page: null,
        }),
      ),
    [items],
  );
  return (
    <DashTiles
      tiles={tiles}
      below={(t) => {
        if (!charted.includes(t.key)) return null;
        const spark = sparks.get(t.key);
        return (
          <View style={{ height: 32, marginTop: 6 }}>
            {spark ? <DashSparkLine spark={spark} color={theme.chart.chart1} /> : null}
          </View>
        );
      }}
    />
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
  withRoom,
  first,
  ctx,
}: {
  light: DashLightView;
  withRoom: boolean;
  first: boolean;
  ctx: DashCtx;
}) {
  const label = l.room ? `${l.name}, ${l.room}` : l.name;
  return (
    <DevRow
      first={first}
      name={l.name}
      line={withRoom ? l.room : null}
      value={l.state}
      off={!l.on}
      testID={`dash-light-${l.key}`}
      ctl={
        <DashSwitch
          on={l.on}
          lit
          label={label}
          disabled={ctx.still || (!l.switch && !l.dim)}
          onChange={(next) => switchLight(ctx, l, next)}
        />
      }
      below={
        l.dimmable && l.dim ? (
          <DashSlider
            value={l.on ? (l.level ?? 0) : 0}
            label={ctx.w.room.brightness.replace('{name}', label)}
            valueText={percentText}
            disabled={ctx.still}
            onSet={(level) => l.dim && ctx.act(l.key, { kind: 'control', target: l.dim, value: level })}
          />
        ) : null
      }
    />
  );
}

/** A lights card's head and its All lights row; its lights are rows of their own. */
function LightsTop({ section, ctx }: { section: LightsSection; ctx: DashCtx }) {
  const w = ctx.w.room;
  const all = section.all;
  const key = `all:${section.key}`;
  const switches = all ? all.lights.filter((l) => dashLightToggle(l, true) !== null) : [];
  const dims = all ? all.lights.flatMap((l) => (l.dim ? [l.dim] : [])) : [];
  const on = (all?.on ?? 0) > 0;
  return (
    <>
      <HomeCardHead
        icon={Lightbulb}
        lit={section.lit}
        title={section.title ?? w.lights}
        sub={section.count}
      />
      {all ? (
        <DevRow
          first
          name={w.all}
          value={all.value}
          valueSub={all.sub}
          off={!on}
          testID={`dash-all-lights-${section.key}`}
          ctl={
            <DashSwitch
              on={on}
              lit
              label={w.all}
              disabled={ctx.still || switches.length === 0}
              onChange={(next) =>
                ctx.act(key, {
                  kind: 'controls',
                  targets: switches.flatMap((l) => dashLightToggle(l, next) ?? []),
                })
              }
            />
          }
          below={
            dims.length > 0 ? (
              <DashSlider
                value={on ? (all.level ?? 0) : 0}
                label={w.brightness.replace('{name}', w.all)}
                valueText={percentText}
                disabled={ctx.still}
                onSet={(level) =>
                  ctx.act(key, { kind: 'controls', targets: dims.map((t) => ({ target: t, value: level })) })
                }
              />
            ) : null
          }
        />
      ) : null}
    </>
  );
}

/** The lights on now: the card's head with All lights off, what didn't go, or that every light is off. */
function EveryLightOnTop({ section, ctx }: { section: EverySection; ctx: DashCtx }) {
  const theme = useTheme();
  const w = ctx.w.allLights;
  const key = 'lights-off:home';
  const press = ctx.press?.key === key ? ctx.press : null;
  const busy = press?.state === 'sending';
  const failed =
    press?.state === 'done' && press.lightsOff ? dashLightsOffNote(press.lightsOff, ctx.o) : null;
  const lit = section.lights.length > 0;
  return (
    <>
      <HomeCardHead
        icon={Lightbulb}
        lit={lit}
        title={section.title ?? w.title}
        sub={section.sub}
        right={
          <DashButton
            icon={LightbulbOff}
            label={w.allOff}
            busy={busy}
            disabled={ctx.still || !lit || busy}
            onPress={() => ctx.act(key, { kind: 'lightsOff', where: { home: true } })}
            testID="dash-all-off"
          />
        }
      />
      {failed ? <WarnLine text={failed} pad /> : null}
      {lit ? null : (
        <Text
          size={14}
          lh={1.45}
          color={theme.colors.mut}
          style={{ paddingHorizontal: 16, paddingBottom: 16 }}
        >
          {w.noneOn}
        </Text>
      )}
    </>
  );
}

/* Scenes ------------------------------------------------------------------------------------------------------- */

/** Buttons for scenes, two to a row; one that went partly keeps a warn border, and the line under them says what. */
function Scenes({ section, ctx }: { section: Extract<DashSectionView, { kind: 'scenes' }>; ctx: DashCtx }) {
  const theme = useTheme();
  const title = section.title ?? ctx.w.room.scenes;
  const press = ctx.press?.key.startsWith('scene:') ? ctx.press : null;
  const partly = press?.state === 'done' && press.scene ? press : null;
  const note = partly?.scene ? dashSceneNote(partly.scene, ctx.o) : null;
  const mine = partly !== null && section.scenes.some((x) => `scene:${x.scene}` === partly.key);
  return (
    <HomeCard>
      <HomeCardHead icon={Sparkles} title={title} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
        <View accessibilityLabel={title} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {section.scenes.map((x) => {
            const key = `scene:${x.scene}`;
            const part = mine && partly?.key === key;
            return (
              <Touchable
                key={x.scene}
                accessibilityRole="button"
                accessibilityLabel={x.name}
                accessibilityState={{
                  busy: ctx.press?.key === key && ctx.press.state === 'sending',
                  disabled: ctx.still,
                }}
                disabled={ctx.still}
                onPress={() => ctx.act(key, { kind: 'scene', scene: x.scene, name: x.name })}
                feedback="wash"
                ringRadius={10}
                style={{
                  flexBasis: '40%',
                  flexGrow: 1,
                  minHeight: 44,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  paddingHorizontal: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: part ? theme.colors.warn : theme.colors.line2,
                  opacity: ctx.still ? 0.5 : 1,
                }}
                testID={`dash-scene-${x.scene}`}
              >
                {part ? <TriangleAlert size={16} color={theme.colors.warnText} strokeWidth={1.75} /> : null}
                <Text size={14} weight={600} numberOfLines={1}>
                  {x.name}
                </Text>
              </Touchable>
            );
          })}
        </View>
        {mine && note ? <WarnLine text={note} /> : null}
      </View>
    </HomeCard>
  );
}

/* Blinds, climate and switches --------------------------------------------------------------------------------- */

function Blind({ blind: b, first, ctx }: { blind: DashBlindView; first: boolean; ctx: DashCtx }) {
  const theme = useTheme();
  const w = ctx.w.room;
  const move = (dir: 'up' | 'down') => {
    if (!b.target || !b.kind) return;
    const value = b.kind === 'closed' ? (dir === 'up' ? 0 : 100) : b.kind === 'move' ? dir : dir === 'up';
    ctx.act(b.key, { kind: 'control', target: b.target, value });
  };
  const position = b.position;
  const moves = !ctx.still && !!b.target && !!b.kind;
  return (
    <DevRow
      first={first}
      name={b.name}
      value={b.state}
      testID={`dash-blind-${b.key}`}
      below={
        position && b.closed !== null ? (
          <DashSlider
            value={b.closed}
            min={position.min}
            max={position.max}
            step={position.step}
            label={b.name}
            valueText={percentText}
            disabled={ctx.still}
            onSet={(value) => ctx.act(b.key, { kind: 'control', target: position.target, value })}
          />
        ) : null
      }
      ctl={
        <View accessibilityLabel={b.name} style={{ flexDirection: 'row', gap: 6 }}>
          <SquareButton label={w.up} disabled={!moves} onPress={() => move('up')}>
            <ChevronUp size={18} color={theme.colors.ink} />
          </SquareButton>
          <SquareButton
            label={w.stop}
            disabled={ctx.still || !b.stop}
            onPress={() => b.stop && ctx.act(b.key, { kind: 'control', target: b.stop, value: 'stop' })}
          >
            <View
              style={{
                width: 10,
                height: 10,
                borderRadius: 2,
                borderWidth: 1.5,
                borderColor: theme.colors.ink,
              }}
            />
          </SquareButton>
          <SquareButton label={w.down} disabled={!moves} onPress={() => move('down')}>
            <ChevronDown size={18} color={theme.colors.ink} />
          </SquareButton>
        </View>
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
  const theme = useTheme();
  const w = ctx.w.room;
  const sp = c.setpoint;
  const step = (by: number) => {
    if (!sp) return;
    const next = Math.round(Math.min(sp.max, Math.max(sp.min, sp.value + by * sp.step)) * 100) / 100;
    if (next !== sp.value) ctx.act(`${sectionKey}:set`, { kind: 'control', target: sp.target, value: next });
  };
  const stepButton = (label: string, disabled: boolean, by: number, icon: ReactNode) => (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => step(by)}
      feedback="wash"
      ringRadius={10}
      style={{
        width: 44,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {icon}
    </Touchable>
  );
  return (
    <>
      {c.dial ? <RoomDial dial={c.dial} label={homeBoxWords(ctx.o.locale).room.now} /> : null}
      <DevRow
        first
        name={c.name}
        value={c.dial ? (sp ? homeBoxWords(ctx.o.locale).room.target : null) : (c.temperature?.text ?? null)}
        line={c.dial ? c.meta : null}
        valueSub={c.dial ? null : c.meta}
        below={
          sp ? (
            <View
              accessibilityLabel={sp.name}
              style={{
                alignSelf: 'flex-start',
                flexDirection: 'row',
                alignItems: 'center',
                marginTop: 6,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.line2,
              }}
            >
              {stepButton(
                w.setLower,
                ctx.still || sp.value <= sp.min,
                -1,
                <Minus size={18} color={theme.colors.ink} />,
              )}
              <Text
                size={14}
                weight={500}
                mono
                accessibilityLiveRegion="polite"
                style={{ minWidth: 76, textAlign: 'center' }}
              >
                {sp.text}
              </Text>
              {stepButton(
                w.setHigher,
                ctx.still || sp.value >= sp.max,
                1,
                <Plus size={18} color={theme.colors.ink} />,
              )}
            </View>
          ) : null
        }
      />
      {c.dial?.draft ? (
        <TemperatureChoice
          key={c.dial.draft.target.value}
          draft={c.dial.draft}
          w={homeBoxWords(ctx.o.locale).room}
          disabled={ctx.still}
          onSet={(target, value) => ctx.act(`${sectionKey}:set`, { kind: 'control', target, value })}
        />
      ) : null}
      {c.modes && c.mode ? (
        <DevRow
          name={w.mode}
          ctl={
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={w.mode}
              style={{
                flexDirection: 'row',
                gap: 2,
                padding: 3,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.line2,
              }}
            >
              {c.modes.map((m) => (
                <Touchable
                  key={m.word}
                  accessibilityRole="radio"
                  accessibilityLabel={m.label}
                  accessibilityState={{ checked: m.on, disabled: ctx.still }}
                  disabled={ctx.still}
                  onPress={() =>
                    !m.on &&
                    c.mode &&
                    ctx.act(`${sectionKey}:mode`, { kind: 'control', target: c.mode, value: m.word })
                  }
                  feedback="wash"
                  ringRadius={7}
                  hitSlop={hitSlopFor(38)}
                  style={{
                    height: 38,
                    paddingHorizontal: 11,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: 7,
                    backgroundColor: m.on ? theme.colors.btn : 'transparent',
                    opacity: ctx.still ? 0.5 : 1,
                  }}
                >
                  <Text
                    size={13.5}
                    weight={m.on ? 600 : 500}
                    color={m.on ? theme.colors.btnfg : theme.colors.ink2}
                    numberOfLines={1}
                  >
                    {m.label}
                  </Text>
                </Touchable>
              ))}
            </View>
          }
        />
      ) : null}
    </>
  );
}

function SwitchRow({ item: it, first, ctx }: { item: DashSwitchView; first: boolean; ctx: DashCtx }) {
  return (
    <DevRow
      first={first}
      name={it.name}
      line={it.room}
      value={it.state}
      testID={`dash-switch-${it.key}`}
      ctl={
        it.control ? (
          <DashSwitch
            on={it.control.on}
            label={it.name}
            disabled={ctx.still}
            onChange={(next) =>
              it.control && ctx.act(it.key, { kind: 'control', target: it.control.target, value: next })
            }
          />
        ) : null
      }
    />
  );
}

/* Energy and the charger --------------------------------------------------------------------------------------- */

/** A card with a title, a quiet line and what it shows (a chart): Home's Energy tab's chart cards. */
function ChartCard({ title, sub, children }: { title: string; sub?: string | null; children: ReactNode }) {
  const theme = useTheme();
  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 10 }}>
        <View style={{ gap: 2 }}>
          <Text size={16.5} weight={700} accessibilityRole="header">
            {title}
          </Text>
          {sub ? (
            <Text size={13} lh={1.45} color={theme.colors.mut}>
              {sub}
            </Text>
          ) : null}
        </View>
        {children}
      </View>
    </HomeCard>
  );
}

/** Energy as Home's Energy tab has it: the tiles of now, today's chart of using and sun, the battery today, the plugs. */
function EnergySection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const { o } = ctx;
  const { t } = useMobileT();
  const w = ctx.w.energy;
  const hw = homeBoxWords(o.locale);
  const energy = useHomeEnergy(ctx.api);
  const e = energy.data;
  const day = homeDay(o);
  const flowIds = e ? [e.chart.using, e.chart.sun].filter((v): v is string => v !== null) : [];
  const flows = useHomeHistory(ctx.api, flowIds.length ? { values: flowIds, day } : null);
  const battery = useHomeHistory(ctx.api, e?.chart.battery ? { values: [e.chart.battery], day } : null);
  if (!e) return null;
  const view = dashEnergyView(e, o);
  if (view.none)
    return (
      <View style={{ gap: 10 }}>
        {title ? <HomeHeading title={title} /> : null}
        <DashQuiet text={w.none} />
      </View>
    );
  // Sun's wash under Using's line, as the Energy tab draws them.
  const flowLines: HomeChartLine[] = (flows.data?.series ?? [])
    .map(
      (s): HomeChartLine =>
        s.value === e.chart.sun
          ? { key: 'sun', name: hw.energy.legendSun, values: [...s.home], swatch: 'chart2', area: true }
          : { key: 'using', name: hw.energy.legendUsing, values: [...s.home], swatch: 'chart1' },
    )
    .sort((a, b) => (a.key === 'sun' ? -1 : b.key === 'sun' ? 1 : 0));
  const batterySeries = battery.data?.series[0];
  return (
    <View style={{ gap: 10 }}>
      {title ? <HomeHeading title={title} /> : null}
      <DashTiles tiles={view.tiles} icons={{ sun: Sun }} />
      {view.chart.using || view.chart.sun ? (
        <ChartCard title={hw.energy.chartTitle}>
          <HomeLegend
            items={[
              { key: 'using', label: hw.energy.legendUsing, swatch: 'chart1' },
              { key: 'sun', label: hw.energy.legendSun, swatch: 'chart2' },
            ]}
          />
          {flows.data && flowLines.length ? (
            <HomeDayChart
              plan={homeChartPlan(flowLines, flows.data.series[0]?.unit ?? 'W', o.locale)}
              {...homeDayOf(flows.data)}
              nowWord={hw.device.now}
              bothWord={t('home.chartBoth')}
              label={hw.energy.chartTitle}
            />
          ) : (
            <View style={{ height: 200 }} />
          )}
        </ChartCard>
      ) : null}
      {view.chart.battery ? (
        <ChartCard title={hw.energy.batteryDay} sub={view.batteryLowest}>
          {battery.data && batterySeries ? (
            <HomeDayChart
              plan={homeChartPlan(
                [
                  {
                    key: 'battery',
                    name: hw.energy.battery,
                    values: [...batterySeries.home],
                    swatch: 'chart3',
                    area: true,
                  },
                ],
                batterySeries.unit,
                o.locale,
              )}
              {...homeDayOf(battery.data)}
              nowWord={hw.device.now}
              bothWord={t('home.chartBoth')}
              label={hw.energy.batteryDay}
              height={160}
            />
          ) : (
            <View style={{ height: 160 }} />
          )}
        </ChartCard>
      ) : null}
      {view.measured.length > 0 ? (
        <HomeCard>
          <HomeCardHead icon={Plug} title={w.measured} sub={view.measuredSub} />
          {view.measured.map((p, i) => (
            <DevRow key={p.device} first={i === 0} name={p.name} line={p.room} value={p.watts} off={p.off} />
          ))}
        </HomeCard>
      ) : null}
    </View>
  );
}

/** The car charger: its tiles, then its card with Charging and the current it may draw. */
function ChargerSection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const w = ctx.w.charger;
  const energy = useHomeEnergy(ctx.api);
  const charger = energy.data?.charger ?? null;
  const device = useHomeDevice(ctx.api, charger?.device ?? null, charger !== null);
  if (!energy.data) return null;
  if (!charger)
    return (
      <View style={{ gap: 10 }}>
        {title ? <HomeHeading title={title} /> : null}
        <DashQuiet text={w.none} />
      </View>
    );
  const c = dashChargerView(charger, device.data?.values ?? [], ctx.o);
  const { charging, current } = c;
  const room = device.data?.device.roomName ?? null;
  return (
    <View style={{ gap: 10 }}>
      {title ? <HomeHeading title={title} /> : null}
      <DashTiles tiles={c.tiles} />
      {charging || current ? (
        <HomeCard>
          <HomeCardHead icon={Car} title={w.title} sub={[c.state, room].filter(Boolean).join(' · ')} />
          {charging ? (
            <DevRow
              first
              name={w.charging}
              line={c.carIn ? null : w.chargingSub}
              ctl={
                <DashSwitch
                  on={charging.on}
                  label={w.charging}
                  disabled={ctx.still || !c.carIn}
                  onChange={(next) =>
                    ctx.act(`charger:${charging.target.value}`, {
                      kind: 'control',
                      target: charging.target,
                      value: next,
                    })
                  }
                />
              }
            />
          ) : null}
          {current ? (
            <DevRow
              first={!charging}
              name={w.current}
              value={current.text}
              below={
                <DashSlider
                  value={current.value}
                  min={current.min}
                  max={current.max}
                  step={current.step}
                  lit={false}
                  label={w.current}
                  valueText={(v) => `${v} A`}
                  disabled={ctx.still}
                  onSet={(v) =>
                    ctx.act(`charger:${current.target.value}`, {
                      kind: 'control',
                      target: current.target,
                      value: v,
                    })
                  }
                />
              }
            />
          ) : null}
        </HomeCard>
      ) : null}
    </View>
  );
}
