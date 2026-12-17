/**
 * A scene's player and screen steps wherever the phone presses a scene (Home API 2.40, `docs/contracts/home-media.md`
 * “Media in scenes”): a room's scenes, a dashboard's, and the favourites in Rooms and on a dashboard. Here are the
 * question a press asks first when steps ask the person, how each step of a press went, the words a scene's button adds
 * for screen readers, and which Home box, person, role and route a question belongs to. The words and checks are
 * `@whombat/client/home-box`'s, shared with the web; the press itself is the shared hooks'.
 *
 * - The question is a real modal sheet. A screen reader starts on Cancel, Back and a tap beside it cancel, and the
 *   steps that ask are marked in words as well as with their mark. Only Yes sends the yes, for that press only.
 * - When the steps changed while the question was open, Yes shows them again with the changed line instead of saying
 *   yes to steps the person never saw.
 * - Another Home box, person, role or route, or a closed session, drops the question and its yes.
 * - The phone's home-screen widget never asks and never says yes: it presses as an older app does.
 */
import {
  type HomeMediaNames,
  type HomeSceneMediaOutcomeView,
  type HomeSceneRow,
  type HomeViewOptions,
  homeMediaNames,
  homeMediaScenesSpoken,
  homeMediaSceneWords,
  homeSceneAskView,
  homeSceneLine,
  homeSceneMediaBadge,
  homeSceneMediaMissed,
  homeSceneMediaOutcomes,
  homeSceneMediaPlayersText,
  NO_MEDIA_NAMES,
} from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { fillWords, type HomeRole } from '@whombat/client/home-box-app';
import {
  type HomeFavouritePress,
  type HomeSceneAnswer,
  type HomeSceneAsk,
  type HomeScenePressOptions,
  useHomeMedia,
} from '@whombat/client/home-box-app/react';
import { homeDusk as DUSK } from '@whombat/tokens';
import { type RefObject, useEffect, useMemo, useRef } from 'react';
import { AccessibilityInfo, findNodeHandle, Platform, View } from 'react-native';
import { useHomeCamerasPlace } from '../../homeBoxApp/camerasHere';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Check, CircleHelp, type LucideIcon, Speaker, TriangleAlert } from '../../ui/icons';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { WaitMark, warnWash } from './controls';
import { useShownSheet } from './householdParts';
import { PILOT_TARGET } from './roomPilotParts';

/** How long the sheet takes to slide in before a screen reader's focus can land on Cancel. */
const FOCUS_AFTER_MS = 350;

/* Where a press belongs ------------------------------------------------------------------------------------------ */

/**
 * The options every scene press on the phone passes to the shared hooks: the minor agreed with the open Home box (or
 * the last known while it reconnects), the box, and who is in which session (person, role, route). A change of any of
 * them drops an open question. `spoken`: the Home box keeps player steps in scenes (2.40).
 */
export function useHomeScenePlace(): {
  options: HomeScenePressOptions;
  spoken: boolean;
  role: HomeRole | null;
} {
  const place = useHomeCamerasPlace(useHomeBoxScope());
  const version = place?.version ?? null;
  const minor = version && version.major === 2 ? version.minor : null;
  const box = place?.box ?? null;
  const session = place?.session ?? null;
  const options = useMemo(() => ({ minor, box, session }), [minor, box, session]);
  return { options, spoken: homeMediaScenesSpoken(minor), role: place?.role ?? null };
}

/**
 * The players', groups' and rooms' names for a question or a press's steps, read only while one is shown (from the
 * cache when a page read them already). Until they are read a step says its player's key.
 */
