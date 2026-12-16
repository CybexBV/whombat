/**
 * A Home dashboard's sections in the phone app, each kind as the mock draws it at phone width: the greeting with the
 * mode chip, chips with All off, people, room tiles two a row (or rows), page rows, readings with today's line, lights with All
 * lights, every light on with All lights off, scenes, blinds ▲ ■ ▼, climate with its set point and modes, switches,
 * energy, the charger and a note. Controls send through the dashboard's tap hook and stay greyed while control is
 * paused. A page is drawn as rows (`dashRows`) for a list that draws only what is on screen: a page may list 96 lights.
 * While the home moves from Home Assistant (2.22) a light Home reaches only through it has its own card: how it goes,
 * its last reading (never a guess from a missing one), On and Off as two buttons and brightness where it may; it is
 * never part of All lights, so no room's tap sends a batch through Home Assistant.
 */

import { useQuery } from '@tanstack/react-query';
import { initialsFor, toneFor } from '@whombat/avatars';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { homeDay } from '@whombat/client/home-box';
import type { HomeBoxApi } from '@whombat/client/home-box/api';
import { homeBoxQueryKey, useHomeDevice, useHomeEnergy } from '@whombat/client/home-box/react';
import {
  type DashBlindView,
  type DashboardView,
  type DashChipIcon,
  type DashChipView,
  type DashClimateView,
  type DashLightView,
  type DashSectionView,
  dashAllLights,
  dashChargerView,
  dashEnergyHours,
  dashEnergyView,
  dashLightToggle,
  type HomeAppApi,
  type HomeDashboardWords,
  homeModesSpoken,
  homeModesWords,
  homeModeView,
  homeMoveInLight,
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
import Flame from 'lucide-react-native/icons/flame';
import Snowflake from 'lucide-react-native/icons/snowflake';
import { type ReactNode, useMemo } from 'react';
import { Alert, View, type ViewStyle } from 'react-native';
import { HumanAvatar } from '../../../avatars/Avatars';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { tint } from '../../../ui/glanceColors';
import {
  BatteryMedium,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  DoorOpen,
  Droplet,
  House,
  Lightbulb,
  type LucideIcon,
  Luggage,
  Minus,
  Moon,
  Plug,
  Plus,
  Power,
  Sparkles,
  Sun,
  Thermometer,
  Wind,
  Zap,
} from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { MoveInLightCard } from './moveInLight';
import {
  Aic,
  DASH_ICONS,
  DashCard,
  DashDimmer,
  DashLabel,
  DashMenu,
  DashQuiet,
  DashSparkLine,
  DashSwitch,
  RoundButton,
  useAccent,
} from './parts';

/** Everything a section needs besides its own view. */
export interface DashCtx {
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
  /** The Home box speaks the familiar move-in (Home API 2.22): its lights reached through Home Assistant are drawn so. */
  moveIn?: boolean;
  /** The owner's routes of this page's taps while the home moves (`useHomeMoveInTaps`); null for anyone else. */
  taps?: HomeMoveInTaps | null;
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

/**
 * A page as rows for a list: a section is one row, except that each light card of a lights section and of the lights
 * on now is a row of its own, so a long page draws only the cards on screen.
 */
export type DashRow =
  | { key: string; kind: 'section'; section: DashSectionView }
  | { key: string; kind: 'lightsTop'; section: Extract<DashSectionView, { kind: 'lights' }> }
  | { key: string; kind: 'everyTop'; section: Extract<DashSectionView, { kind: 'all_lights' }> }
  | { key: string; kind: 'light'; light: DashLightView };

export function dashRows(sections: readonly DashSectionView[]): DashRow[] {
  return sections.flatMap((section): DashRow[] => {
    const lights = (list: readonly DashLightView[]) =>
      list.map((light): DashRow => ({ key: `${section.key}:${light.key}`, kind: 'light', light }));
    if (section.kind === 'lights')
      return [{ key: `${section.key}:top`, kind: 'lightsTop', section }, ...lights(section.lights)];
    if (section.kind === 'all_lights')
      return [{ key: `${section.key}:top`, kind: 'everyTop', section }, ...lights(section.lights)];
    return [{ key: section.key, kind: 'section', section }];
  });
}

/** One row of a page, its parts 10 apart as the page has them. */
export function DashRowView({ row, ctx }: { row: DashRow; ctx: DashCtx }) {
  return (
    <View style={{ gap: 10 }}>
      {row.kind === 'section' ? (
        <Section section={row.section} ctx={ctx} />
      ) : row.kind === 'lightsTop' ? (
        <LightsTop section={row.section} ctx={ctx} />
      ) : row.kind === 'everyTop' ? (
        <EveryLightOn lights={row.section.lights} title={row.section.title} ctx={ctx} />
      ) : (
        <LightCard light={row.light} ctx={ctx} />
      )}
    </View>
  );
}

export function DashSections({ sections, ctx }: { sections: readonly DashSectionView[]; ctx: DashCtx }) {
  return (
    <View style={{ gap: 10 }}>
      {dashRows(sections).map((row) => (
        <DashRowView key={row.key} row={row} ctx={ctx} />
      ))}
    </View>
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
  style,
}: {
  chip: DashChipView;
  off: NonNullable<DashChipView['off']>;
  ctx: DashCtx;
  style: ViewStyle;
}) {
  const theme = useTheme();
  const busy = ctx.press?.key === off.press && ctx.press.state === 'sending';
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={chip.spoken}
      accessibilityState={{ busy }}
      disabled={busy || ctx.still}
      onPress={() =>
        Alert.alert(off.ask.title, off.ask.text, [
          { text: off.ask.no, style: 'cancel' },
          { text: off.ask.yes, onPress: () => ctx.act(off.press, { kind: 'lightsOff', where: off.where }) },
        ])
      }
      feedback="wash"
      ringRadius={12}
      style={[style, (busy || ctx.still) && { opacity: 0.6 }]}
      testID={`dash-lights-off-${off.press}`}
    >
      <Power size={15} color={theme.chart.chart2} strokeWidth={1.75} />
      {chip.label ? (
        // A floor's or a room's chip names its place under “All off”: a third of a phone is too narrow for both on one line.
        <View style={{ flexShrink: 1, minWidth: 0 }}>
          <Text size={13.5} weight={500} mono numberOfLines={1}>
            {chip.figure}
          </Text>
          <Text
            size={11.5}
            color={theme.colors.mut}
            numberOfLines={1}
            testID={`dash-lights-off-place-${off.press}`}
          >
            {chip.label}
          </Text>
        </View>
      ) : (
        <Text size={13.5} weight={500} mono numberOfLines={1}>
          {chip.figure}
        </Text>
      )}
    </Touchable>
  );
}

/** The spacers a short last row of chips takes, at most two. */
const ROW_GAPS = ['gap-1', 'gap-2'] as const;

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
      ringRadius={16}
      style={style}
    >
      {children}
    </Touchable>
  );
}

