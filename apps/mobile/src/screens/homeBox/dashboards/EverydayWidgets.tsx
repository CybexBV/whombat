/**
 * The everyday dashboard widgets on the phone (Home API 2.38; whombat-home docs/design/dashboard-widgets.md and its
 * mockups): My favourites, Open now and Device health, each a whole card with its own head.
 *
 * - My favourites reads the viewer's own list (`favourites`): each person sees theirs on a shared dashboard, and
 *   Manage changes that person's list, which every dashboard with the widget shows.
 * - Open now is read only. A contact without a current open or closed reading is Unknown, never closed.
 * - Device health lists devices that stopped responding, then low batteries, each opening its device.
 *
 * Taps that set something stay greyed while control is paused or the Home box can't be reached (`ctx.still`). From Home
 * API 2.40 a scene's tile with player steps says so to screen readers, asks first when steps ask the person, and says
 * which steps didn't go until the next tap (`HomeSceneMedia.tsx`).
 */

import { useQuery } from '@tanstack/react-query';
import type { DeviceRow } from '@whombat/client/home-box';
import { useHomeDevice } from '@whombat/client/home-box/react';
import {
  DASH_HEALTH_CARD_ROWS,
  type DashboardSection,
  type DashContactRow,
  type DashEverydayWidget,
  type DashFavouriteTile,
  type DashHealthRow,
  dashEverydayTitle,
  dashEverydayWords,
  dashFavouriteTiles,
  dashHealth,
  dashOpenNow,
  type FavouriteChoice,
  type FavouriteIcon,
  favouriteChoices,
  favouriteRefsOf,
  fillQuick,
  homeQuickWords,
  movedFavourite,
  withFavourite,
  withoutFavourite,
} from '@whombat/client/home-box-app';
import {
  type HomeFavouritePress,
  useHomeFavouriteAct,
  useHomeFavourites,
  useHomeFavouritesSave,
  useHomeHealth,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import type { NativeTheme } from '@whombat/tokens';
import HeartPulse from 'lucide-react-native/icons/heart-pulse';
import { type ReactNode, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { useAppNavigation } from '../../../navigation/appNavigation';
import { Text } from '../../../theme/Text';
import { TextInput } from '../../../theme/TextInput';
import { useTheme } from '../../../theme/theme';
import { textMetrics } from '../../../theme/type';
import {
  ArrowDown,
  ArrowUp,
  BatteryLow,
  Blinds,
  Check,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  DoorClosed,
  DoorOpen,
  Gauge,
  Lightbulb,
  type LucideIcon,
  Play,
  Plug,
  Search,
  Sparkles,
  Star,
  Thermometer,
  TriangleAlert,
  WifiOff,
  X,
} from '../../../ui/icons';
import { Sheet, SheetScrollView, useAfterSheet } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import {
  HomeSceneAskSheet,
  HomeScenePressNote,
  homeFavouriteSceneNote,
  homeSceneButtonLabel,
  useHomeSceneMediaNames,
  useHomeScenePlace,
  useHomeSceneRowsById,
} from '../HomeSceneMedia';
import { HomeSmallButton } from '../parts';
import type { DashCtx } from './sections';

/** My favourites, Open now or Device health, by the widget's kind; nothing for another kind. */
export function EverydayWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  // Read by shape: the widget's kinds are the dashboard's own from Home API 2.38.
  const saved = widget as unknown as DashEverydayWidget;
  const title = dashEverydayTitle(saved, ctx.o);
  switch (saved.kind) {
    case 'favourites':
      return <Favourites title={title} ctx={ctx} />;
    case 'open_now':
      return <OpenNow title={title} contacts={saved.contacts ?? []} ctx={ctx} />;
    case 'health':
      return <Health title={title} ctx={ctx} />;
    default:
      return null;
  }
}

/* Colours -------------------------------------------------------------------------------------------------------- */

/** `a` with `share` of `b` mixed in, for two hex colours; `a` as it is otherwise. */
function mix(a: string, b: string, share: number): string {
  const hex = /^#([0-9a-f]{6})$/i;
  const x = hex.exec(a)?.[1];
  const y = hex.exec(b)?.[1];
  if (!x || !y) return a;
  const part = (s: string, i: number) => Number.parseInt(s.slice(i, i + 2), 16);
  const out = [0, 2, 4].map((i) =>
    Math.round(part(x, i) * (1 - share) + part(y, i) * share)
      .toString(16)
      .padStart(2, '0'),
  );
  return `#${out.join('')}`;
}

/** The widgets' tones: lit in the chart orange (darkened toward ink for text), problems in `bad`. */
function tones(theme: NativeTheme) {
  const orange = theme.chart.chart2;
  return {
    orange,
    lit: mix(orange, theme.colors.ink, 0.24),
    warm: mix(theme.colors.sf, orange, 0.12),
    warmLine: mix(theme.colors.line2, orange, 0.4),
    bad: theme.colors.bad,
    ok: theme.colors.ok,
  };
}

/* The card ------------------------------------------------------------------------------------------------------ */

function Card({
  icon: Icon,
  title,
  side,
  children,
}: {
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityLabel={title}
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: 18,
        padding: 16,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 28, marginBottom: 15 }}>
        <Icon size={21} color={theme.colors.brand} strokeWidth={1.75} />
        <Text
          size={18}
          weight={700}
          tracking={-0.025}
          numberOfLines={1}
          accessibilityRole="header"
          style={{ flex: 1, minWidth: 0 }}
        >
          {title}
        </Text>
        {side ?? null}
      </View>
      {children}
    </View>
  );
}

