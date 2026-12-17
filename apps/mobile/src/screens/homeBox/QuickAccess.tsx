/**
 * Quick everyday access on the phone, for a Home box at Home API 2.8 (docs/decisions/home.md): the person's favourites
 * at the top of Rooms, two across, each acting in one tap and showing what the device reports; Edit to move, remove
 * and add them (from a sheet with the scenes and devices); and “All lights off” for the home (asked once first), a
 * floor or a room, with the line that says how it went. Nothing shows below 2.8. From 2.39 a scene's tile with player
 * steps says so to screen readers, asks first when steps ask the person, and says which steps didn't go until the next
 * tap (`HomeSceneMedia.tsx`).
 */

import { useQuery } from '@tanstack/react-query';
import type { DeviceRow, HomeTarget, HomeViewOptions } from '@whombat/client/home-box';
import {
  everydayReach,
  everydayStamp,
  type FavouriteChoice,
  type FavouriteIcon,
  type FavouriteTileView,
  favouriteChoices,
  favouriteRefsOf,
  favouriteTile,
  fillQuick,
  type HomeAppApi,
  homeQuickAccessSpoken,
  homeQuickWords,
  type LightsWhere,
  lightsOffErrorText,
  lightsOffText,
  movedFavourite,
  withFavourite,
  withoutFavourite,
} from '@whombat/client/home-box-app';
import {
  type HomeFavouritePress,
  lightsWhereKey,
  useHomeFavouriteAct,
  useHomeFavourites,
  useHomeFavouritesSave,
  useHomeLightsOff,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import {
  ArrowDown,
  ArrowUp,
  Blinds,
  Check,
  Gauge,
  Lightbulb,
  LightbulbOff,
  type LucideIcon,
  Plug,
  Plus,
  Search,
  Sparkles,
  Star,
  Thermometer,
  TriangleAlert,
  X,
} from '../../ui/icons';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import {
  HomeSceneAskSheet,
  HomeScenePressNote,
  homeFavouriteSceneNote,
  homeSceneButtonLabel,
  useHomeSceneMediaNames,
  useHomeScenePlace,
  useHomeSceneRowsById,
} from './HomeSceneMedia';
import { HomeCard, HomeCardHead, HomeIconTile, HomeSmallButton } from './parts';

const ICONS: Record<FavouriteIcon, LucideIcon> = {
  light: Lightbulb,
  blind: Blinds,
  climate: Thermometer,
  power: Plug,
  scene: Sparkles,
  sensor: Gauge,
};

/** The Home box's calls when it speaks 2.8 (remembered while the session is away), else null. */
export function useHomeQuickHere(): HomeAppApi | null {
  const scope = useHomeBoxScope();
  const last = useRef<{ major: number; minor: number } | null>(null);
  if (scope?.state.phase === 'open') last.current = scope.state.api;
  if (!scope || !homeQuickAccessSpoken(last.current)) return null;
  return scope.app;
}

/* Favourites ----------------------------------------------------------------------------------------------------- */

export function HomeFavourites({
  open,
  paused,
  roomNames,
  o,
}: {
  open: (to: HomeTarget) => void;
  /** Control is paused or the Home box is away: taps that set something wait. */
  paused: boolean;
  roomNames: ReadonlyMap<string, string>;
  o: HomeViewOptions;
}) {
  const app = useHomeQuickHere();
  const phase = useHomeBoxScope()?.state.phase ?? 'closed';
  const w = homeQuickWords(o.locale).favourites;
  const theme = useTheme();
  const favourites = useHomeFavourites(app, app !== null);
  const save = useHomeFavouritesSave(app);
  const place = useHomeScenePlace();
  const { press, act, ask, answer } = useHomeFavouriteAct(app, place.options);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const rows = favourites.data?.items;
  const tiles = useMemo(() => (rows ?? []).map((r) => favouriteTile(r, o.locale)), [rows, o.locale]);
  // From 2.39 the scenes' rows say which tiles also use players and screens, and hold what a press asks about.
  const sceneTiles = place.spoken && tiles.some((t) => t.action.kind === 'scene');
  const scenes = useHomeScenes(app, undefined, app !== null && sceneTiles);
  const sceneRows = useHomeSceneRowsById(scenes.data);
  const mediaNames = useHomeSceneMediaNames(press?.state === 'partly');
  const pressedTile = press ? tiles.find((t) => t.key === press.key) : undefined;
  const note = pressedTile ? homeFavouriteSceneNote(press, pressedTile.title, mediaNames, o) : null;
  if (!app) return null;
  const refs = favouriteRefsOf(rows ?? []);
  const empty = rows !== undefined && rows.length === 0;
  const full = refs.length >= 24;
  // A copy from before the app lost the home: how old it is, and that it isn't live.
  const stamp = everydayStamp(
    everydayReach(phase, rows !== undefined),
    favourites.dataUpdatedAt > 1 ? favourites.dataUpdatedAt : null,
    o,
  );

  return (
    <HomeCard>
      <HomeCardHead
        icon={Star}
        title={w.title}
        sub={stamp?.text}
        right={
          rows && rows.length > 0 ? (
            <HomeSmallButton label={editing ? w.done : w.edit} ghost onPress={() => setEditing((e) => !e)} />
          ) : null
        }
      />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
        {favourites.isError ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text size={14} color={theme.colors.ink2} style={{ flex: 1 }} accessibilityRole="alert">
              {w.loadError}
            </Text>
            <HomeSmallButton label={w.retry} onPress={() => void favourites.refetch()} />
          </View>
        ) : empty ? (
          <View style={{ gap: 6, alignItems: 'flex-start' }}>
            <Text size={15} weight={700}>
              {w.emptyTitle}
            </Text>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {w.emptyLine}
            </Text>
            <View style={{ marginTop: 6 }}>
              <HomeSmallButton label={w.addFirst} onPress={() => setAdding(true)} />
            </View>
          </View>
        ) : rows ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {tiles.map((tile, i) => (
              <FavouriteTile
                key={tile.key}
                tile={tile}
                press={press}
                paused={paused}
                w={w}
                spoken={
                  tile.action.kind === 'scene'
                    ? homeSceneButtonLabel(tile.label, sceneRows.get(tile.action.scene), o, place.spoken)
                    : tile.label
                }
                partly={note && press?.key === tile.key ? note.short : null}
                onAct={(t) =>
                  t.action.kind === 'open'
                    ? open({ kind: 'device', device: t.action.device })
                    : void act({ ...t, name: t.title })
                }
                edit={
                  editing
                    ? {
                        earlier: i > 0 ? () => save.mutate(movedFavourite(refs, tile.key, -1)) : null,
                        later:
                          i < tiles.length - 1 ? () => save.mutate(movedFavourite(refs, tile.key, 1)) : null,
                        remove: () => save.mutate(withoutFavourite(refs, tile.key)),
                      }
                    : null
                }
              />
            ))}
            {editing && !full ? (
              <Touchable
                accessibilityRole="button"
                accessibilityLabel={w.addFirst}
                feedback="wash"
                onPress={() => setAdding(true)}
                style={{
                  flexBasis: '48%',
                  flexGrow: 1,
                  minHeight: 104,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderStyle: 'dashed',
                  borderColor: theme.colors.line2,
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                <Plus size={20} color={theme.colors.brand} strokeWidth={2} />
                <Text size={14} weight={600} color={theme.colors.brand}>
                  {w.add}
                </Text>
              </Touchable>
            ) : null}
          </View>
        ) : null}
        {note && !editing ? (
          <HomeScenePressNote line={note.line} outcomes={note.outcomes} testID="home-favourite-scene-note" />
        ) : null}
        {save.isError ? (
          <Text size={13} color={theme.colors.warnText}>
            {w.saveError}
          </Text>
        ) : null}
        {editing && full ? (
          <Text size={13} color={theme.colors.mut}>
            {w.full}
          </Text>
        ) : null}
        <HomeLightsOff where={{ home: true }} ask o={o} />
      </View>
      <AddFavouriteSheet
        visible={adding}
        onClose={() => setAdding(false)}
        app={app}
        roomNames={roomNames}
        chosen={refs}
        onAdd={(choice) => save.mutate(withFavourite(refs, choice.ref))}
        o={o}
      />
      <HomeSceneAskSheet ask={ask} answer={answer} o={o} />
    </HomeCard>
  );
}

function FavouriteTile({
  tile,
  press,
  paused,
  w,
  spoken,
  partly = null,
  onAct,
  edit,
}: {
  tile: FavouriteTileView;
  press: HomeFavouritePress | null;
  paused: boolean;
  w: ReturnType<typeof homeQuickWords>['favourites'];
  /** What a screen reader hears before the state: its label, and from 2.39 a scene's player steps' words. */
  spoken?: string;
  /** From 2.39: which of the scene's players didn't go, until the next tap. */
  partly?: string | null;
  onAct: (tile: FavouriteTileView) => void;
  edit: { earlier: (() => void) | null; later: (() => void) | null; remove: () => void } | null;
}) {
  const theme = useTheme();
  const mine = press?.key === tile.key ? press : null;
  const state =
    mine?.state === 'sending'
      ? w.sending
      : mine?.state === 'applied'
        ? w.applied
        : mine?.state === 'partly' && partly
          ? partly
          : mine?.state === 'paused'
            ? w.paused
            : mine?.state === 'failed'
              ? w.failed
              : tile.state;
  const warn = mine?.state === 'paused' || mine?.state === 'failed' || mine?.state === 'partly';
  const disabled = !edit && tile.action.kind !== 'open' && paused;
  const body = (
    <>
      <HomeIconTile icon={ICONS[tile.icon]} lit={tile.on} />
      <View style={{ minWidth: 0 }}>
        <Text size={14.5} weight={600} numberOfLines={1}>
          {tile.title}
        </Text>
        <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
          {tile.place}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 'auto' }}>
        {mine?.state === 'applied' ? <Check size={14} color={theme.colors.ok} strokeWidth={2} /> : null}
        {warn ? <TriangleAlert size={14} color={theme.colors.warnText} strokeWidth={2} /> : null}
        <Text
          size={13.5}
          weight={500}
          numberOfLines={mine?.state === 'partly' ? 2 : undefined}
          color={warn ? theme.colors.warnText : tile.on ? theme.colors.ink : theme.colors.ink2}
          style={{ flexShrink: 1 }}
        >
          {state}
        </Text>
      </View>
    </>
  );
  const frame = {
    flexBasis: '48%' as const,
    flexGrow: 1,
    minHeight: 104,
    padding: 12,
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: tile.on ? theme.chart.chart2 : theme.colors.line,
    backgroundColor: theme.colors.sf,
    opacity: disabled ? 0.5 : 1,
  };
  if (edit)
    return (
      <View style={frame}>
        {body}
        <View style={{ flexDirection: 'row', gap: 4, marginTop: 4 }}>
          <EditButton
            icon={ArrowUp}
            label={fillQuick(w.earlier, { name: tile.title })}
            onPress={edit.earlier}
          />
          <EditButton
            icon={ArrowDown}
            label={fillQuick(w.later, { name: tile.title })}
            onPress={edit.later}
          />
          <EditButton icon={X} label={fillQuick(w.remove, { name: tile.title })} onPress={edit.remove} bad />
        </View>
      </View>
    );
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={`${spoken ?? tile.label}, ${mine?.state === 'partly' && partly ? partly : tile.state}`}
      accessibilityState={{ disabled, busy: mine?.state === 'sending' }}
      disabled={disabled}
      feedback="wash"
      onPress={() => {
        if (mine?.state !== 'sending') onAct(tile);
      }}
      style={frame}
    >
      {body}
    </Touchable>
  );
}

