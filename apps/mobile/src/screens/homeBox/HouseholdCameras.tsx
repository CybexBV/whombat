/**
 * Cameras on Home on the phone (Home API 2.31, `docs/contracts/home-cameras.md`): each camera's row with what goes on
 * now and its last event, and for a person whose own grant opens it, Snapshot and, from 2.41 on the home network, Live
 * view. The picture shows in the household sheet only once Home's pieces came in order with the size and SHA-256 it
 * named, from memory alone (an inline address the picture view never caches): never saved, shared or copied. It goes
 * when the sheet closes, after two minutes, when the person's access ends, the session changes or another Home box
 * opens. Live view is the Home box's own frames in a sheet of its own (`HouseholdCameraLive.tsx`); a stream's address
 * is never opened. Everything it words and decides comes from `@whombat/client/home-box-app`.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type CameraLiveQuality,
  type CameraSnapshotQuality,
  fillWords,
  type HomeCameraRowView,
  homeAppErrorText,
  homeCameraClearedText,
  homeCameraRowView,
  homeCameraSnapshotRefusalText,
  homeCameraSpoiledText,
  homeCameraStreamNotice,
  homeCamerasWords,
  homeCameraTime,
} from '@whombat/client/home-box-app';
import {
  type HomeCameraSnapshotState,
  useHomeCameraLive,
  useHomeCameraSnapshot,
  useHomeCameras,
} from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import {
  type HomeCamerasPlace,
  homeCameraPictureUri,
  useHomeCamerasPlace,
} from '../../homeBoxApp/camerasHere';
import { HomeAddMediaRow } from '../../homeBoxApp/HomeConnectRows';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BellRing, Camera, Cctv, CircleAlert, RefreshCw, ShieldCheck, Video, WifiOff } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { type HouseholdCameraLiveOpen, HouseholdCameraLiveSheet } from './HouseholdCameraLive';
import {
  HouseholdButton,
  HouseholdCard,
  HouseholdMore,
  HouseholdNoticeView,
  HouseholdRowView,
  HouseholdSheet,
  useShownSheet,
} from './householdParts';
import { PILOT_TARGET } from './roomPilotParts';
import { useHomeScreenInSight } from './useHomeScreenInSight';

type Open = {
  key: string;
  source: string;
  camera: string;
  name: string;
  qualities: readonly CameraSnapshotQuality[];
};

/** Cameras on the open Home box's Home tab, from 2.31. */
export function HouseholdCamerasHere({ o }: { o: HomeViewOptions }) {
  const place = useHomeCamerasPlace(useHomeBoxScope());
  return place ? <HouseholdCameras place={place} o={o} /> : null;
}