function HeadLink({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={10}
      feedback="fade"
      style={{ paddingVertical: 6, opacity: disabled ? 0.45 : 1 }}
    >
      <Text size={14} weight={600} color={theme.colors.brand}>
        {label}
      </Text>
    </Touchable>
  );
}

function Foot({ icon: Icon = CircleCheck, text }: { icon?: LucideIcon; text: string }) {
  const theme = useTheme();
  return (
    <View style={{ marginTop: 'auto', paddingTop: 14 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 7,
          paddingTop: 12,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
        }}
      >
        <Icon size={16} color={theme.colors.ok} strokeWidth={1.75} />
        <Text size={13} color={theme.colors.mut} style={{ flex: 1 }}>
          {text}
        </Text>
      </View>
    </View>
  );
}

/** A row: its icon, the name over a small line, what stands at its right, and a chevron when it opens something. */
function Item({
  icon: Icon,
  iconColor,
  name,
  line,
  tail,
  tailColor,
  tailMono = false,
  first,
  label,
  onPress,
}: {
  icon: LucideIcon;
  iconColor?: string;
  name: string;
  line?: string | null;
  tail?: string | null;
  tailColor?: string;
  tailMono?: boolean;
  first: boolean;
  label?: string;
  onPress?: () => void;
}) {
  const theme = useTheme();
  const inner = (
    <>
      <Icon size={21} color={iconColor ?? theme.colors.brand} strokeWidth={1.75} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={15} weight={600} numberOfLines={1}>
          {name}
        </Text>
        {line ? (
          <Text size={13} lh={1.38} color={theme.colors.mut} numberOfLines={2}>
            {line}
          </Text>
        ) : null}
      </View>
      {tail ? (
        <Text size={14} weight={tailMono ? 400 : 600} mono={tailMono} color={tailColor ?? theme.colors.ink}>
          {tail}
        </Text>
      ) : null}
      {onPress ? <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.75} /> : null}
    </>
  );
  const style = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 12,
    minHeight: 60,
    paddingVertical: 12,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: theme.colors.line,
  };
  if (!onPress)
    return (
      <View style={style} accessible accessibilityLabel={label}>
        {inner}
      </View>
    );
  return (
    <Touchable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={style}>
      {inner}
    </Touchable>
  );
}

function Quiet({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ paddingVertical: 12 }}>
      {text}
    </Text>
  );
}