function Section({ section, ctx }: { section: DashSectionView; ctx: DashCtx }) {
  const theme = useTheme();
  const lit = theme.chart.chart2;
  const { w } = ctx;
  const label = (fallback: string | null, right?: string | null) => {
    const title = section.title ?? fallback;
    return title ? <DashLabel right={right ?? null}>{title}</DashLabel> : null;
  };
  switch (section.kind) {
    case 'greeting':
      return <Greeting hello={section.hello} when={section.when} mode={section.mode} ctx={ctx} />;
    case 'chips': {
      const chipStyle = (lit_: boolean) => ({
        flex: 1,
        minHeight: 44,
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        gap: 6,
        paddingHorizontal: 8,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: lit_ ? tint(lit, 0.45) : theme.colors.line,
        backgroundColor: lit_ ? tint(lit, 0.08) : theme.colors.sf,
      });
      // Three to a row, as the mock has them; a short last row keeps the same widths.
      const rows: (typeof section.chips)[] = [];
      for (let i = 0; i < section.chips.length; i += 3) rows.push(section.chips.slice(i, i + 3));
      return (
        <>
          {label(null)}
          {rows.map((row) => (
            <View key={row.map((c) => c.key).join(' ')} style={{ flexDirection: 'row', gap: 8 }}>
              {row.map((c) =>
                c.off ? (
                  <AllOffChip key={c.key} chip={c} off={c.off} ctx={ctx} style={chipStyle(false)} />
                ) : (
                  <PageTap key={c.key} ctx={ctx} page={c.page} label={c.spoken} style={chipStyle(c.lit)}>
                    {(() => {
                      const Icon = CHIP_ICONS[c.icon];
                      return (
                        <Icon
                          size={15}
                          color={c.lit ? lit : c.icon === 'bolt' ? theme.chart.chart1 : theme.colors.ink2}
                          strokeWidth={1.75}
                        />
                      );
                    })()}
                    <Text size={13.5} weight={500} mono numberOfLines={1}>
                      {c.unit ? `${c.figure} ${c.unit}` : c.figure}
                    </Text>
                  </PageTap>
                ),
              )}
              {/* A short last row keeps its chips a third wide, as the rows above: its spacers take a chip's padding
                  and border too, which a chip keeps whatever its share of the row. */}
              {rows.length > 1
                ? ROW_GAPS.slice(0, 3 - row.length).map((gap) => (
                    <View
                      key={gap}
                      style={{ flex: 1, paddingHorizontal: 8, borderWidth: 1, borderColor: 'transparent' }}
                    />
                  ))
                : null}
            </View>
          ))}
        </>
      );
    }
    case 'people':
      return <People ctx={ctx} title={section.title} />;
    case 'rooms':
      return (
        <>
          {label(null)}
          {section.style === 'tiles' ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {section.tiles.map((t) => (
                <PageTap
                  key={t.room}
                  ctx={ctx}
                  page={t.page}
                  label={t.spoken}
                  style={{
                    // Two to a row down to a 320 px phone: a basis that leaves room for the gap, grown to fill the row.
                    width: '40%',
                    flexGrow: 1,
                    maxWidth: '50%',
                    padding: 14,
                    gap: 6,
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: t.lit ? tint(lit, 0.45) : theme.colors.line,
                    backgroundColor: t.lit ? tint(lit, 0.08) : theme.colors.sf,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                    <Aic icon={DASH_ICONS[t.icon]} size={32} off={!t.lit} color={t.lit ? lit : undefined} />
                    {t.lightsOn > 0 ? (
                      <View
                        style={{
                          marginLeft: 'auto',
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 3,
                          paddingHorizontal: 8,
                          height: 24,
                          borderRadius: 12,
                          backgroundColor: tint(lit, 0.14),
                        }}
                      >
                        <Lightbulb size={13} color={lit} strokeWidth={1.75} />
                        <Text size={12.5} weight={600} color={lit}>
                          {String(t.lightsOn)}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text size={15} weight={600} numberOfLines={1} style={{ marginTop: 10 }}>
                    {t.name}
                  </Text>
                  {(t.temperature ?? t.humidity) ? (
                    <Text size={17} weight={600} mono>
                      {(t.temperature ?? t.humidity)?.figure}
                      <Text size={11} mono color={theme.colors.mut}>
                        {(t.temperature ?? t.humidity)?.unit ?? ''}
                        {t.temperature && t.humidity ? ` · ${t.humidity.text}` : ''}
                      </Text>
                    </Text>
                  ) : null}
                  {t.status ? (
                    <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
                      {t.status}
                    </Text>
                  ) : null}
                </PageTap>
              ))}
            </View>
          ) : (
            <DashCard>
              {section.tiles.map((t, i) => (
                <PageRow
                  key={t.room}
                  ctx={ctx}
                  page={t.page}
                  first={i === 0}
                  icon={DASH_ICONS[t.icon]}
                  title={t.name}
                  status={t.lit ? w.rooms.lightsOn(t.lightsOn) : (t.temperature?.text ?? t.status)}
                  lit={t.lit}
                  label={t.spoken}
                />
              ))}
            </DashCard>
          )}
        </>
      );
    case 'pages':
      return (
        <>
          {label(null)}
          <DashCard>
            {section.rows.map((r, i) => (
              <PageRow
                key={r.page}
                ctx={ctx}
                page={r.page}
                first={i === 0}
                icon={DASH_ICONS[r.icon]}
                title={r.title}
                status={r.status}
                lit={r.lit}
              />
            ))}
          </DashCard>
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
    case 'all_lights':
      // Drawn as rows of their own (`dashRows`).
      return null;
    case 'scenes':
      return (
        <>
          {label(null)}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {section.scenes.map((x) => {
              const key = `scene:${x.scene}`;
              // Lit once it is all set; one that went partly says so in its note instead.
              const done = ctx.press?.key === key && ctx.press.state === 'done' && !ctx.press.scene;
              return (
                <Touchable
                  key={x.scene}
                  accessibilityLabel={x.name}
                  accessibilityState={{ busy: ctx.press?.key === key && ctx.press.state === 'sending' }}
                  disabled={ctx.still}
                  onPress={() => ctx.act(key, { kind: 'scene', scene: x.scene, name: x.name })}
                  feedback="wash"
                  ringRadius={14}
                  style={{
                    width: '28%',
                    flexGrow: 1,
                    minHeight: 62,
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: done ? tint(lit, 0.45) : theme.colors.line,
                    backgroundColor: done ? tint(lit, 0.08) : theme.colors.sf,
                    opacity: ctx.still ? 0.5 : 1,
                  }}
                >
                  <Sparkles size={18} color={done ? lit : theme.colors.ink2} strokeWidth={1.75} />
                  <Text size={13} weight={600} numberOfLines={1}>
                    {x.name}
                  </Text>
                </Touchable>
              );
            })}
          </View>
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
          {section.items.map((it) => {
            const color =
              it.tone === 'ok'
                ? theme.colors.okText
                : it.tone === 'warn'
                  ? theme.colors.warnText
                  : theme.colors.mut;
            return (
              <DashCard key={it.key}>
                <View
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, minHeight: 64 }}
                >
                  <Aic
                    icon={DASH_ICONS[it.icon]}
                    size={36}
                    off={it.tone === 'quiet'}
                    color={
                      it.tone === 'ok' ? theme.colors.ok : it.tone === 'warn' ? theme.colors.warn : undefined
                    }
                  />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text size={15} weight={600} numberOfLines={1}>
                      {it.name}
                    </Text>
                    <Text size={13} color={color}>
                      {it.state}
                    </Text>
                  </View>
                  {it.control ? (
                    <DashSwitch
                      on={it.control.on}
                      label={it.name}
                      disabled={ctx.still}
                      onChange={(next) =>
                        it.control &&
                        ctx.act(it.key, { kind: 'control', target: it.control.target, value: next })
                      }
                    />
                  ) : null}
                </View>
              </DashCard>
            );
          })}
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
          <DashCard style={{ padding: 16 }}>
            <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
              {section.text}
            </Text>
          </DashCard>
        </>
      );
  }
}

function PageRow({
  ctx,
  page,
  first,
  icon,
  title,
  status,
  lit,
  label,
}: {
  ctx: DashCtx;
  page: string | null;
  first: boolean;
  icon: LucideIcon;
  title: string;
  status: string | null;
  lit: boolean;
  label?: string;
}) {
  const theme = useTheme();
  return (
    <PageTap
      ctx={ctx}
      page={page}
      {...(label !== undefined && { label })}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 56,
        paddingHorizontal: 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Aic icon={icon} size={34} off />
      <Text size={15} weight={600} numberOfLines={1} style={{ flex: 1 }}>
        {title}
      </Text>
      {status ? (
        <Text size={13.5} color={lit ? theme.chart.chart2 : theme.colors.mut} numberOfLines={1}>
          {status}
        </Text>
      ) : null}
      {page ? <ChevronRight size={16} color={theme.colors.mut} /> : null}
    </PageTap>
  );
}

/* The greeting and the mode chip ------------------------------------------------------------------------------- */

function Greeting({ hello, when, mode, ctx }: { hello: string; when: string; mode: boolean; ctx: DashCtx }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 4 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={28} weight={700} tracking={-0.02} accessibilityRole="header">
          {hello}
        </Text>
        <Text size={14} lh={1.4} color={theme.colors.mut} style={{ marginTop: 4 }}>
          {when}
        </Text>
      </View>
      {mode ? <ModeChip ctx={ctx} /> : null}
    </View>
  );
}

function ModeChip({ ctx }: { ctx: DashCtx }) {
  const theme = useTheme();
  const spoken = homeModesSpoken({ major: 2, minor: 14 });
  const mode = useHomeMode(ctx.app, spoken);
  const set = useHomeModeSet(ctx.app);
  if (!mode.data) return null;
  const view = homeModeView(mode.data, { ...ctx.o, person: null });
  const Icon = MODE_ICONS[view.mode];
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
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        height: 44,
        paddingHorizontal: 14,
        borderRadius: 22,
        borderWidth: 1,
        borderColor: theme.colors.line2,
      }}
    >
      <Icon size={16} color={theme.colors.ink2} strokeWidth={1.75} />
      <Text size={14} weight={600}>
        {view.label}
      </Text>
    </DashMenu>
  );
}