export function HouseholdCameras({ place, o }: { place: HomeCamerasPlace; o: HomeViewOptions }) {
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  const cams = useHomeCameras(place.app, {
    version: place.version,
    role: place.role,
    route: place.route,
    connected: place.connected,
  });
  const snap = useHomeCameraSnapshot(place.app, { box: place.box, session: place.session, rows: cams.rows });
  const inSight = useHomeScreenInSight();
  const { access } = cams;
  const live = useHomeCameraLive(place.app, {
    box: place.box,
    session: place.session,
    allowed: access.view === 'shown' && access.live,
    shown: inSight,
    rows: cams.rows,
  });
  const [open, setOpen] = useState<Open | null>(null);
  const [quality, setQuality] = useState<CameraSnapshotQuality>('standard');
  const [liveOpen, setLiveOpen] = useState<HouseholdCameraLiveOpen | null>(null);
  const [liveQuality, setLiveQuality] = useState<CameraLiveQuality>('low');
  const views = useMemo(
    () => (cams.rows ?? []).map((row) => homeCameraRowView(row, access, cams.now, o)),
    [cams.rows, access, cams.now, o],
  );
  // Another Home box: its sheets close with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the box matters here
  useEffect(() => {
    setOpen(null);
    setLiveOpen(null);
  }, [place.box]);
  if (access.view === 'older') return null;
  if (cams.error)
    return (
      <HouseholdCard title={w.title}>
        <View testID="cameras-failed" accessibilityRole="alert">
          <HouseholdNoticeView
            icon={WifiOff}
            text={homeAppErrorText(cams.error, o)}
            tone="warn"
            action={{ label: w.readAgain, icon: RefreshCw, onPress: cams.readAgain }}
          />
        </View>
      </HouseholdCard>
    );
  // Nothing to show until Home lists a camera: no card for a home without any, only the owner's way to add one.
  if (!views.length) return cams.rows && place.connected ? <HomeAddMediaRow what="cameras" /> : null;

  const take = (v: Open, q: CameraSnapshotQuality) => {
    setQuality(q);
    void snap.take(v, q);
  };
  const show = (v: HomeCameraRowView) => {
    const q = v.snapshot.includes('standard') ? 'standard' : (v.snapshot[0] as CameraSnapshotQuality);
    const at: Open = { key: v.key, source: v.source, camera: v.camera, name: v.name, qualities: v.snapshot };
    setOpen(at);
    take(at, q);
  };
  const close = () => {
    snap.close();
    setOpen(null);
  };
  // Live view of one camera at a time, in its own sheet; the lighter quality first.
  const watch = (v: HomeCameraRowView) => {
    close();
    const q: CameraLiveQuality = v.live.includes('low') ? 'low' : (v.live[0] as CameraLiveQuality);
    const at: HouseholdCameraLiveOpen = {
      key: v.key,
      source: v.source,
      camera: v.camera,
      name: v.name,
      qualities: v.live,
    };
    setLiveOpen(at);
    setLiveQuality(q);
    live.watch(at, q);
  };
  const closeLive = () => {
    live.clear();
    setLiveOpen(null);
  };
  const liveRow = liveOpen ? views.find((v) => v.key === liveOpen.key) : undefined;
  const away = access.connected && views.some((v) => v.snapshotAway);
  const stream = homeCameraStreamNotice(views, access, o);
  return (
    <>
      <HouseholdCard title={w.title}>
        <View testID="cameras" style={{ gap: 10 }}>
          {!access.connected ? (
            <HouseholdNoticeView icon={WifiOff} text={w.offline} />
          ) : away ? (
            <HouseholdNoticeView icon={ShieldCheck} text={w.snapshot.route} />
          ) : null}
        </View>
        {views.map((v, i) => (
          <View key={v.key} testID={`camera-${v.key}`}>
            <HouseholdRowView
              row={{
                glyph: 'house',
                tone: v.busy ? 'amber' : null,
                title: v.name,
                detail: v.detail,
                to: null,
              }}
              icon={v.glyph === 'doorbell' ? BellRing : Cctv}
              first={i === 0}
              end={rowEnd(
                v.live.length ? (
                  <HouseholdButton
                    label={w.live.watch}
                    spoken={fillWords(w.live.watchOf, { name: v.name })}
                    icon={Video}
                    onPress={() => watch(v)}
                  />
                ) : null,
                v.snapshot.length ? (
                  <HouseholdButton
                    label={w.snapshot.take}
                    spoken={fillWords(w.snapshot.takeOf, { name: v.name })}
                    icon={Camera}
                    disabled={snap.taking}
                    onPress={() => show(v)}
                  />
                ) : null,
              )}
            />
          </View>
        ))}
        {stream ? (
          <View testID="cameras-stream" style={{ marginTop: 6 }}>
            <HouseholdNoticeView icon={Video} text={stream.text} />
          </View>
        ) : null}
        {cams.hasMore ? <HouseholdMore label={w.more} onPress={cams.more} /> : null}
      </HouseholdCard>
      <SnapshotSheet
        open={open}
        state={snap.state}
        quality={quality}
        onQuality={setQuality}
        onAgain={() => open && take(open, quality)}
        onClose={close}
        canTake={access.view === 'shown' && access.snapshot}
        o={o}
      />
      <HouseholdCameraLiveSheet
        open={liveOpen}
        state={live.state}
        quality={liveQuality}
        onQuality={(q) => {
          setLiveQuality(q);
          if (liveOpen && live.watching) live.watch(liveOpen, q);
        }}
        onWatch={() => liveOpen && live.watch(liveOpen, liveQuality)}
        onStop={live.stop}
        onClose={closeLive}
        canWatch={inSight && !!liveRow?.live.includes(liveQuality)}
        o={o}
      />
    </>
  );
}