export function useHomeSceneMediaNames(enabled: boolean): HomeMediaNames {
  const scope = useHomeBoxScope();
  const place = useHomeCamerasPlace(scope);
  const minor = place?.version?.major === 2 ? place.version.minor : null;
  const on = enabled && homeMediaScenesSpoken(minor);
  const media = useHomeMedia(place?.app ?? null, {
    version: place?.version ?? null,
    role: place?.role ?? null,
    route: place?.route ?? null,
    connected: place?.connected ?? false,
    enabled: on,
  });
  const overview = useHomeOverview(scope?.api ?? null, on);
  const floors = overview.data?.floors;
  return useMemo(() => {
    if (!media.rows && !floors) return NO_MEDIA_NAMES;
    const rooms = new Map((floors ?? []).flatMap((f) => f.rooms).map((r) => [r.id, r.name] as const));
    return homeMediaNames(media.rows ?? [], media.groups, (id) => rooms.get(id) ?? null);
  }, [media.rows, media.groups, floors]);
}

/** The rows of the scenes a page shows, by id, for their buttons' words and their presses' questions. */
export function useHomeSceneRowsById(
  rows: readonly HomeSceneRow[] | null | undefined,
): ReadonlyMap<string, HomeSceneRow> {
  return useMemo(() => new Map((rows ?? []).map((r) => [r.scene, r] as const)), [rows]);
}

/**
 * What a scene's button says to a screen reader: its name, then that it also uses players and screens, asks first or
 * waits for approval. Below 2.40 (or without player steps) only its name.
 */
export function homeSceneButtonLabel(
  name: string,
  row: Pick<HomeSceneRow, 'media'> | null | undefined,
  o: HomeViewOptions,
  spoken: boolean,
): string {
  const badge = spoken ? homeSceneMediaBadge(row, o) : null;
  return badge?.label ? `${name}, ${badge.label}` : name;
}

/** Whether a scene's button draws the players' mark: it has player steps the person can know of (2.40). */
export function homeSceneHasMedia(
  row: Pick<HomeSceneRow, 'media'> | null | undefined,
  spoken: boolean,
): boolean {
  return spoken && !!row?.media;
}

/** The small speaker on a scene's button with player steps. Decorative: the button's words say it. */
export function SceneMediaMark({ color, size = 14 }: { color: string; size?: number }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Speaker size={size} color={color} strokeWidth={1.75} />
    </View>
  );
}

/* The question --------------------------------------------------------------------------------------------------- */

/**
 * A screen reader starts the question on Cancel, and again when the steps were shown again after they changed. Nothing
 * moves without a screen reader.
 */