/* People --------------------------------------------------------------------------------------------------------- */

/** How many people share a row; a household with more goes on in a second row of the same widths. */
const PEOPLE_PER_ROW = 4;

function People({ ctx, title }: { ctx: DashCtx; title: string | null }) {
  const theme = useTheme();
  const presence = useHomePresence(ctx.app);
  const people = presence.data?.people ?? [];
  if (people.length === 0) return null;
  const w = ctx.w.people;
  const rows: (typeof people)[] = [];
  for (let at = 0; at < people.length; at += PEOPLE_PER_ROW) rows.push(people.slice(at, at + PEOPLE_PER_ROW));
  const columns = Math.min(people.length, PEOPLE_PER_ROW);
  return (
    <>
      {title ? <DashLabel>{title}</DashLabel> : null}
      <View style={{ gap: 8 }} accessibilityLabel={title ?? w.label}>
        {rows.map((row) => (
          <View key={row[0]?.person} style={{ flexDirection: 'row', gap: 8 }}>
            {row.map((p) => {
              const home = p.state === 'home';
              const first = p.name.split(' ')[0] ?? p.name;
              return (
                <View
                  key={p.person}
                  accessible
                  accessibilityLabel={`${p.name}, ${home ? w.home : w.away}`}
                  style={{
                    flex: 1,
                    alignItems: 'center',
                    paddingVertical: 12,
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: theme.colors.line,
                    backgroundColor: theme.colors.sf,
                    opacity: home ? 1 : 0.75,
                  }}
                >
                  <View>
                    <HumanAvatar initials={initialsFor(p.name)} tone={toneFor(p.person)} size={38} />
                    <View
                      style={{
                        position: 'absolute',
                        right: -1,
                        bottom: -1,
                        width: 12,
                        height: 12,
                        borderRadius: 6,
                        borderWidth: 2,
                        borderColor: theme.colors.sf,
                        backgroundColor: home ? theme.colors.ok : theme.colors.mut,
                      }}
                    />
                  </View>
                  <Text size={14} weight={600} numberOfLines={1} style={{ marginTop: 6 }}>
                    {first}
                  </Text>
                  <Text size={12.5} color={theme.colors.mut}>
                    {home ? w.home : w.away}
                  </Text>
                </View>
              );
            })}
            {/* The last row keeps the first row's widths. */}
            {Array.from({ length: columns - row.length }, (_, k) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: empty places, all alike; only their number counts
              <View key={k} style={{ flex: 1 }} />
            ))}
          </View>
        ))}
      </View>
    </>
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
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {items.map((it) => {
        const spark = it.chart ? sparks.get(it.value) : undefined;
        return (
          <DashCard key={it.value} style={{ width: '28%', flexGrow: 1, padding: 12, gap: 4 }}>
            <Text
              size={10}
              weight={500}
              mono
              uppercase
              tracking={0.1}
              color={theme.colors.mut}
              numberOfLines={1}
            >
              {it.label}
            </Text>
            <Text size={19} weight={600} mono accessibilityLabel={`${it.label} ${it.figure.text}`}>
              {it.figure.figure}
              {it.figure.unit ? (
                <Text size={11} mono color={theme.colors.mut}>
                  {it.figure.unit}
                </Text>
              ) : null}
            </Text>
            {spark ? <DashSparkLine spark={spark} color={theme.chart[it.tone]} /> : null}
          </DashCard>
        );
      })}
    </View>
  );
}