/** What ends a camera's row: Live view and Snapshot side by side, wrapping on a narrow phone, or the one there is. */
function rowEnd(watch: ReactNode, snapshot: ReactNode): ReactNode {
  if (!watch) return snapshot ?? undefined;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {watch}
      {snapshot}
    </View>
  );
}

function SnapshotSheet({
  open,
  state,
  quality,
  onQuality,
  onAgain,
  onClose,
  canTake,
  o,
}: {
  open: Open | null;
  state: HomeCameraSnapshotState;
  quality: CameraSnapshotQuality;
  onQuality: (q: CameraSnapshotQuality) => void;
  onAgain: () => void;
  onClose: () => void;
  canTake: boolean;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  // The sheet keeps its title while it slides away; the picture goes at once.
  const shown = useShownSheet(open);
  const mine = open !== null && 'key' in state && state.key === open.key;
  const picture = mine && state.status === 'shown' ? state.picture : null;
  const uri = useMemo(() => (picture ? homeCameraPictureUri(picture.bytes) : null), [picture]);
  const time = picture ? homeCameraTime(picture.taken, o) : null;
  const taking = mine && state.status === 'taking';
  const status = taking
    ? state.count && state.count > 1
      ? fillWords(w.snapshot.piece, { done: String(state.done), count: String(state.count) })
      : w.snapshot.taking
    : time
      ? fillWords(w.snapshot.takenAt, { time })
      : '';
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
  return (
    <HouseholdSheet
      visible={open !== null}
      icon={Camera}
      title={shown ? fillWords(w.snapshot.title, { name: shown.name }) : ''}
      sub={w.snapshot.private}
      close={w.snapshot.close}
      onClose={onClose}
      actions={
        <>
          <HouseholdButton
            label={w.snapshot.again}
            icon={RefreshCw}
            disabled={!canTake || taking}
            grow
            onPress={onAgain}
          />
          <HouseholdButton label={w.snapshot.close} kind="primary" grow onPress={onClose} />
        </>
      }
    >
      <View style={{ gap: 12 }} testID="camera-snapshot">
        <View accessibilityLiveRegion="polite" testID="camera-status">
          {status ? (
            <Text size={14.5} lh={1.45} color={theme.colors.mut}>
              {status}
            </Text>
          ) : null}
        </View>
        {picture && uri ? (
          <View
            testID="camera-picture"
            style={{
              borderRadius: theme.radii.card,
              overflow: 'hidden',
              backgroundColor: theme.colors.sf2,
              borderWidth: 1,
              borderColor: theme.colors.line,
            }}
          >
            <Image
              source={{ uri }}
              cachePolicy="none"
              contentFit="contain"
              accessible
              accessibilityLabel={fillWords(w.snapshot.alt, { name: shown?.name ?? '', time: time ?? '' })}
              style={{ width: '100%', aspectRatio: 4 / 3 }}
            />
          </View>
        ) : null}
        {problem ? (
          <View accessibilityRole="alert" testID={`camera-${state.status}`}>
            <HouseholdNoticeView icon={CircleAlert} text={problem} tone="warn" />
          </View>
        ) : null}
        {shown && shown.qualities.length > 1 ? (
          <View accessibilityRole="radiogroup" accessibilityLabel={w.snapshot.quality} style={{ gap: 6 }}>
            <Text size={13} weight={500} color={theme.colors.ink2}>
              {w.snapshot.quality}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {shown.qualities.map((q) => {
                const chosen = quality === q;
                return (
                  <Touchable
                    key={q}
                    accessibilityRole="radio"
                    accessibilityLabel={w.snapshot[q]}
                    accessibilityState={{ checked: chosen }}
                    feedback="wash"
                    ringRadius={10}
                    onPress={() => onQuality(q)}
                    testID={`camera-quality-${q}`}
                    style={{
                      flexGrow: 1,
                      minHeight: PILOT_TARGET,
                      alignItems: 'center',
                      justifyContent: 'center',
                      paddingHorizontal: 14,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: chosen ? theme.colors.ink : theme.colors.line2,
                      backgroundColor: chosen ? theme.colors.sf2 : theme.colors.sf,
                    }}
                  >
                    <Text size={14} weight={chosen ? 600 : 400}>
                      {w.snapshot[q]}
                    </Text>
                  </Touchable>
                );
              })}
            </View>
          </View>
        ) : null}
      </View>
    </HouseholdSheet>
  );
}
