/**
 * The Media player and Doorbell and camera widgets of a Home dashboard on the phone (Home API 2.38, the mock in
 * docs/design-handoff/home-dashboard-widgets/). Both read what the Home tab's own cards read, as the person viewing:
 *
 * - **Media player**: the page room's player (or the one chosen in the card's menu), with its playback and source as
 *   Home last heard them, and only the controls its `may` offers this person: its remote keys for previous, play or
 *   pause and next, mute, and a volume up to its ceiling. Each press is one action sent once; “Ask me” asks first.
 * - **Doorbell and camera**: a camera's last event and when, and its picture only when the person asks for it with their
 *   own grant: joined and checked by `useHomeCameraSnapshot`, shown from memory alone (`cachePolicy="none"`) and
 *   dropped after two minutes, on Hide, or when the card goes. Live view never opens a stream the app can't show.
 *
 * Every word and decision comes from `@whombat/client/home-box-app` (`dashMediaWidgets.ts`, `media.ts`, `cameras.ts`).
 */
import { homeMediaNames, homeMediaWords } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type DashboardSection,
  dashCameraCardView,
  dashCameraPick,
  dashMediaCardView,
  dashMediaKeyAct,
  dashMediaPick,
  dashMediaVolumeAct,
  dashMediaWords,
  fillWords,
  HOME_CAMERA_PICTURE_SHOW_MS,
  homeAppErrorText,
  homeCameraClearedText,
  homeCameraKey,
  homeCameraSnapshotRefusalText,
  homeCameraSpoiledText,
  homeCamerasWords,
  homeCameraTime,
  homeMediaAskText,
  homeMediaOutcome,
  homeMediaPlayerView,
  type MediaAct,
} from '@whombat/client/home-box-app';
import {
  useHomeCameraSnapshot,
  useHomeCameras,
  useHomeMedia,
  useHomeMediaAct,
} from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import SkipBack from 'lucide-react-native/icons/skip-back';
import SkipForward from 'lucide-react-native/icons/skip-forward';
import VolumeX from 'lucide-react-native/icons/volume-x';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import {
  type HomeCamerasPlace,
  homeCameraPictureUri,
  useHomeCamerasPlace,
} from '../../../homeBoxApp/camerasHere';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import {
  BellRing,
  Camera,
  ChevronDown,
  CircleAlert,
  LockKeyhole,
  type LucideIcon,
  Pause,
  Play,
  Speaker,
  Square,
  Video,
  Volume2,
  WifiOff,
} from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { DashMenu, DashSlider } from './parts';
import type { DashCtx } from './sections';

/** The Media player or Doorbell and camera widget, as its kind says. */
export function MediaWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const place = useHomeCamerasPlace(useHomeBoxScope());
  if (widget.kind === 'camera') return <CameraCard title={widget.title ?? null} ctx={ctx} place={place} />;
  if (widget.kind === 'media') return <PlayerCard title={widget.title ?? null} ctx={ctx} place={place} />;
  return null;
}

/* The card ------------------------------------------------------------------------------------------------------ */

function Card({
  icon: HeadIcon,
  title,
  side,
  testID,
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  side?: ReactNode;
  testID: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.card,
        padding: 16,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 28, marginBottom: 12 }}>
        <HeadIcon size={21} color={theme.colors.brand} strokeWidth={1.75} />
        {typeof title === 'string' ? (
          <Text
            size={18}
            weight={600}
            tracking={-0.025}
            numberOfLines={1}
            accessibilityRole="header"
            style={{ flexShrink: 1 }}
          >
            {title}
          </Text>
        ) : (
          title
        )}
        {side ? (
          <View
            style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 }}
          >
            {side}
          </View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