/* Lights ------------------------------------------------------------------------------------------------------- */

function switchLight(ctx: DashCtx, l: DashLightView, next: boolean) {
  const set = dashLightToggle(l, next);
  if (set) ctx.act(l.key, { kind: 'control', ...set });
}

function LightHead({
  name,
  sub,
  on,
  label,
  disabled,
  onSwitch,
}: {
  name: string;
  sub: string;
  on: boolean;
  label: string;
  disabled: boolean;
  onSwitch: (next: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Aic icon={Lightbulb} size={34} off={!on} color={on ? theme.chart.chart2 : undefined} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={600} numberOfLines={1}>
          {name}
        </Text>
        <Text size={13} color={theme.colors.mut} numberOfLines={1}>
          {sub}
        </Text>
      </View>
      <DashSwitch on={on} lit label={label} disabled={disabled} onChange={onSwitch} />
    </View>
  );
}

/**
 * A light that only Home Assistant reaches while the home moves, or one the dashboard names by its brought-in reference:
 * never part of a group's tap (All lights), so a room's switch can't send a batch through Home Assistant.
 */
function viaHomeAssistant(ctx: DashCtx, l: DashLightView): boolean {
  return !!ctx.moveIn && homeMoveInLight(l, ctx.taps?.rows.get(l.key), ctx.o) !== null;
}

function LightCard({ light, ctx }: { light: DashLightView; ctx: DashCtx }) {
  const moved = ctx.moveIn ? homeMoveInLight(light, ctx.taps?.rows.get(light.key), ctx.o) : null;
  if (moved)
    return <MoveInLightCard moved={moved} known={!!ctx.taps?.rows.get(light.key)?.reading} ctx={ctx} />;
  return <HomeLightCard light={light} ctx={ctx} />;
}

function HomeLightCard({ light: l, ctx }: { light: DashLightView; ctx: DashCtx }) {
  const label = l.room ? `${l.name}, ${l.room}` : l.name;
  return (
    <DashCard lit={l.on} style={{ padding: 14, gap: 4 }}>
      <LightHead
        name={l.name}
        sub={l.room ? `${l.room} · ${l.state}` : l.state}
        on={l.on}
        label={label}
        disabled={ctx.still || (!l.switch && !l.dim)}
        onSwitch={(next) => switchLight(ctx, l, next)}
      />
      {l.dimmable && l.dim ? (
        <DashDimmer
          level={l.level ?? 0}
          on={l.on}
          label={ctx.w.room.brightness.replace('{name}', label)}
          disabled={ctx.still}
          onSet={(level) => l.dim && ctx.act(l.key, { kind: 'control', target: l.dim, value: level })}
        />
      ) : null}
    </DashCard>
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
  // Home's own lights only: one reached through Home Assistant is switched on its own card, one tap at a time.
  const own = all.lights.filter((l) => !viaHomeAssistant(ctx, l));
  if (!own.length) return null;
  const group = dashAllLights(own, ctx.o);
  const switches = own.filter((l) => dashLightToggle(l, true) !== null);
  const dims = own.flatMap((l) => (l.dim ? [l.dim] : []));
  const on = group.on > 0;
  return (
    <DashCard lit={on} style={{ padding: 14, gap: 4 }}>
      <LightHead
        name={w.all}
        sub={group.sub}
        on={on}
        label={w.all}
        disabled={ctx.still || switches.length === 0}
        onSwitch={(next) =>
          ctx.act(key, {
            kind: 'controls',
            targets: switches.flatMap((l) => dashLightToggle(l, next) ?? []),
          })
        }
      />
      {dims.length > 0 ? (
        <DashDimmer
          level={group.level ?? 0}
          on={on}
          label={w.brightness.replace('{name}', w.all)}
          disabled={ctx.still}
          onSet={(level) =>
            ctx.act(key, { kind: 'controls', targets: dims.map((t) => ({ target: t, value: level })) })
          }
        />
      ) : null}
    </DashCard>
  );
}

/** A lights section's label and its All lights card; its lights are rows of their own. */
function LightsTop({
  section,
  ctx,
}: {
  section: Extract<DashSectionView, { kind: 'lights' }>;
  ctx: DashCtx;
}) {
  const title = section.title ?? ctx.w.room.lights;
  return (
    <>
      <DashLabel
        right={section.lights.some((l) => viaHomeAssistant(ctx, l)) ? null : (section.count ?? null)}
      >
        {title}
      </DashLabel>
      {section.all ? <AllLightsCard all={section.all} sectionKey={section.key} ctx={ctx} /> : null}
    </>
  );
}

/** The lights on now: All lights off, then the label or that none is on; the cards are rows of their own. */
function EveryLightOn({
  lights,
  title,
  ctx,
}: {
  lights: DashLightView[];
  title: string | null;
  ctx: DashCtx;
}) {
  const theme = useTheme();
  const w = ctx.w.allLights;
  const key = 'lights-off:home';
  return (
    <>
      {title ? <DashLabel>{title}</DashLabel> : null}
      <Touchable
        accessibilityLabel={w.allOff}
        accessibilityState={{ busy: ctx.press?.key === key && ctx.press.state === 'sending' }}
        disabled={ctx.still || lights.length === 0}
        onPress={() => ctx.act(key, { kind: 'lightsOff', where: { home: true } })}
        feedback="fade"
        ringRadius={14}
        style={{
          height: 52,
          borderRadius: 14,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          backgroundColor: theme.colors.btn,
          opacity: ctx.still || lights.length === 0 ? 0.45 : 1,
        }}
      >
        <Power size={18} color={theme.colors.btnfg} />
        <Text size={15} weight={600} color={theme.colors.btnfg}>
          {w.allOff}
        </Text>
      </Touchable>
      {lights.length > 0 ? (
        <DashLabel>{w.onNow.replace('{n}', String(lights.length))}</DashLabel>
      ) : (
        <DashQuiet text={w.noneOn} />
      )}
    </>
  );
}

/* Blinds and climate ------------------------------------------------------------------------------------------- */

function Blind({ blind: b, ctx }: { blind: DashBlindView; ctx: DashCtx }) {
  const theme = useTheme();
  const w = ctx.w.room;
  const move = (dir: 'up' | 'down') => {
    if (!b.target || !b.kind) return;
    const value = b.kind === 'closed' ? (dir === 'up' ? 0 : 100) : b.kind === 'move' ? dir : dir === 'up';
    ctx.act(b.key, { kind: 'control', target: b.target, value });
  };
  return (
    <DashCard>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12 }}>
        <Aic icon={DASH_ICONS.blinds} size={34} off />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={600} numberOfLines={2}>
            {b.name}
          </Text>
          <Text size={13} color={theme.colors.mut}>
            {b.state}
          </Text>
        </View>
        <RoundButton label={w.up} disabled={ctx.still || !b.target || !b.kind} onPress={() => move('up')}>
          <ChevronUp size={18} color={theme.colors.ink} />
        </RoundButton>
        <RoundButton
          label={w.stop}
          disabled={ctx.still || !b.stop}
          onPress={() => b.stop && ctx.act(b.key, { kind: 'control', target: b.stop, value: 'stop' })}
        >
          <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: theme.colors.ink }} />
        </RoundButton>
        <RoundButton label={w.down} disabled={ctx.still || !b.target || !b.kind} onPress={() => move('down')}>
          <ChevronDown size={18} color={theme.colors.ink} />
        </RoundButton>
      </View>
    </DashCard>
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
  return (
    <DashCard style={{ padding: 18, gap: 12 }}>
      <View>
        <Text size={10.5} weight={500} mono uppercase tracking={0.12} color={theme.colors.mut}>
          {w.inside}
        </Text>
        {c.temperature ? (
          <Text size={36} weight={600} mono style={{ marginTop: 6 }}>
            {c.temperature.figure}
            {c.temperature.unit ? (
              <Text size={16} mono color={theme.colors.mut}>
                {c.temperature.unit}
              </Text>
            ) : null}
          </Text>
        ) : null}
        {c.meta ? (
          <Text size={13.5} color={theme.colors.mut}>
            {c.meta}
          </Text>
        ) : null}
      </View>
      {sp ? (
        <View
          accessibilityLabel={sp.name}
          style={{
            alignSelf: 'flex-start',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingHorizontal: 4,
            borderRadius: 26,
            borderWidth: 1,
            borderColor: theme.colors.line2,
          }}
        >
          <Touchable
            accessibilityLabel={w.setLower}
            disabled={ctx.still || sp.value <= sp.min}
            onPress={() => step(-1)}
            feedback="wash"
            ringRadius={22}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Minus size={18} color={theme.colors.ink} />
          </Touchable>
          <Text
            size={16}
            weight={600}
            mono
            color={c.heating ? theme.chart.chart2 : theme.colors.ink}
            accessibilityLiveRegion="polite"
          >
            {sp.text}
          </Text>
          <Touchable
            accessibilityLabel={w.setHigher}
            disabled={ctx.still || sp.value >= sp.max}
            onPress={() => step(1)}
            feedback="wash"
            ringRadius={22}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Plus size={18} color={theme.colors.ink} />
          </Touchable>
        </View>
      ) : null}
      {c.modes && c.mode ? (
        <View
          accessibilityLabel={w.climate}
          style={{
            flexDirection: 'row',
            padding: 4,
            gap: 4,
            borderRadius: 14,
            backgroundColor: theme.colors.sf2,
          }}
        >
          {c.modes.map((m) => {
            const Icon = m.icon ? CLIMATE_ICONS[m.icon] : null;
            return (
              <Touchable
                key={m.word}
                accessibilityRole="button"
                accessibilityLabel={m.label}
                accessibilityState={{ selected: m.on, disabled: ctx.still }}
                disabled={ctx.still}
                onPress={() =>
                  !m.on &&
                  c.mode &&
                  ctx.act(`${sectionKey}:mode`, { kind: 'control', target: c.mode, value: m.word })
                }
                feedback="wash"
                ringRadius={10}
                style={{
                  flex: 1,
                  height: 44,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  borderRadius: 10,
                  backgroundColor: m.on ? theme.colors.sf : 'transparent',
                }}
              >
                {Icon ? (
                  <Icon
                    size={16}
                    color={m.on && m.icon === 'flame' ? theme.chart.chart2 : theme.colors.ink2}
                  />
                ) : null}
                <Text
                  size={14}
                  weight={m.on ? 600 : 500}
                  color={m.on && m.icon === 'flame' ? theme.chart.chart2 : theme.colors.ink}
                >
                  {m.label}
                </Text>
              </Touchable>
            );
          })}
        </View>
      ) : null}
    </DashCard>
  );
}