function Problem({ text, retry, ctx }: { text: string; retry: () => void; ctx: DashCtx }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 }}>
      <Text size={14} color={theme.colors.ink2} style={{ flex: 1 }} accessibilityRole="alert">
        {text}
      </Text>
      <HomeSmallButton label={dashEverydayWords(ctx.o.locale).common.retry} onPress={retry} />
    </View>
  );
}

/** Opens a device's own screen, back to this dashboard. */
function useOpenDevice(ctx: DashCtx) {
  const navigation = useAppNavigation();
  const scope = useHomeBoxScope();
  return (device: string) =>
    navigation.navigate('HomeDevice', {
      device,
      back: ctx.view.dashboard.name,
      ...(scope ? { homeBox: scope.box } : {}),
    });
}

/* My favourites -------------------------------------------------------------------------------------------------- */

const FAVOURITE_ICONS: Record<FavouriteIcon, LucideIcon> = {
  light: Lightbulb,
  blind: Blinds,
  climate: Thermometer,
  power: Plug,
  scene: Sparkles,
  sensor: Gauge,
};

function Favourites({ title, ctx }: { title: string; ctx: DashCtx }) {
  const theme = useTheme();
  const words = dashEverydayWords(ctx.o.locale);
  const w = words.favourites;
  const favourites = useHomeFavourites(ctx.app);
  const place = useHomeScenePlace();
  const { press, act, ask, answer } = useHomeFavouriteAct(ctx.app, place.options);
  const [managing, setManaging] = useState(false);
  const rows = favourites.data?.items;
  const tiles = useMemo(() => dashFavouriteTiles(rows ?? [], ctx.o), [rows, ctx.o]);
  const openDevice = useOpenDevice(ctx);
  // From 2.40 the scenes' rows say which tiles also use players and screens, and hold what a press asks about.
  const scenes = useHomeScenes(ctx.app, undefined, place.spoken && tiles.some((t) => t.scene));
  const sceneRows = useHomeSceneRowsById(scenes.data);
  const mediaNames = useHomeSceneMediaNames(press?.state === 'partly');
  const pressedTile = press ? tiles.find((t) => t.key === press.key) : undefined;
  const note = pressedTile ? homeFavouriteSceneNote(press, pressedTile.title, mediaNames, ctx.o) : null;
  return (
    <Card
      icon={Star}
      title={title}
      side={
        rows ? <HeadLink label={w.manage} disabled={ctx.still} onPress={() => setManaging(true)} /> : null
      }
    >
      {favourites.isError ? (
        <Problem
          text={homeQuickWords(ctx.o.locale).favourites.loadError}
          retry={() => void favourites.refetch()}
          ctx={ctx}
        />
      ) : !rows ? (
        <Quiet text={words.common.loading} />
      ) : rows.length === 0 ? (
        <View style={{ gap: 6, paddingVertical: 8, alignItems: 'flex-start' }}>
          <Text size={15} weight={600}>
            {w.emptyTitle}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {w.emptyLine}
          </Text>
          <HomeSmallButton label={w.add} disabled={ctx.still} onPress={() => setManaging(true)} />
        </View>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 9 }}>
          {tiles.map((t) => (
            <FavouriteTile
              key={t.key}
              tile={t}
              press={press}
              still={ctx.still}
              ctx={ctx}
              spoken={
                t.action.kind === 'scene'
                  ? homeSceneButtonLabel(t.label, sceneRows.get(t.action.scene), ctx.o, place.spoken)
                  : t.label
              }
              partly={note && press?.key === t.key ? note.short : null}
              onPress={() =>
                t.action.kind === 'open' ? openDevice(t.action.device) : void act({ ...t, name: t.title })
              }
            />
          ))}
        </View>
      )}
      {note && rows?.length ? (
        <View style={{ marginTop: 12 }}>
          <HomeScenePressNote line={note.line} outcomes={note.outcomes} testID="dash-favourite-scene-note" />
        </View>
      ) : null}
      <ManageFavourites visible={managing} ctx={ctx} close={() => setManaging(false)} />
      <HomeSceneAskSheet ask={ask} answer={answer} o={ctx.o} />
    </Card>
  );
}