/** The quiet line of a card with nothing to draw, or a problem. */
function Quiet({
  icon: QuietIcon,
  text,
  alert = false,
  action,
}: {
  icon: LucideIcon;
  text: string;
  alert?: boolean;
  action?: { label: string; onPress: () => void };
}) {
  const theme = useTheme();
  const color = alert ? theme.colors.bad : theme.colors.mut;
  return (
    <View
      accessibilityRole={alert ? 'alert' : undefined}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginTop: 10,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 10,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <QuietIcon size={16} color={color} strokeWidth={1.75} />
      <Text size={13} lh={1.4} color={color} style={{ flex: 1 }}>
        {text}
      </Text>
      {action ? <LinkButton label={action.label} onPress={action.onPress} /> : null}
    </View>
  );
}

function LinkButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      feedback="fade"
      ringRadius={8}
      style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 4 }}
    >
      <Text size={14} weight={600} color={theme.colors.brand} numberOfLines={1}>
        {label}
      </Text>
    </Touchable>
  );
}

/** An outline button, 40 tall with a 44 touch target; `solid` in the primary colour. */
function Button({
  label,
  icon: ButtonIcon,
  solid = false,
  disabled = false,
  accessibilityLabel,
  onPress,
}: {
  label: string;
  icon?: LucideIcon;
  solid?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  const fg = solid ? theme.colors.btnfg : theme.colors.ink;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      feedback="wash"
      ringRadius={10}
      hitSlop={2}
      style={{
        minHeight: 40,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        paddingHorizontal: 13,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: solid ? 'transparent' : theme.colors.line2,
        backgroundColor: solid ? theme.colors.btn : 'transparent',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {ButtonIcon ? <ButtonIcon size={17} color={fg} strokeWidth={1.75} /> : null}
      <Text size={14} weight={600} color={fg} numberOfLines={1}>
        {label}
      </Text>
    </Touchable>
  );
}

/** The in-card choice of player or camera, when Home lists more than one: a menu at the head's end. */
function Choose({
  heading,
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  heading?: string;
  options: readonly { key: string; name: string }[];
  onChange: (key: string) => void;
}) {
  const theme = useTheme();
  const shown = options.find((o) => o.key === value)?.name ?? '';
  return (
    <DashMenu
      label={label}
      title={label}
      items={options.map((o) => ({
        id: o.key,
        title: o.name,
        checked: o.key === value,
        onPick: () => onChange(o.key),
      }))}
      style={{ flexShrink: 1 }}
    >
      <View
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, flexShrink: 1 }}
        testID="dash-choose"
      >
        <Text
          size={heading ? 18 : 12}
          weight={heading ? 600 : 400}
          color={heading ? theme.colors.ink : theme.colors.mut}
          numberOfLines={1}
          style={{ flexShrink: 1 }}
        >
          {heading ?? shown}
        </Text>
        <ChevronDown size={14} color={theme.colors.mut} strokeWidth={1.75} />
      </View>
    </DashMenu>
  );
}

/** The names of the home's rooms: the dashboard's own, then the overview's (which the dashboard reads already). */
function useRoomNames(ctx: DashCtx): (id: string) => string | null {
  const overview = useHomeOverview(ctx.api);
  const floors = overview.data?.floors;
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const f of floors ?? []) for (const r of f.rooms) names.set(r.id, r.name);
    for (const r of ctx.view.rooms) names.set(r.room, r.name);
    return (id: string) => names.get(id) ?? null;
  }, [floors, ctx.view.rooms]);
}

/* Media player -------------------------------------------------------------------------------------------------- */