/* Energy and the charger --------------------------------------------------------------------------------------- */

const TILE_ICONS = { sun: Sun, grid: Zap, battery: BatteryMedium, house: House } as const;

function EnergySection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const theme = useTheme();
  const accent = useAccent();
  const { o } = ctx;
  const w = ctx.w.energy;
  const energy = useHomeEnergy(ctx.api);
  const e = energy.data;
  const view = useMemo(() => (e ? dashEnergyView(e, o) : null), [e, o]);
  const charted = useMemo(() => view?.charted ?? [], [view]);
  const sparks = useHomeDashboardSparks(ctx.api, charted, o);
  const day = homeDay(o);
  const dayRead = useQuery({
    queryKey: homeBoxQueryKey('history', { values: charted, day }),
    queryFn: () => ctx.api.call('history', { values: charted, day }),
    enabled: charted.length > 0,
    staleTime: 60_000,
    retry: false,
  });
  if (!e || !view) return null;
  if (view.none) return <DashQuiet text={w.none} />;
  const hours = dashEnergyHours(e, dayRead.data, o);
  return (
    <>
      {title ? <DashLabel>{title}</DashLabel> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {view.tiles.map((t) => {
          const Icon = TILE_ICONS[t.key];
          const color = accent(t.accent);
          const line = t.spark ? sparks.get(t.spark) : undefined;
          return (
            <DashCard key={t.key} style={{ width: '40%', flexGrow: 1, maxWidth: '50%', padding: 14, gap: 4 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Icon size={15} color={color} strokeWidth={1.75} />
                <Text size={10.5} weight={500} mono uppercase tracking={0.12} color={theme.colors.mut}>
                  {t.label}
                </Text>
              </View>
              <Text size={21} weight={600} mono>
                {t.figure.figure}
                {t.figure.unit ? (
                  <Text size={12} mono color={theme.colors.mut}>
                    {t.figure.unit}
                  </Text>
                ) : null}
              </Text>
              <Text size={12.5} lh={1.35} color={theme.colors.ink2}>
                {t.sub}
              </Text>
              <View style={{ height: 40 }}>{line ? <DashSparkLine spark={line} color={color} /> : null}</View>
            </DashCard>
          );
        })}
      </View>
      {hours ? (
        <>
          <DashLabel>{w.day}</DashLabel>
          <DashCard style={{ padding: 16, gap: 12 }}>
            <View style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap' }}>
              <Legend color={theme.colors.line2} text={w.use} />
              <Legend color={theme.chart.chart2} text={w.sunPart} />
              <Legend color={theme.colors.line} text={w.later} />
            </View>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{ height: 110, flexDirection: 'row', alignItems: 'flex-end', gap: 3 }}
            >
              {hours.map((h, hour) => (
                <View
                  // biome-ignore lint/suspicious/noArrayIndexKey: the hours of the day are the keys
                  key={hour}
                  style={{
                    flex: 1,
                    height: h.later ? 2 : `${Math.max(2, h.height * 100)}%`,
                    borderRadius: 2,
                    backgroundColor: h.later ? theme.colors.line : theme.colors.line2,
                    justifyContent: 'flex-end',
                    overflow: 'hidden',
                  }}
                >
                  {h.later ? null : (
                    <View style={{ height: `${h.sun * 100}%`, backgroundColor: theme.chart.chart2 }} />
                  )}
                </View>
              ))}
            </View>
            <View style={{ flexDirection: 'row' }}>
              {['00', '06', '12', '18'].map((at) => (
                <Text key={at} size={11} mono color={theme.colors.mut} style={{ flex: 1 }}>
                  {at}
                </Text>
              ))}
            </View>
          </DashCard>
        </>
      ) : null}
      {view.battery ? (
        <DashCard style={{ padding: 16, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Aic icon={BatteryMedium} size={36} color={theme.chart.chart3} />
            <View>
              <Text size={16} weight={700}>
                {w.battery}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {view.battery.sub}
              </Text>
            </View>
          </View>
          <View
            style={{ height: 10, borderRadius: 5, backgroundColor: theme.colors.line, overflow: 'hidden' }}
          >
            <View
              style={{ width: `${view.battery.percent}%`, height: 10, backgroundColor: theme.chart.chart3 }}
            />
          </View>
        </DashCard>
      ) : null}
      {view.measured.length > 0 ? (
        <DashCard>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 }}>
            <Aic icon={Plug} size={36} off />
            <Text size={16} weight={700}>
              {w.measured}
            </Text>
          </View>
          {view.measured.map((p) => (
            <View
              key={p.device}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 60,
                paddingHorizontal: 16,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Aic icon={Plug} size={34} off />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={600} numberOfLines={1}>
                  {p.name}
                </Text>
                {p.room ? (
                  <Text size={13} color={theme.colors.mut}>
                    {p.room}
                  </Text>
                ) : null}
              </View>
              <Text size={14} weight={600} mono>
                {p.watts}
              </Text>
            </View>
          ))}
        </DashCard>
      ) : null}
    </>
  );
}

function Legend({ color, text }: { color: string; text: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: color }} />
      <Text size={12.5} color={theme.colors.ink2}>
        {text}
      </Text>
    </View>
  );
}