function FavouriteTile({
  tile,
  press,
  still,
  ctx,
  spoken,
  partly = null,
  onPress,
}: {
  tile: DashFavouriteTile;
  press: HomeFavouritePress | null;
  still: boolean;
  ctx: DashCtx;
  /** What a screen reader hears: its label, and from 2.40 a scene's player steps' words. */
  spoken?: string;
  /** From 2.40: which of the scene's players didn't go, until the next tap. */
  partly?: string | null;
  onPress: () => void;
}) {
  const theme = useTheme();
  const t = tones(theme);
  const q = homeQuickWords(ctx.o.locale).favourites;
  const mine = press?.key === tile.key ? press : null;
  const busy = mine?.state === 'sending';
  const half = mine?.state === 'partly' && partly ? partly : null;
  const warn = mine?.state === 'paused' || mine?.state === 'failed' || half !== null;
  const sub =
    mine?.state === 'sending'
      ? q.sending
      : mine?.state === 'applied'
        ? q.applied
        : half
          ? half
          : mine?.state === 'paused'
            ? q.paused
            : mine?.state === 'failed'
              ? q.failed
              : tile.sub;
  const Glyph = FAVOURITE_ICONS[tile.icon];
  const quiet = tile.on ? t.lit : theme.colors.mut;
  // Opening a device stays possible while control waits; only what sets something does.
  const disabled = still && tile.action.kind !== 'open';
  return (
    <Touchable
      onPress={() => {
        if (!busy) onPress();
      }}
      disabled={disabled}
      accessibilityRole={tile.switch ? 'switch' : 'button'}
      accessibilityLabel={half ? `${spoken ?? tile.label}, ${half}` : (spoken ?? tile.label)}
      accessibilityState={{ disabled, busy, ...(tile.switch ? { checked: tile.on } : {}) }}
      style={{
        flexBasis: '47%',
        flexGrow: 1,
        minHeight: 95,
        justifyContent: 'space-between',
        gap: 8,
        paddingVertical: 13,
        paddingHorizontal: 14,
        borderRadius: 13,
        borderWidth: 1,
        borderColor: tile.on ? t.warmLine : theme.colors.line,
        backgroundColor: tile.on ? t.warm : theme.colors.sf,
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Glyph size={24} color={quiet} strokeWidth={1.75} />
        {tile.switch ? (
          <View
            style={{
              width: 34,
              height: 21,
              borderRadius: 99,
              padding: 3,
              alignItems: tile.on ? 'flex-end' : 'flex-start',
              backgroundColor: tile.on ? t.orange : theme.colors.line2,
            }}
          >
            <View style={{ width: 15, height: 15, borderRadius: 8, backgroundColor: theme.colors.knob }} />
          </View>
        ) : tile.scene ? (
          mine?.state === 'applied' ? (
            <Check size={15} color={quiet} strokeWidth={1.75} />
          ) : (
            <Play size={15} color={quiet} strokeWidth={1.75} />
          )
        ) : tile.action.kind === 'open' ? (
          <ChevronRight size={16} color={quiet} strokeWidth={1.75} />
        ) : null}
      </View>
      <View style={{ gap: 1 }}>
        <Text size={15} weight={600} tracking={-0.01} numberOfLines={1}>
          {tile.title}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {warn ? <TriangleAlert size={13} color={theme.colors.warnText} strokeWidth={1.75} /> : null}
          <Text size={13} lh={1.38} color={warn ? theme.colors.warnText : quiet} numberOfLines={2}>
            {sub}
          </Text>
        </View>
      </View>
    </Touchable>
  );
}

/** Manage: the viewer's own list, moved and removed in place, and the picker to add to it. */
function ManageFavourites({ visible, ctx, close }: { visible: boolean; ctx: DashCtx; close: () => void }) {
  const theme = useTheme();
  const words = dashEverydayWords(ctx.o.locale);
  const w = words.favourites;
  const q = homeQuickWords(ctx.o.locale).favourites;
  const scope = useHomeBoxScope();
  const favourites = useHomeFavourites(ctx.app, visible);
  const save = useHomeFavouritesSave(ctx.app);
  const [adding, setAdding] = useState(false);
  const [find, setFind] = useState('');
  const rows = favourites.data?.items ?? [];
  const tiles = useMemo(() => dashFavouriteTiles(rows, ctx.o), [rows, ctx.o]);
  const refs = favouriteRefsOf(rows);
  const full = refs.length >= 24;
  const busy = save.isPending;
  // The same read as Home's own favourites picker, so it is shared.
  const devices = useQuery({
    queryKey: ['homeQuick', 'devices', scope?.box ?? ''],
    queryFn: async () => {
      const out: DeviceRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < 8; page++) {
        const read = await ctx.api.call('devices', { limit: 200, ...(after ? { after } : {}) });
        out.push(...read.rows);
        if (!read.next) break;
        after = read.next;
      }
      return out;
    },
    enabled: visible && adding,
  });
  const scenes = useHomeScenes(ctx.app, undefined, visible && adding);
  const roomNames = useMemo(() => {
    const names = new Map<string, string>(ctx.view.rooms.map((r) => [r.room, r.name]));
    for (const d of devices.data ?? []) if (d.room && d.roomName) names.set(d.room, d.roomName);
    return names;
  }, [ctx.view.rooms, devices.data]);
  const choices = useMemo(
    () => favouriteChoices(devices.data ?? [], scenes.data ?? [], roomNames, refs, find, ctx.o.locale),
    [devices.data, scenes.data, roomNames, refs, find, ctx.o.locale],
  );
  const done = () => {
    setAdding(false);
    setFind('');
    close();
  };
  const group = (heading: string, list: readonly FavouriteChoice[]) =>
    list.length ? (
      <View>
        <Text size={12.5} weight={600} color={theme.colors.mut} style={{ marginTop: 12, marginBottom: 4 }}>
          {heading}
        </Text>
        {list.map((choice, i) => (
          <View
            key={choice.key}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 56,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            {(() => {
              const Glyph = FAVOURITE_ICONS[choice.icon];
              return <Glyph size={21} color={theme.colors.brand} strokeWidth={1.75} />;
            })()}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={15} weight={600} numberOfLines={1}>
                {choice.title}
              </Text>
              <Text size={13} color={theme.colors.mut} numberOfLines={1}>
                {choice.sub}
              </Text>
            </View>
            {choice.added ? (
              <Text size={13} color={theme.colors.mut}>
                {q.pick.added}
              </Text>
            ) : (
              <HomeSmallButton
                label={q.add}
                accessibilityLabel={`${q.add}: ${choice.title}, ${choice.sub}`}
                disabled={full || busy}
                onPress={() => save.mutate(withFavourite(refs, choice.ref))}
              />
            )}
          </View>
        ))}
      </View>
    ) : null;
  const iconButton = (
    Glyph: LucideIcon,
    label: string,
    disabled: boolean,
    onPress: () => void,
    bad = false,
  ) => (
    <Touchable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        width: 44,
        height: 44,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Glyph size={18} color={bad ? theme.colors.bad : theme.colors.ink} strokeWidth={1.75} />
    </Touchable>
  );
  return (
    <Sheet
      visible={visible}
      onClose={done}
      label={adding ? q.pick.title : w.manageTitle}
      title={adding ? q.pick.title : w.manageTitle}
      maxHeight="90%"
    >
      {adding ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            marginHorizontal: 20,
            paddingLeft: 12,
            minHeight: 44,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Search size={16} color={theme.colors.mut} strokeWidth={1.75} />
          <TextInput
            value={find}
            onChangeText={setFind}
            placeholder={q.pick.find}
            placeholderTextColor={theme.colors.mut}
            accessibilityLabel={q.pick.find}
            autoCapitalize="none"
            autoCorrect={false}
            cursorColor={theme.colors.ink}
            selectionColor={theme.colors.brand}
            style={{ flex: 1, minHeight: 44, color: theme.colors.ink, ...textMetrics({ size: 15 }) }}
          />
        </View>
      ) : null}
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24, gap: 12 }}>
        {adding ? (
          <>
            {!devices.data ? <Quiet text={q.pick.loading} /> : null}
            {devices.data && choices.scenes.length === 0 && choices.devices.length === 0 ? (
              <Quiet text={fillQuick(q.pick.none, { find })} />
            ) : null}
            {full ? <Quiet text={q.full} /> : null}
            {group(q.pick.scenes, choices.scenes)}
            {group(q.pick.devices, choices.devices)}
            <HomeSmallButton label={w.done} onPress={() => setAdding(false)} />
          </>
        ) : (
          <>
            <Text size={14} lh={1.55} color={theme.colors.mut}>
              {w.manageLine}
            </Text>
            <View>
              {tiles.map((tile, i) => {
                const Glyph = FAVOURITE_ICONS[tile.icon];
                return (
                  <View
                    key={tile.key}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 8,
                      minHeight: 56,
                      borderTopWidth: i === 0 ? 0 : 1,
                      borderTopColor: theme.colors.line,
                    }}
                  >
                    <Glyph size={21} color={theme.colors.brand} strokeWidth={1.75} />
                    <View style={{ flex: 1, minWidth: 0, marginLeft: 4 }}>
                      <Text size={15} weight={600} numberOfLines={1}>
                        {tile.title}
                      </Text>
                      <Text size={13} color={theme.colors.mut} numberOfLines={1}>
                        {tile.sub}
                      </Text>
                    </View>
                    {iconButton(ArrowUp, fillQuick(q.earlier, { name: tile.title }), busy || i === 0, () =>
                      save.mutate(movedFavourite(refs, tile.key, -1)),
                    )}
                    {iconButton(
                      ArrowDown,
                      fillQuick(q.later, { name: tile.title }),
                      busy || i === tiles.length - 1,
                      () => save.mutate(movedFavourite(refs, tile.key, 1)),
                    )}
                    {iconButton(
                      X,
                      fillQuick(q.remove, { name: tile.title }),
                      busy,
                      () => save.mutate(withoutFavourite(refs, tile.key)),
                      true,
                    )}
                  </View>
                );
              })}
            </View>
            {full ? <Quiet text={q.full} /> : null}
            <View
              style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10 }}
            >
              <HomeSmallButton label={w.add} disabled={full} onPress={() => setAdding(true)} />
              <HomeSmallButton label={w.done} onPress={done} />
            </View>
          </>
        )}
        {save.isError ? (
          <Text size={13} color={theme.colors.warnText} accessibilityLiveRegion="polite">
            {q.saveError}
          </Text>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}

/* Open now ------------------------------------------------------------------------------------------------------- */

function contactIcon(row: DashContactRow): LucideIcon {
  if (row.state === 'open') return DoorOpen;
  if (row.state === 'closed') return DoorClosed;
  return CircleHelp;
}

function contactColor(row: DashContactRow, theme: NativeTheme): string {
  const t = tones(theme);
  return row.state === 'open' ? t.lit : row.state === 'unknown' ? t.bad : t.ok;
}

function ContactItem({ row, first, onPress }: { row: DashContactRow; first: boolean; onPress: () => void }) {
  const theme = useTheme();
  const color = contactColor(row, theme);
  return (
    <Item
      icon={contactIcon(row)}
      iconColor={color}
      name={row.name}
      line={row.line}
      tail={row.stateText}
      tailColor={row.state === 'closed' ? theme.colors.ink : color}
      first={first}
      label={row.spoken}
      onPress={onPress}
    />
  );
}

function OpenNow({ title, contacts, ctx }: { title: string; contacts: readonly string[]; ctx: DashCtx }) {
  const theme = useTheme();
  const w = dashEverydayWords(ctx.o.locale);
  const view = useMemo(
    () => dashOpenNow(contacts, { ...ctx.view, rooms: ctx.widgetRooms ?? ctx.view.rooms }, ctx.o),
    [contacts, ctx.view, ctx.widgetRooms, ctx.o],
  );
  const [sheet, setSheet] = useState<{ all: boolean; key: string | null } | null>(null);
  const chosen = sheet?.key ? (view.all.find((r) => r.key === sheet.key) ?? null) : null;
  const openDevice = useOpenDevice(ctx);
  const after = useAfterSheet();
  return (
    <Card
      icon={DoorOpen}
      title={title}
      side={<HeadLink label={w.common.viewAll} onPress={() => setSheet({ all: true, key: null })} />}
    >
      <View>
        {view.attention.map((r, i) => (
          <ContactItem
            key={r.key}
            row={r}
            first={i === 0}
            onPress={() => setSheet({ all: false, key: r.key })}
          />
        ))}
        {view.allClosed ? (
          <Item
            icon={CircleCheck}
            iconColor={theme.colors.ok}
            name={view.allClosed.title}
            line={view.allClosed.line}
            first
          />
        ) : null}
      </View>
      <Foot icon={Check} text={view.foot} />
      <Sheet
        visible={sheet !== null}
        onClose={() => setSheet(null)}
        onDismissed={after.onDismissed}
        label={chosen ? chosen.name : w.openNow.allTitle}
        title={chosen ? chosen.name : w.openNow.allTitle}
      >
        <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24, gap: 12 }}>
          {chosen ? (
            <ContactDetail
              row={chosen}
              ctx={ctx}
              open={(device) => {
                setSheet(null);
                after.later(() => openDevice(device));
              }}
              back={sheet?.all ? () => setSheet({ all: true, key: null }) : undefined}
            />
          ) : (
            <View>
              {view.all.map((r, i) => (
                <ContactItem
                  key={r.key}
                  row={r}
                  first={i === 0}
                  onPress={() => setSheet({ all: true, key: r.key })}
                />
              ))}
            </View>
          )}
        </SheetScrollView>
      </Sheet>
    </Card>
  );
}