function PlayerCard({
  title,
  ctx,
  place,
}: {
  title: string | null;
  ctx: DashCtx;
  place: HomeCamerasPlace | null;
}) {
  const theme = useTheme();
  const { o } = ctx;
  const w = useMemo(() => dashMediaWords(o.locale), [o.locale]);
  const mw = useMemo(() => homeMediaWords(o.locale), [o.locale]);
  const media = useHomeMedia(place?.app ?? null, {
    version: place?.version,
    role: place?.role,
    route: place?.route,
    connected: place?.connected ?? false,
  });
  const action = useHomeMediaAct(place?.app ?? null, {
    box: place?.box ?? '',
    session: place?.session ?? null,
  });
  const roomName = useRoomNames(ctx);
  const { access, rows, groups } = media;
  const names = useMemo(() => homeMediaNames(rows ?? [], groups, roomName), [rows, groups, roomName]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [asking, setAsking] = useState<MediaAct | null>(null);
  const [volume, setVolume] = useState<{ key: string; percent: number } | null>(null);
  const pageRoom = ctx.view.dashboard.pages.find((p) => p.key === ctx.view.page)?.room ?? null;
  const key = dashMediaPick(rows ?? [], pageRoom, chosen);
  const row = rows?.find((r) => r.player === key) ?? null;
  const card = useMemo(
    () =>
      row
        ? dashMediaCardView(homeMediaPlayerView(row, { access, groups, names, now: media.now }, o), o)
        : null,
    [row, access, groups, names, media.now, o],
  );
  // A question belongs to the player it was asked about; a volume being set shows until Home says how it is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the player matters here
  useEffect(() => setAsking(null), [key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new reading replaces the volume being set
  useEffect(() => setVolume(null), [row?.volume, key]);

  const head = (side?: ReactNode) => ({
    icon: Speaker,
    title: title ?? w.media.title,
    testID: 'dash-media',
    side,
  });
  if (access.view === 'older')
    return (
      <Card {...head()}>
        <Quiet icon={CircleAlert} text={w.media.older} />
      </Card>
    );
  if (media.error)
    return (
      <Card {...head()}>
        <Quiet
          icon={WifiOff}
          alert
          text={homeAppErrorText(media.error, o)}
          action={{ label: mw.readAgain, onPress: media.readAgain }}
        />
      </Card>
    );
  if (!card || !row)
    return (
      <Card {...head()}>
        <Quiet icon={Speaker} text={rows === null && place?.connected ? w.media.reading : w.media.none} />
      </Card>
    );

  const mine = action.state.status !== 'idle' && action.state.player === card.key;
  const outcome = mine ? homeMediaOutcome(action.state, names, o) : null;
  const off = ctx.still || card.blocked !== null || action.sending || asking !== null;
  const send = (act: MediaAct) => {
    if (off) return;
    if (card.ask) setAsking(act);
    else void action.act(card.key, act, { confirmed: false });
  };
  const sure = () => {
    if (!asking || action.sending) return;
    const act = asking;
    setAsking(null);
    void action.act(card.key, act, { confirmed: true });
  };
  const shownVolume = volume?.key === card.key ? volume.percent : (card.volume?.now ?? 0);
  const choices = (rows ?? []).map((r) => ({
    key: r.player,
    name: (rows?.length ?? 0) > 1 ? `${r.name} · ${names.room(r.room) ?? r.room}` : r.name,
  }));
  const status =
    mine && action.state.status === 'sending'
      ? fillWords(mw.control.sending, { name: card.name })
      : outcome && !outcome.urgent
        ? outcome.text
        : '';
  const ink = theme.colors.ink;
  return (
    <Card
      {...head(
        choices.length > 1 ? (
          <Choose label={w.media.choose} value={card.key} options={choices} onChange={setChosen} />
        ) : (
          <Text size={12} color={theme.colors.mut} numberOfLines={1}>
            {card.roomName}
          </Text>
        ),
      )}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }} testID={`dash-media-${card.key}`}>
        <Image
          source={require('@whombat/brand/assets/home/media-coast.webp')}
          accessible={false}
          style={{ width: 86, height: 86, borderRadius: 12 }}
        />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={13} color={theme.colors.mut}>
            {card.status}
          </Text>
          <Text size={21} weight={600} tracking={-0.03} numberOfLines={1}>
            {card.name}
          </Text>
          <Text size={13} color={theme.colors.mut} numberOfLines={1}>
            {card.sub}
          </Text>
        </View>
      </View>
      {card.previous || card.toggle || card.next ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 22,
            marginVertical: 17,
          }}
        >
          {card.previous ? (
            <Tap label={w.media.previous} off={off} onPress={() => send(dashMediaKeyAct('previous'))}>
              <SkipBack size={20} color={ink} fill={ink} strokeWidth={1.75} />
            </Tap>
          ) : null}
          {card.toggle ? (
            <Tap
              solid
              label={w.media[card.toggle]}
              off={off}
              onPress={() => card.toggle && send(dashMediaKeyAct(card.toggle))}
            >
              {(() => {
                const ToggleIcon = card.toggle === 'pause' ? Pause : card.toggle === 'stop' ? Square : Play;
                return (
                  <ToggleIcon
                    size={22}
                    color={theme.colors.btnfg}
                    fill={theme.colors.btnfg}
                    strokeWidth={1.75}
                  />
                );
              })()}
            </Tap>
          ) : null}
          {card.next ? (
            <Tap label={w.media.next} off={off} onPress={() => send(dashMediaKeyAct('next'))}>
              <SkipForward size={20} color={ink} fill={ink} strokeWidth={1.75} />
            </Tap>
          ) : null}
        </View>
      ) : null}
      {card.volume || card.mute ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            marginTop: card.previous || card.toggle || card.next ? 0 : 17,
          }}
        >
          {card.mute ? (
            <Tap
              label={card.mute.muted ? w.media.unmute : w.media.mute}
              selected={card.mute.muted === true}
              off={off}
              onPress={() => send({ kind: 'set_mute', muted: card.mute?.muted !== true })}
            >
              {card.mute.muted ? (
                <VolumeX size={20} color={ink} strokeWidth={1.75} />
              ) : (
                <Volume2 size={20} color={ink} strokeWidth={1.75} />
              )}
            </Tap>
          ) : (
            <View style={{ width: 44, alignItems: 'center' }}>
              <Volume2 size={20} color={ink} strokeWidth={1.75} />
            </View>
          )}
          {card.volume?.set ? (
            <View style={{ flex: 1 }}>
              <DashSlider
                value={shownVolume}
                max={card.volume.max}
                label={w.media.volume}
                valueText={(v) => fillWords(w.media.percent, { percent: String(v) })}
                lit={false}
                disabled={off}
                onSet={(v) => {
                  const act = dashMediaVolumeAct(v, card.volume?.max ?? 0);
                  if (!act) return;
                  setVolume({ key: card.key, percent: v });
                  send(act);
                }}
              />
            </View>
          ) : card.volume?.step ? (
            <View style={{ flex: 1, flexDirection: 'row', gap: 8 }}>
              <Button
                label={w.media.softer}
                disabled={off}
                onPress={() => send({ kind: 'step_volume', direction: 'down', stepPct: 5 })}
              />
              <Button
                label={w.media.louder}
                disabled={off}
                onPress={() => send({ kind: 'step_volume', direction: 'up', stepPct: 5 })}
              />
            </View>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          {card.volume && card.volume.now !== null ? (
            <Text size={14} mono tracking={-0.045}>
              {fillWords(w.media.percent, { percent: String(shownVolume) })}
            </Text>
          ) : null}
        </View>
      ) : null}
      {card.stale ? (
        <Text size={13} color={theme.colors.mut} style={{ marginTop: 8 }}>
          {card.stale}
        </Text>
      ) : null}
      {card.note ? <Quiet icon={card.blocked === 'look' ? CircleAlert : WifiOff} text={card.note} /> : null}
      {asking ? (
        <View
          testID="dash-media-ask"
          style={{ marginTop: 12, padding: 12, borderRadius: 10, backgroundColor: theme.colors.sf2, gap: 10 }}
        >
          <Text size={14} lh={1.4}>
            {homeMediaAskText(card.key, asking, names, o)}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button solid label={mw.control.askYes} onPress={sure} />
            <Button label={mw.control.askNo} onPress={() => setAsking(null)} />
          </View>
        </View>
      ) : null}
      <View accessibilityLiveRegion="polite">
        {status ? (
          <Text size={13} color={theme.colors.mut} style={{ marginTop: 8 }}>
            {status}
          </Text>
        ) : null}
      </View>
      {outcome?.urgent ? <Quiet icon={CircleAlert} alert text={outcome.text} /> : null}
    </Card>
  );
}