function ChargerSection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const theme = useTheme();
  const w = ctx.w.charger;
  const energy = useHomeEnergy(ctx.api);
  const charger = energy.data?.charger ?? null;
  const device = useHomeDevice(ctx.api, charger?.device ?? null, charger !== null);
  if (!energy.data) return null;
  if (!charger) return <DashQuiet text={w.none} />;
  const c = dashChargerView(charger, device.data?.values ?? [], ctx.o);
  const charging = c.charging;
  return (
    <>
      {title ? <DashLabel>{title}</DashLabel> : null}
      <DashCard style={{ padding: 18, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Plug size={14} color={theme.colors.mut} />
          <Text size={10.5} weight={500} mono uppercase tracking={0.12} color={theme.colors.mut}>
            {c.state}
          </Text>
        </View>
        <Text size={40} weight={600} mono>
          {c.now.figure}
          <Text size={16} mono color={theme.colors.mut}>
            {c.now.unit ?? ''}
          </Text>
        </Text>
        <View style={{ height: 10, borderRadius: 5, backgroundColor: theme.colors.line, overflow: 'hidden' }}>
          <View style={{ width: `${c.bar * 100}%`, height: 10, backgroundColor: theme.chart.chart3 }} />
        </View>
        <View style={{ flexDirection: 'row', gap: 20, marginTop: 4 }}>
          {c.last ? (
            <View>
              <Text size={15} weight={600} mono>
                {c.last.kwh}
              </Text>
              <Text size={12.5} color={theme.colors.mut}>
                {c.last.line}
              </Text>
            </View>
          ) : null}
          {c.current ? (
            <View>
              <Text size={15} weight={600} mono>
                {c.current}
              </Text>
              <Text size={12.5} color={theme.colors.mut}>
                {w.current}
              </Text>
            </View>
          ) : null}
        </View>
      </DashCard>
      {charging ? (
        <>
          <DashLabel>{w.controls}</DashLabel>
          <DashCard>
            <View style={{ flexDirection: 'row', alignItems: 'center', padding: 14, minHeight: 60 }}>
              <Text size={15} weight={600} style={{ flex: 1 }}>
                {w.charging}
              </Text>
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
            </View>
          </DashCard>
        </>
      ) : null}
    </>
  );
}