function ContactDetail({
  row,
  ctx,
  open,
  back,
}: {
  row: DashContactRow;
  ctx: DashCtx;
  open: (device: string) => void;
  back?: (() => void) | undefined;
}) {
  const theme = useTheme();
  const w = dashEverydayWords(ctx.o.locale);
  const page = useHomeDevice(ctx.api, row.device);
  const battery = page.data?.health?.battery;
  const facts = [
    row.room ?? (row.device ? w.common.notInRoom : null),
    battery != null ? fillQuick(w.openNow.battery, { percent: `${Math.round(battery)} %` }) : null,
  ].filter(Boolean);
  const color = contactColor(row, theme);
  const Glyph = contactIcon(row);
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <Glyph size={21} color={color} strokeWidth={1.75} />
        <Text size={15} weight={600} color={color}>
          {row.stateText}
        </Text>
        {row.line ? (
          <Text size={13} color={theme.colors.mut}>
            {row.line}
          </Text>
        ) : null}
      </View>
      {row.explain ? (
        <Text size={14} lh={1.55} color={theme.colors.mut}>
          {row.explain}
        </Text>
      ) : null}
      {facts.length ? (
        <Text size={14} lh={1.55} color={theme.colors.mut}>
          {facts.join(' · ')}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {back ? <HomeSmallButton label={w.common.back} onPress={back} /> : null}
        {row.device ? (
          <HomeSmallButton
            label={w.common.openDevice}
            onPress={() => {
              if (row.device) open(row.device);
            }}
          />
        ) : null}
      </View>
    </View>
  );
}

/* Device health -------------------------------------------------------------------------------------------------- */

function HealthItem({ row, first, onPress }: { row: DashHealthRow; first: boolean; onPress: () => void }) {
  const theme = useTheme();
  const t = tones(theme);
  const offline = row.state === 'not_responding';
  return (
    <Item
      icon={offline ? WifiOff : BatteryLow}
      iconColor={offline ? t.bad : t.lit}
      name={row.name}
      line={row.line}
      tail={row.tail}
      tailColor={t.lit}
      tailMono
      first={first}
      label={row.spoken}
      onPress={onPress}
    />
  );
}

function Health({ title, ctx }: { title: string; ctx: DashCtx }) {
  const theme = useTheme();
  const t = tones(theme);
  const words = dashEverydayWords(ctx.o.locale);
  const w = words.health;
  const health = useHomeHealth(ctx.app);
  const openDevice = useOpenDevice(ctx);
  const after = useAfterSheet();
  const [all, setAll] = useState(false);
  const [room, setRoom] = useState<string | null>(null);
  const list = health.list;
  const view = useMemo(() => (list ? dashHealth(list, null, ctx.o) : null), [list, ctx.o]);
  const filtered = useMemo(() => (list ? dashHealth(list, room, ctx.o) : null), [list, room, ctx.o]);
  const more = view
    ? view.rows.length > DASH_HEALTH_CARD_ROWS || view.rooms.length > 1 || !!health.more
    : false;
  const figure = (label: string, n: number, color: string, divided: boolean) => (
    <View
      accessible
      accessibilityLabel={`${label}: ${n}`}
      style={{
        flex: 1,
        ...(divided ? { paddingLeft: 18, borderLeftWidth: 1, borderLeftColor: theme.colors.line } : {}),
      }}
    >
      <Text size={11} lh={1.45} mono tracking={0.065} color={theme.colors.mut}>
        {label.toLocaleUpperCase()}
      </Text>
      <Text size={29} weight={600} lh={1.24} tracking={-0.055} color={n > 0 ? color : theme.colors.ink}>
        {String(n)}
      </Text>
    </View>
  );
  const open = (device: string) => {
    if (!all) return openDevice(device);
    setAll(false);
    after.later(() => openDevice(device));
  };
  return (
    <Card
      icon={HeartPulse}
      title={title}
      side={more ? <HeadLink label={words.common.viewAll} onPress={() => setAll(true)} /> : null}
    >
      {health.isError && !view ? (
        <Problem text={w.loadError} retry={health.refetch} ctx={ctx} />
      ) : !view ? (
        <Quiet text={words.common.loading} />
      ) : (
        <>
          <View style={{ flexDirection: 'row', gap: 16, paddingTop: 3, paddingBottom: 13 }}>
            {figure(w.offline, view.offline, t.bad, false)}
            {figure(w.lowBattery, view.lowBattery, t.lit, true)}
          </View>
          <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
            {view.rows.slice(0, DASH_HEALTH_CARD_ROWS).map((r, i) => (
              <HealthItem key={r.device} row={r} first={i === 0} onPress={() => open(r.device)} />
            ))}
            {view.clear ? <Item icon={CircleCheck} iconColor={t.ok} name={view.clear} first /> : null}
          </View>
          <Foot text={view.foot} />
        </>
      )}
      <Sheet
        visible={all && !!filtered}
        onClose={() => setAll(false)}
        onDismissed={after.onDismissed}
        label={title}
        title={title}
      >
        <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24, gap: 12 }}>
          {filtered && (filtered.rooms.length > 1 || room) ? (
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={w.room}
              style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
            >
              {[{ room: null as string | null, name: w.allRooms }, ...filtered.rooms].map((r) => {
                const on = r.room === room;
                return (
                  <Touchable
                    key={r.room ?? ''}
                    onPress={() => setRoom(r.room)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    style={{
                      minHeight: 44,
                      justifyContent: 'center',
                      paddingHorizontal: 13,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: on ? theme.colors.ink : theme.colors.line2,
                      backgroundColor: on ? theme.colors.sf2 : 'transparent',
                    }}
                  >
                    <Text size={14} weight={on ? 600 : 400}>
                      {r.name}
                    </Text>
                  </Touchable>
                );
              })}
            </View>
          ) : null}
          <View>
            {filtered?.rows.map((r, i) => (
              <HealthItem key={r.device} row={r} first={i === 0} onPress={() => open(r.device)} />
            ))}
            {filtered?.clear ? <Quiet text={filtered.clear} /> : null}
          </View>
          {health.more ? (
            <HomeSmallButton label={w.more} disabled={health.loadingMore} onPress={health.more} />
          ) : null}
        </SheetScrollView>
      </Sheet>
    </Card>
  );
}