/** A transport button with a 44 target; the middle one round and solid at 48. */
function Tap({
  label,
  onPress,
  off,
  solid = false,
  selected,
  children,
}: {
  label: string;
  onPress: () => void;
  off: boolean;
  solid?: boolean;
  selected?: boolean;
  children: ReactNode;
}) {
  const theme = useTheme();
  const size = solid ? 48 : 44;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, ...(selected !== undefined ? { selected } : {}) }}
      disabled={off}
      onPress={onPress}
      feedback="wash"
      ringRadius={solid ? size / 2 : 11}
      style={{
        width: size,
        height: size,
        borderRadius: solid ? size / 2 : 11,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: solid ? theme.colors.btn : 'transparent',
        opacity: off ? 0.45 : 1,
      }}
    >
      {children}
    </Touchable>
  );
}

/* Doorbell and camera ------------------------------------------------------------------------------------------- */

function CameraCard({
  title,
  ctx,
  place,
}: {
  title: string | null;
  ctx: DashCtx;
  place: HomeCamerasPlace | null;
}) {
  const theme = useTheme();
  const { o } = ctx;
  const w = useMemo(() => dashMediaWords(o.locale), [o.locale]);
  const cw = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  const cams = useHomeCameras(place?.app ?? null, {
    version: place?.version,
    role: place?.role,
    route: place?.route,
    connected: place?.connected ?? false,
  });
  const snap = useHomeCameraSnapshot(place?.app ?? null, {
    box: place?.box ?? '',
    session: place?.session ?? null,
    rows: cams.rows,
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const key = dashCameraPick(cams.rows ?? [], chosen);
  const row = cams.rows?.find((r) => homeCameraKey(r) === key) ?? null;
  const card = useMemo(
    () => (row ? dashCameraCardView(row, cams.access, cams.now, o) : null),
    [row, cams.access, cams.now, o],
  );
  const state = snap.state;
  const mine = card !== null && 'key' in state && state.key === card.key;
  const picture = mine && state.status === 'shown' ? state.picture : null;
  const uri = useMemo(() => (picture ? homeCameraPictureUri(picture.bytes) : null), [picture]);
  const { close } = snap;
  // Another camera: the picture and the live note of the one before go.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the camera matters here
  useEffect(() => {
    close();
    setLive(false);
  }, [key]);

  const head = (side?: ReactNode) => ({
    icon: Video,
    title: title ?? w.camera.title,
    testID: 'dash-camera',
    side,
  });
  if (cams.access.view === 'older')
    return (
      <Card {...head()}>
        <Quiet icon={CircleAlert} text={w.camera.older} />
      </Card>
    );
  if (cams.error)
    return (
      <Card {...head()}>
        <Quiet
          icon={WifiOff}
          alert
          text={homeAppErrorText(cams.error, o)}
          action={{ label: cw.readAgain, onPress: cams.readAgain }}
        />
      </Card>
    );
  if (!card)
    return (
      <Card {...head()}>
        <Quiet
          icon={Video}
          text={cams.rows === null && place?.connected ? w.camera.reading : w.camera.none}
        />
      </Card>
    );

  const off = ctx.still;
  const taking = mine && state.status === 'taking';
  const time = picture ? homeCameraTime(picture.taken, o) : null;
  const problem = !mine
    ? null
    : state.status === 'refused'
      ? homeCameraSnapshotRefusalText(state.why, o)
      : state.status === 'spoiled'
        ? homeCameraSpoiledText(state.why, o)
        : state.status === 'cleared'
          ? homeCameraClearedText(state.why, o)
          : state.status === 'failed'
            ? homeAppErrorText(state.error, o)
            : null;
  const progress = taking
    ? state.count && state.count > 1
      ? fillWords(cw.snapshot.piece, { done: String(state.done), count: String(state.count) })
      : cw.snapshot.taking
    : '';
  const take = () => {
    if (!card.snapshot || off || snap.taking) return;
    setLive(false);
    void snap.take(card, card.snapshot);
  };
  const choices = (cams.rows ?? []).map((r) => ({ key: homeCameraKey(r), name: r.name }));
  const dot =
    card.status === 'live'
      ? theme.colors.ok
      : card.status === 'disconnected'
        ? theme.colors.bad
        : theme.colors.warn;
  const liveButton = card.live ? <Button label={w.camera.live} onPress={() => setLive((v) => !v)} /> : null;
  const EventIcon = card.event?.doorbell ? BellRing : Video;
  return (
    <Card
      {...head(
        <>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dot }} />
          <Text size={12} color={theme.colors.mut} numberOfLines={1}>
            {card.statusText}
          </Text>
        </>,
      )}
      title={
        choices.length > 1 ? (
          <Choose
            heading={title ?? card.name}
            label={w.camera.choose}
            value={card.key}
            options={choices}
            onChange={setChosen}
          />
        ) : (
          (title ?? card.name)
        )
      }
    >
      {picture && uri ? (
        <View
          testID="dash-camera-picture"
          style={{ borderRadius: 12, overflow: 'hidden', backgroundColor: theme.colors.sf2 }}
        >
          <Image
            source={{ uri }}
            cachePolicy="none"
            contentFit="cover"
            accessible
            accessibilityLabel={fillWords(cw.snapshot.alt, { name: card.name, time: time ?? '' })}
            style={{ width: '100%', aspectRatio: 480 / 196 }}
          />
          <Text
            size={12}
            mono
            uppercase
            color="white"
            style={{ position: 'absolute', top: 14, left: 16 }}
            accessible={false}
          >
            {`${card.name} · ${time ?? ''}`}
          </Text>
        </View>
      ) : (
        <View
          testID="dash-camera-hidden"
          style={{
            alignItems: 'center',
            gap: 12,
            padding: 17,
            borderRadius: 12,
            backgroundColor: theme.colors.sf2,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <LockKeyhole size={16} color={theme.colors.mut} strokeWidth={1.75} />
            <Text size={13} color={theme.colors.mut}>
              {w.camera.hidden}
            </Text>
          </View>
          {card.snapshot ? (
            <Button
              icon={Camera}
              label={w.camera.view}
              accessibilityLabel={fillWords(w.camera.viewOf, { name: card.name })}
              disabled={off || snap.taking}
              onPress={take}
            />
          ) : card.whyText ? (
            <Text size={13} lh={1.38} color={theme.colors.mut} style={{ textAlign: 'center' }}>
              {card.whyText}
            </Text>
          ) : null}
        </View>
      )}
      <View accessibilityLiveRegion="polite">
        {progress ? (
          <Text size={13} color={theme.colors.mut} style={{ marginTop: 8 }}>
            {progress}
          </Text>
        ) : null}
      </View>
      {problem ? <Quiet icon={CircleAlert} alert text={problem} /> : null}
      {picture ? (
        <Text size={13} color={theme.colors.mut} style={{ marginTop: 8 }}>
          {fillWords(w.camera.private, { minutes: String(Math.round(HOME_CAMERA_PICTURE_SHOW_MS / 60_000)) })}
        </Text>
      ) : null}
      <View style={{ paddingTop: 14, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 62 }}>
        <EventIcon
          size={21}
          color={row?.active.length ? theme.chart.chart2 : theme.colors.brand}
          strokeWidth={1.75}
        />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={15} weight={600} numberOfLines={1}>
            {card.event?.title ?? w.camera.noEvents}
          </Text>
          <Text size={13} color={theme.colors.mut} numberOfLines={2}>
            {card.event?.sub ?? w.camera.quiet}
          </Text>
        </View>
        {picture ? (
          <>
            <LinkButton label={w.camera.hide} onPress={snap.close} />
            {liveButton}
          </>
        ) : !card.snapshot ? (
          liveButton
        ) : null}
      </View>
      <View accessibilityLiveRegion="polite">
        {live && card.liveText ? <Quiet icon={Video} text={card.liveText} /> : null}
      </View>
    </Card>
  );
}