function EditButton({
  icon: Icon,
  label,
  onPress,
  bad = false,
}: {
  icon: LucideIcon;
  label: string;
  onPress: (() => void) | null;
  bad?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !onPress }}
      disabled={!onPress}
      feedback="wash"
      ringRadius={10}
      onPress={onPress ?? undefined}
      style={{
        width: 44,
        height: 44,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: onPress ? 1 : 0.35,
      }}
    >
      <Icon size={17} color={bad ? theme.colors.bad : theme.colors.ink2} strokeWidth={1.9} />
    </Touchable>
  );
}

/** Adding a favourite: the scenes, then the devices, found by name or room. */
function AddFavouriteSheet({
  visible,
  onClose,
  app,
  roomNames,
  chosen,
  onAdd,
  o,
}: {
  visible: boolean;
  onClose: () => void;
  app: HomeAppApi;
  roomNames: ReadonlyMap<string, string>;
  chosen: ReturnType<typeof favouriteRefsOf>;
  onAdd: (choice: FavouriteChoice) => void;
  o: HomeViewOptions;
}) {
  const w = homeQuickWords(o.locale).favourites;
  const theme = useTheme();
  const scope = useHomeBoxScope();
  const [find, setFind] = useState('');
  const devices = useQuery({
    queryKey: ['homeQuick', 'devices', scope?.box ?? ''],
    queryFn: async () => {
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < 8; page++) {
        const out = await (scope as NonNullable<typeof scope>).api.call('devices', {
          limit: 200,
          ...(after ? { after } : {}),
        });
        rows.push(...out.rows);
        if (!out.next) break;
        after = out.next;
      }
      return rows;
    },
    enabled: visible && scope !== null,
  });
  const scenes = useHomeScenes(app, undefined, visible);
  const choices = useMemo(
    () => favouriteChoices(devices.data ?? [], scenes.data ?? [], roomNames, chosen, find, o.locale),
    [devices.data, scenes.data, roomNames, chosen, find, o.locale],
  );
  const full = chosen.length >= 24;
  const group = (title: string, list: readonly FavouriteChoice[]) =>
    list.length ? (
      <View style={{ gap: 2 }}>
        <Text size={12.5} weight={600} color={theme.colors.mut} style={{ marginTop: 12, marginBottom: 4 }}>
          {title}
        </Text>
        {list.map((choice) => (
          <View
            key={choice.key}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 56,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <HomeIconTile icon={ICONS[choice.icon]} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={14.5} weight={600} numberOfLines={1}>
                {choice.title}
              </Text>
              <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
                {choice.sub}
              </Text>
            </View>
            {choice.added ? (
              <Text size={13} color={theme.colors.mut}>
                {w.pick.added}
              </Text>
            ) : (
              <HomeSmallButton
                label={w.add}
                accessibilityLabel={`${w.add}: ${choice.title}, ${choice.sub}`}
                disabled={full}
                onPress={() => onAdd(choice)}
              />
            )}
          </View>
        ))}
      </View>
    ) : null;
  return (
    <Sheet visible={visible} onClose={onClose} label={w.pick.title} title={w.pick.title} maxHeight="90%">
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
          placeholder={w.pick.find}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={w.pick.find}
          autoCapitalize="none"
          autoCorrect={false}
          cursorColor={theme.colors.ink}
          selectionColor={theme.colors.brand}
          style={{ flex: 1, minHeight: 44, color: theme.colors.ink, ...textMetrics({ size: 15 }) }}
        />
      </View>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}>
        {!devices.data ? (
          <Text size={14} color={theme.colors.mut} style={{ marginTop: 12 }}>
            {w.pick.loading}
          </Text>
        ) : choices.scenes.length === 0 && choices.devices.length === 0 ? (
          <Text size={14} color={theme.colors.mut} style={{ marginTop: 12 }}>
            {fillQuick(w.pick.none, { find })}
          </Text>
        ) : null}
        {group(w.pick.scenes, choices.scenes)}
        {group(w.pick.devices, choices.devices)}
      </SheetScrollView>
    </Sheet>
  );
}

