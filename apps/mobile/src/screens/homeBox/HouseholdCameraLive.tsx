/**
 * Live view of a camera on the phone (Home API 2.41, `docs/contracts/home-cameras.md`): the Home box's own JPEG frames
 * in the household sheet, one camera at a time, from `useHomeCameraLive` (`@whombat/client/home-box-app`). Each checked
 * frame shows from memory alone, as an inline address the picture view never caches, and goes the moment the view
 * stops. The view stops when the person stops it or closes the sheet, the app leaves the front or another screen
 * covers this one (`useHomeCameraInSight`), the session changes, their access ends, or its time is up; it never opens again by itself.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type CameraLiveQuality,
  fillWords,
  homeAppErrorText,
  homeCameraLiveStopText,
  homeCameraLiveTime,
  homeCameraLiveUntil,
  homeCamerasWords,
} from '@whombat/client/home-box-app';
import type { HomeCameraLiveState } from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { AppState, View } from 'react-native';
import { homeCameraPictureUri } from '../../homeBoxApp/camerasHere';
import { type AppNavigation, useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { CircleAlert, Square, Video } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HouseholdButton, HouseholdNoticeView, HouseholdSheet, useShownSheet } from './householdParts';
import { PILOT_TARGET } from './roomPilotParts';

/** The camera a live sheet is open for, and the live-view qualities its row lists. */
export interface HouseholdCameraLiveOpen {
  key: string;
  source: string;
  camera: string;
  name: string;
  qualities: readonly CameraLiveQuality[];
}

/**
 * Whether the cameras card is in sight: the app in front and its screen the one shown. The app switcher, the lock
 * screen and another screen on top all count as out of sight, so live view stops before the system takes its own
 * picture of the app. A navigator that tells no focus (a test's stand-in) counts as shown.
 */
export function useHomeCameraInSight(): boolean {
  const navigation: Partial<Pick<AppNavigation, 'isFocused' | 'addListener'>> = useAppNavigation();
  const [front, setFront] = useState(() => AppState.currentState === 'active');
  const [focused, setFocused] = useState(() => navigation.isFocused?.() ?? true);
  useEffect(() => {
    setFront(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', (now) => setFront(now === 'active'));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!navigation.addListener) return;
    setFocused(navigation.isFocused?.() ?? true);
    const shown = navigation.addListener('focus', () => setFocused(true));
    const left = navigation.addListener('blur', () => setFocused(false));
    return () => {
      shown();
      left();
    };
  }, [navigation]);
  return front && focused;
}

export function HouseholdCameraLiveSheet({
  open,
  state,
  quality,
  onQuality,
  onWatch,
  onStop,
  onClose,
  canWatch,
  o,
}: {
  open: HouseholdCameraLiveOpen | null;
  state: HomeCameraLiveState;
  quality: CameraLiveQuality;
  /** The person chose a quality: while watching, the view opens again in it. */
  onQuality: (q: CameraLiveQuality) => void;
  onWatch: () => void;
  onStop: () => void;
  onClose: () => void;
  /** Live view may open now for this camera in `quality`. */
  canWatch: boolean;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  // The sheet keeps its title while it slides away; the frame goes at once.
  const shown = useShownSheet(open);
  const mine = open !== null && state.status !== 'idle' && state.key === open.key;
  const watching = mine && (state.status === 'opening' || state.status === 'live');
  const live = mine && state.status === 'live' ? state : null;
  const frame = live?.frame ?? null;
  const uri = useMemo(() => (frame ? homeCameraPictureUri(frame.bytes) : null), [frame]);
  // Said politely when it changes: never each frame, which comes several times a second.
  const status = !mine
    ? ''
    : state.status === 'opening'
      ? w.live.opening
      : live
        ? frame
          ? fillWords(w.live.on, { time: homeCameraLiveUntil(live.until, o) })
          : w.live.waiting
        : '';
  const closed = mine && state.status === 'stopped' && state.why === 'closed';
  const problem =
    mine && state.status === 'stopped'
      ? state.why === 'lost' && state.error !== undefined
        ? `${homeCameraLiveStopText('lost', o)} ${homeAppErrorText(state.error, o)}`
        : homeCameraLiveStopText(state.why, o)
      : null;
  return (
    <HouseholdSheet
      visible={open !== null}
      icon={Video}
      title={shown ? fillWords(w.live.title, { name: shown.name }) : ''}
      sub={w.live.private}
      close={w.live.close}
      onClose={onClose}
      actions={
        <>
          {watching ? (
            <HouseholdButton label={w.live.stop} icon={Square} grow onPress={onStop} />
          ) : (
            <HouseholdButton label={w.live.again} icon={Video} disabled={!canWatch} grow onPress={onWatch} />
          )}
          <HouseholdButton label={w.live.close} kind="primary" grow onPress={onClose} />
        </>
      }
    >
      <View style={{ gap: 12 }} testID="camera-live">
        <View accessibilityLiveRegion="polite" testID="camera-live-status">
          {status ? (
            <Text size={14.5} lh={1.45} color={theme.colors.mut}>
              {status}
            </Text>
          ) : null}
        </View>
        {watching ? (
          <View style={{ gap: 6 }}>
            <View
              testID="camera-live-picture"
              style={{
                width: '100%',
                aspectRatio: 4 / 3,
                borderRadius: theme.radii.card,
                overflow: 'hidden',
                backgroundColor: theme.colors.sf2,
                borderWidth: 1,
                borderColor: theme.colors.line,
              }}
            >
              {frame && uri ? (
                <Image
                  testID="camera-live-frame"
                  source={{ uri }}
                  cachePolicy="none"
                  contentFit="contain"
                  transition={0}
                  accessible
                  accessibilityLabel={fillWords(w.live.alt, { name: shown?.name ?? '' })}
                  style={{ width: '100%', height: '100%' }}
                />
              ) : null}
            </View>
            {frame ? (
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {fillWords(w.live.frameAt, { time: homeCameraLiveTime(frame.taken, o) })}
              </Text>
            ) : null}
          </View>
        ) : null}
        {problem ? (
          <View
            {...(closed
              ? { accessibilityLiveRegion: 'polite' as const }
              : { accessibilityRole: 'alert' as const })}
            testID="camera-live-stopped"
          >
            <HouseholdNoticeView
              icon={closed ? Square : CircleAlert}
              text={problem}
              tone={closed ? 'plain' : 'warn'}
            />
          </View>
        ) : null}
        {shown && shown.qualities.length > 1 ? (
          <View accessibilityRole="radiogroup" accessibilityLabel={w.live.quality} style={{ gap: 6 }}>
            <Text size={13} weight={500} color={theme.colors.ink2}>
              {w.live.quality}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {shown.qualities.map((q) => {
                const chosen = quality === q;
                return (
                  <Touchable
                    key={q}
                    accessibilityRole="radio"
                    accessibilityLabel={w.live[q]}
                    accessibilityState={{ checked: chosen }}
                    feedback="wash"
                    ringRadius={10}
                    onPress={() => onQuality(q)}
                    testID={`camera-live-quality-${q}`}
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
                      {w.live[q]}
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