function useFocusOnOpen(ref: RefObject<View | null>, at: string | null) {
  useEffect(() => {
    if (at === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      if (!on || !alive) return;
      timer = setTimeout(() => {
        const node = findNodeHandle(ref.current);
        if (node) AccessibilityInfo.setAccessibilityFocus(node);
      }, FOCUS_AFTER_MS);
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [ref, at]);
}

/**
 * The question a scene press asks first: the scene's steps in order, those that ask marked in words, and Yes, all of
 * it; Without these steps; Cancel. Back, a tap beside it and Cancel send nothing. Mount one beside each scene button's
 * hook with its `ask` and `answer`.
 */
export function HomeSceneAskSheet({
  ask,
  answer,
  o,
}: {
  ask: HomeSceneAsk | null;
  answer: (a: HomeSceneAnswer) => void | Promise<void>;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const names = useHomeSceneMediaNames(ask !== null);
  // The question stays drawn while the sheet slides away, so it doesn't empty as it goes.
  const shown = useShownSheet(ask);
  const view = useMemo(() => (shown ? homeSceneAskView(shown, names, o) : null), [shown, names, o]);
  const cancel = useRef<View>(null);
  useFocusOnOpen(cancel, ask ? `${ask.key}:${ask.digest}:${ask.changed}` : null);
  const changed = ask?.changed ? (view?.changed ?? null) : null;
  // TalkBack reads the live region; VoiceOver hears that the steps changed once.
  useEffect(() => {
    if (changed && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(changed);
  }, [changed]);
  const asksWord = homeMediaSceneWords(o.locale).button.asks;
  return (
    <Sheet
      visible={ask !== null}
      onClose={() => void answer('cancel')}
      label={view?.title ?? ''}
      closeLabel={view?.cancel}
      maxHeight="92%"
    >
      {view ? (
        <SheetScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 16, gap: 14 }}
          testID="home-scene-ask"
        >
          <View style={{ gap: 6 }}>
            <Text size={21} weight={700} lh={1.25} tracking={-0.02} accessibilityRole="header">
              {view.title}
            </Text>
            <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
              {view.lead}
            </Text>
          </View>
          {changed ? (
            <View
              accessible
              accessibilityLabel={changed}
              accessibilityLiveRegion="polite"
              testID="home-scene-ask-changed"
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 8,
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 10,
                backgroundColor: warnWash(theme).bg,
              }}
            >
              <View style={{ marginTop: 2 }}>
                <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={1.75} />
              </View>
              <Text size={14} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
                {changed}
              </Text>
            </View>
          ) : null}
          <View
            accessibilityRole="list"
            style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line, overflow: 'hidden' }}
          >
            {view.steps.map((s, i) => (
              <View
                key={s.index}
                accessible
                accessibilityLabel={[s.text, s.roomName, s.asks ? asksWord : null].filter(Boolean).join(', ')}
                testID={`home-scene-ask-step-${s.index}${s.asks ? '-asks' : ''}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'flex-start',
                  gap: 10,
                  paddingVertical: 11,
                  paddingHorizontal: 12,
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                  backgroundColor: s.asks ? warnWash(theme).bg : theme.colors.sf,
                }}
              >
                <View style={{ marginTop: 2 }}>
                  {s.asks ? (
                    <CircleHelp size={16} color={theme.colors.warnText} strokeWidth={1.9} />
                  ) : (
                    <Speaker size={16} color={theme.colors.mut} strokeWidth={1.75} />
                  )}
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text size={14.5} lh={1.4} weight={s.asks ? 600 : 400}>
                    {s.text}
                  </Text>
                  {s.roomName ? (
                    <Text size={13} lh={1.4} color={theme.colors.mut}>
                      {s.roomName}
                    </Text>
                  ) : null}
                  {s.asks ? (
                    <Text size={13} lh={1.4} weight={600} color={theme.colors.warnText}>
                      {asksWord}
                    </Text>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {view.once}
          </Text>
          <View style={{ gap: 8 }}>
            <AskButton
              label={view.yes}
              primary
              onPress={() => void answer('yes')}
              testID="home-scene-ask-yes"
            />
            <AskButton
              label={view.without}
              onPress={() => void answer('without')}
              testID="home-scene-ask-without"
            />
            <AskButton
              ref={cancel}
              label={view.cancel}
              quiet
              onPress={() => void answer('cancel')}
              testID="home-scene-ask-cancel"
            />
          </View>
        </SheetScrollView>
      ) : null}
    </Sheet>
  );
}

/** One of the question's answers: across the sheet, 48 tall, its words wrapping with large text. */
function AskButton({
  ref,
  label,
  onPress,
  primary = false,
  quiet = false,
  testID,
}: {
  ref?: RefObject<View | null>;
  label: string;
  onPress: () => void;
  primary?: boolean;
  quiet?: boolean;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      feedback={primary ? 'fade' : 'wash'}
      ringRadius={theme.radii.button}
      onPress={onPress}
      testID={testID}
      style={{
        minHeight: PILOT_TARGET,
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderRadius: theme.radii.button,
        borderWidth: primary || quiet ? 0 : 1,
        borderColor: theme.colors.line2,
        backgroundColor: primary ? theme.colors.btn : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text
        size={15}
        weight={600}
        lh={1.3}
        color={primary ? theme.colors.btnfg : quiet ? theme.colors.ink2 : theme.colors.ink}
        style={{ textAlign: 'center' }}
      >
        {label}
      </Text>
    </Touchable>
  );
}

/* How a press went ----------------------------------------------------------------------------------------------- */

const STEP_ICONS: Record<HomeSceneMediaOutcomeView['status'], LucideIcon | null> = {
  done: Check,
  on_its_way: null,
  not_done: TriangleAlert,
  failed: TriangleAlert,
  may_have_acted: CircleHelp,
};

/**
 * Each player step of a press, in order: the step in a few words and how it went in words (Done, On its way, Not done:
 * why, Didn’t work: why, May have acted: why), its mark only beside them. Nothing for a press without player steps.
 */
export function HomeSceneStepOutcomes({
  outcomes,
  dusk = false,
}: {
  outcomes: readonly HomeSceneMediaOutcomeView[];
  /** On a room's dusk header: its light words. */
  dusk?: boolean;
}) {
  const theme = useTheme();
  if (!outcomes.length) return null;
  const ink = dusk ? DUSK.ink : theme.colors.ink2;
  const quiet = dusk ? DUSK.sub : theme.colors.mut;
  return (
    <View accessibilityRole="list" style={{ gap: 6 }} testID="home-scene-steps">
      {outcomes.map((s) => {
        const Icon = STEP_ICONS[s.status];
        const color =
          s.tone === 'ok' ? (dusk ? DUSK.ink : theme.colors.ok) : dusk ? DUSK.glow : theme.colors.warnText;
        return (
          <View
            key={s.index}
            accessible
            accessibilityLabel={`${s.text}: ${s.statusText}`}
            testID={`home-scene-step-${s.index}-${s.status}`}
            style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}
          >
            <View style={{ marginTop: 2, width: 15, alignItems: 'center' }}>
              {Icon ? <Icon size={14} color={color} strokeWidth={1.9} /> : <WaitMark size={11} />}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={13} lh={1.4} color={ink}>
                {s.text}
              </Text>
              <Text
                size={12.5}
                lh={1.4}
                weight={s.tone === 'ok' ? 400 : 600}
                color={s.tone === 'ok' ? quiet : color}
              >
                {s.statusText}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

/**
 * The note a favourite's scene leaves when some of its player steps didn't go: the line that says which and why, and
 * each step's outcome. It stays until the next tap. Null for any other press.
 */
export function homeFavouriteSceneNote(
  press: HomeFavouritePress | null,
  scene: string,
  names: HomeMediaNames,
  o: HomeViewOptions,
): { short: string; line: string; outcomes: HomeSceneMediaOutcomeView[] } | null {
  if (press?.state !== 'partly') return null;
  const player = (key: string) => press.names[key] ?? names.player(key);
  const w = homeMediaSceneWords(o.locale).line;
  const missed = homeSceneMediaMissed(press.output.media);
  const list = (keys: readonly string[]) => homeSceneMediaPlayersText(keys, player, { ...o, most: 1 });
  const short = missed.notDone.length
    ? fillWords(w.alsoNot, { players: list(missed.notDone) })
    : fillWords(w.alsoUnsure, { players: list(missed.unsure) });
  const named: HomeMediaNames = { ...names, player };
  return {
    short,
    line: homeSceneLine(scene, press.output, { ...o, player }).text,
    outcomes: homeSceneMediaOutcomes(press.output.media, press.steps, named, o),
  };
}

/**
 * A press's line with its steps under it, in a polite live region (said on an iPhone too): what a scene that didn't
 * all go left undone, then each player step.
 */
export function HomeScenePressNote({
  line,
  outcomes,
  testID,
}: {
  line: string;
  outcomes: readonly HomeSceneMediaOutcomeView[];
  testID?: string;
}) {
  const theme = useTheme();
  useEffect(() => {
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(line);
  }, [line]);
  return (
    <View style={{ gap: 8 }} {...(testID ? { testID } : {})}>
      <View
        accessible
        accessibilityLabel={line}
        accessibilityLiveRegion="polite"
        style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}
      >
        <View style={{ marginTop: 2 }}>
          <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={1.75} />
        </View>
        <Text size={13} lh={1.45} color={theme.colors.warnText} style={{ flex: 1 }}>
          {line}
        </Text>
      </View>
      <HomeSceneStepOutcomes outcomes={outcomes} />
    </View>
  );
}