/* All lights off ------------------------------------------------------------------------------------------------- */

const DONE_MS = 6000;

/**
 * “All lights off” for the home (asked once first), a floor or a room, with the line after it. Nothing below 2.8.
 */
export function HomeLightsOff({
  where,
  ask = false,
  name,
  o,
}: {
  where: LightsWhere;
  ask?: boolean;
  /** The floor's or room's name, for a screen reader. */
  name?: string;
  o: HomeViewOptions;
}) {
  const app = useHomeQuickHere();
  const theme = useTheme();
  const words = homeQuickWords(o.locale).lightsOff;
  const { last, run, clear } = useHomeLightsOff(app);
  const clearRef = useRef(clear);
  clearRef.current = clear;
  const key = lightsWhereKey(where);
  const mine = last?.key === key ? last : null;
  const fine = mine?.state === 'done' && mine.output.failed.length === 0;
  useEffect(() => {
    if (!fine) return;
    const timer = setTimeout(() => clearRef.current(), DONE_MS);
    return () => clearTimeout(timer);
  }, [fine]);
  if (!app) return null;
  const busy = mine?.state === 'sending';
  const line =
    mine?.state === 'sending'
      ? words.sending
      : mine?.state === 'done'
        ? lightsOffText(mine.output, o.locale)
        : mine?.state === 'failed'
          ? lightsOffErrorText(mine.error, o.locale)
          : null;
  const warn = mine?.state === 'failed' || (mine?.state === 'done' && mine.output.failed.length > 0);
  const label =
    'home' in where
      ? words.home
      : 'floor' in where
        ? fillQuick(words.floor, { floor: name ?? '' })
        : fillQuick(words.room, { room: name ?? '' });
  const go = () => {
    if (!busy) void run(where);
  };
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ busy }}
        feedback="wash"
        ringRadius={10}
        onPress={() =>
          ask
            ? Alert.alert(words.askTitle, words.askLine, [
                { text: words.cancel, style: 'cancel' },
                { text: words.askYes, onPress: go },
              ])
            : go()
        }
        style={{
          minHeight: 44,
          paddingHorizontal: 14,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <LightbulbOff size={16} color={theme.colors.ink2} strokeWidth={1.9} />
        <Text size={13.5} weight={600}>
          {'home' in where ? words.home : words.short}
        </Text>
      </Touchable>
      {line ? (
        <Text
          size={13}
          color={warn ? theme.colors.warnText : theme.colors.ink2}
          accessibilityLiveRegion="polite"
          style={{ flexShrink: 1 }}
        >
          {line}
        </Text>
      ) : null}
    </View>
  );
}
