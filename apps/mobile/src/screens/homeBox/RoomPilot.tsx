/**
 * A room on a Home box that runs the room pilot, on the phone (Home API 2.13; docs/design-handoff/home-room/, its
 * phone width): the room's name with its floor and Live, Good night, then Room and Activity. Room answers “What’s on
 * now?”: the light that most needs a look in Right now with why and until when, and what can be done about it, the
 * room's lights with a switch where Home allows a change (Turn on and Turn off in Right now for a light Home can set
 * without knowing what it reads), and the last few things that happened. Activity answers
 * “What happened?”, day by day. Every change is reviewed by Home in a sheet first and sent once; Check again only
 * reads. Words, values and what is offered all come from the shared view (`@whombat/client/home-box-app`), so the
 * phone and the web say the same. The room's other things (blinds, heating, sensors, power), its scenes and its
 * automations stay on today's rows under Room.
 */

import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  homeRoomWords,
  type RoomActivityDay,
  type RoomChoiceKind,
  type RoomLightView,
  type RoomPilotView,
  type RoomWords,
  roomNightResults,
} from '@whombat/client/home-box-app';
import {
  type RoomPilotHere,
  useRoomPilot,
  useRoomReviewOpen,
  useRoomSessionState,
} from '@whombat/client/home-box-app/react';
import { chartShadows } from '@whombat/tokens';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  Armchair,
  CircleAlert,
  CirclePause,
  Clock3,
  History,
  type LucideIcon,
  MoonStar,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HomeDot, HomeTitle } from './parts';
import { LightsCard, RightNow, reviewStep, StateCard, Timeline } from './RoomPilotCards';
import { type RoomPilotSheet, RoomPilotSheets, type RoomReviewed } from './RoomPilotSheets';
import { announce, PILOT_TARGET, PilotNotice } from './roomPilotParts';

export type RoomPilotState = ReturnType<typeof useRoomPilot>;

/**
 * The Home box these pages are about, as a pilot room needs it: the person's calls, their session and the minor of
 * Home API 2 both sides speak. The minor is remembered while the session is away, so the page doesn't come and go
 * with it. On a Whombat's own Home there is no Home box: every room keeps today's page.
 */
export function useRoomPilotHere(): RoomPilotHere {
  const scope = useHomeBoxScope();
  // The box scope keeps the negotiated version across page changes and reconnects.
  const version = scope?.state.phase === 'open' ? scope.state.api : scope?.version;
  const app = scope?.app ?? null;
  const connection = scope?.connection ?? null;
  const minor = version?.major === 2 ? version.minor : null;
  return useMemo(() => ({ app, connection, minor }), [app, connection, minor]);
}

/** Keeps a pilot room current for what `children` draws, from the first moment the room is known to be one. */
export function RoomPilotHost({
  here,
  room,
  roomName,
  o,
  children,
}: {
  here: RoomPilotHere;
  room: string;
  roomName: string;
  o: HomeViewOptions;
  children: (pilot: RoomPilotState) => ReactNode;
}) {
  // The room's view is built again only when the language or the zone changes, not with each tick of the page's clock.
  const locale = o.locale ?? null;
  const timeZone = o.timeZone;
  const stable = useMemo<HomeViewOptions>(
    () => ({ locale, ...(timeZone ? { timeZone } : {}) }),
    [locale, timeZone],
  );
  const pilot = useRoomPilot(here, room, roomName, stable);
  return <>{children(pilot)}</>;
}

type Tab = 'room' | 'activity';
type Said = { n: number; what: 'focus' | 'results' };

/**
 * The pilot room's page between the back row and today's rows: its heading, Room and Activity, and the sheets.
 * `top` (the room's line about its light routines) shows under the heading on both; `children` (today's rows for
 * everything that isn't a light) under Room.
 */
export function RoomPilotSection({
  pilot,
  roomName,
  floor,
  locale,
  top,
  children,
}: {
  pilot: RoomPilotState;
  roomName: string;
  floor: string | null;
  locale: string | null | undefined;
  top?: ReactNode;
  children?: ReactNode;
}) {
  const w = homeRoomWords(locale);
  const [tab, setTab] = useState<Tab>('room');
  const [sheet, setSheet] = useRoomSessionState<RoomPilotSheet>(pilot);
  // What the page says belongs to the session it was said in: the next session never sees it.
  const [notice, setNotice] = useRoomSessionState(pilot);
  const [busy, setBusy] = useState<string | null>(null);
  const [sheetLine, setSheetLine] = useRoomSessionState(pilot);
  const [said, setSaid] = useState<Said>({ n: 0, what: 'focus' });
  const view = pilot.view;
  const focused = view?.focus ?? null;
  const latest = useRef(pilot);
  latest.current = pilot;

  // An outcome read once the room has been read again: said after the render that shows it, never from before.
  useEffect(() => {
    if (!said.n) return;
    const { view: now, input } = latest.current;
    if (said.what === 'results') announce(input ? roomNightResults(input)?.summary : null);
    else if (now?.focus) announce(`${now.focus.name} · ${now.focus.value}. ${now.focus.why}`);
  }, [said]);

  const problem: 'loading' | 'empty' | 'error' | null = !view
    ? pilot.targets.isError
      ? 'error'
      : 'loading'
    : view.lights.length === 0
      ? 'empty'
      : null;

  const run = async (step: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(step);
    try {
      await work();
    } finally {
      setBusy(null);
    }
  };

  const say = (what: Said['what']) => setSaid((s) => ({ n: s.n + 1, what }));
  const tell = (text: string) => {
    setNotice(text);
    announce(text);
  };

  const review = (light: RoomLightView, kind: RoomChoiceKind, on?: boolean) =>
    run(reviewStep(light.target, kind, on), async () => {
      setNotice(null);
      const out = await pilot.review(light, kind, on);
      if (out.ok) setSheet({ kind: 'review', review: out.review, choice: out.kind });
      else if (out.notice !== undefined) tell(out.notice);
    });

  const confirm = (reviewed: RoomReviewed, kind: RoomChoiceKind) =>
    run('choose', async () => {
      const out = await pilot.choose(reviewed, kind);
      if (pilot.reviewTimeLeft(reviewed) === null) return;
      setSheet(null);
      if (out.ok) {
        setNotice(null);
        announce(out.announce);
      } else if (out.notice !== undefined) tell(out.notice);
    });

  const goodNight = () =>
    run('night', async () => {
      const out = await pilot.goodNight();
      if (out.ok) {
        setSheetLine(null);
        setSheet({ kind: 'results' });
        say('results');
      } else {
        // Without words it was pressed in a session that has changed since: the sheet closes, and that is all.
        setSheet(null);
        if (out.notice !== undefined) tell(out.notice);
      }
    });

  const checkInSheet = () =>
    run('check', async () => {
      const out = await pilot.checkAgain();
      if (out.announce === undefined) return;
      if (out.changed) {
        setSheetLine(null);
        say('results');
      } else {
        setSheetLine(out.announce);
        announce(out.announce);
      }
    });

  const checkRoom = () =>
    run('check', async () => {
      const out = await pilot.checkAgain();
      if (out.announce === undefined) return;
      if (out.changed) {
        setNotice(null);
        say('focus');
      } else tell(out.announce);
    });

  const focus = (light: RoomLightView) => {
    setNotice(null);
    pilot.focus(light.target);
    announce(light.why);
  };

  const openNight = () => {
    if (!view?.night) return;
    setSheetLine(null);
    setSheet(view.night.results ? { kind: 'results' } : { kind: 'preview' });
  };

  const showResults = () => {
    setSheetLine(null);
    setSheet({ kind: 'results' });
  };

  const reviewOpen = useRoomReviewOpen(
    pilot,
    sheet?.kind === 'review' ? sheet.review : null,
    busy === 'choose',
    (changed) => {
      setSheet(null);
      if (changed) tell(w.notice.changed);
    },
  );

  const closeSheet = () => {
    if (busy === 'choose' || busy === 'night') return;
    setSheet(null);
  };

  return (
    <>
      <Heading
        roomName={roomName}
        floor={floor}
        live={!problem && view?.live === true}
        night={problem ? null : (view?.night ?? null)}
        w={w}
        onNight={openNight}
      />
      <Tabs tab={tab} onTab={setTab} label={roomName} w={w} />
      {view?.notice ? <PilotNotice icon={CirclePause} text={view.notice} /> : null}
      {notice ? <PilotNotice icon={CircleAlert} text={notice} /> : null}
      {view?.clock ? <PilotNotice icon={Clock3} text={view.clock} /> : null}
      {top}
      {problem ? (
        <StateCard problem={problem} w={w} busy={busy !== null} onRetry={() => void pilot.retry()} />
      ) : view ? (
        tab === 'room' ? (
          <>
            {focused ? (
              <RightNow
                light={focused}
                w={w}
                busy={busy}
                onChoose={(kind, on) => void review(focused, kind, on)}
                onCheck={() => void checkRoom()}
              />
            ) : null}
            <LightsCard
              view={view}
              w={w}
              busy={busy}
              onFocus={focus}
              onSwitch={(light) => void review(light, 'set')}
            />
            <Timeline
              title={w.recent}
              rows={view.activity.slice(0, 3)}
              w={w}
              onAll={() => setTab('activity')}
              onResults={showResults}
            />
          </>
        ) : (
          <>
            {focused ? (
              <RightNow
                light={focused}
                compact
                w={w}
                busy={busy}
                onChoose={(kind, on) => void review(focused, kind, on)}
                onCheck={() => void checkRoom()}
              />
            ) : null}
            {view.days.length ? (
              view.days.map((day) => (
                <Timeline
                  key={day.key}
                  title={day.title}
                  date={dateBeside(day)}
                  rows={day.rows}
                  roomy
                  w={w}
                  onResults={showResults}
                />
              ))
            ) : (
              <Timeline title={w.today} rows={[]} roomy w={w} onResults={showResults} />
            )}
          </>
        )
      ) : null}
      {tab === 'room' ? children : null}
      <RoomPilotSheets
        sheet={sheet?.kind === 'review' && !reviewOpen ? null : sheet}
        input={pilot.input}
        w={w}
        busy={busy}
        line={sheetLine}
        onClose={closeSheet}
        onConfirm={(reviewed, kind) => void confirm(reviewed, kind)}
        onStart={() => void goodNight()}
        onCheck={() => void checkInSheet()}
      />
    </>
  );
}

/** The day's date beside its title, unless the title is that date already. */
function dateBeside(day: RoomActivityDay): string | null {
  return day.title === day.date ? null : day.date;
}

/** The room's name, its floor and Live, and Good night (or its results while this visit's press is open). */
function Heading({
  roomName,
  floor,
  live,
  night,
  w,
  onNight,
}: {
  roomName: string;
  floor: string | null;
  live: boolean;
  night: RoomPilotView['night'];
  w: RoomWords;
  onNight: () => void;
}) {
  const theme = useTheme();
  const spoken = [floor, live ? w.live : null].filter(Boolean).join(', ');
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
      }}
    >
      <View style={{ flexShrink: 1, minWidth: 0 }}>
        <HomeTitle title={roomName} />
        {spoken ? (
          <View
            accessible
            accessibilityLabel={spoken}
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              columnGap: 10,
              rowGap: 4,
              marginTop: 5,
            }}
          >
            {floor ? (
              <Text size={14} color={theme.colors.mut}>
                {floor}
              </Text>
            ) : null}
            {live ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <HomeDot tone="ok" />
                <Text size={14} color={theme.colors.mut}>
                  {w.live}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      {night ? (
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={night.label}
          feedback="wash"
          ringRadius={theme.radii.button}
          onPress={onNight}
          style={{
            minHeight: PILOT_TARGET,
            minWidth: PILOT_TARGET,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingVertical: 10,
            paddingHorizontal: 13,
            borderRadius: theme.radii.button,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
          }}
        >
          <MoonStar size={17} color={theme.colors.ink} strokeWidth={1.9} />
          <Text size={15} weight={600} lh={1.25} style={{ flexShrink: 1 }}>
            {w.night.title}
          </Text>
        </Touchable>
      ) : null}
    </View>
  );
}

/** Room and Activity: two halves of one segmented heading, the open one lifted. */
function Tabs({
  tab,
  onTab,
  label,
  w,
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  label: string;
  w: RoomWords;
}) {
  const theme = useTheme();
  const tabs: [Tab, string, LucideIcon][] = [
    ['room', w.nav.room, Armchair],
    ['activity', w.nav.activity, History],
  ];
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        gap: 4,
        padding: 3,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        borderRadius: theme.radii.segmented,
        backgroundColor: theme.colors.sf2,
      }}
    >
      {tabs.map(([key, title, Icon]) => {
        const open = key === tab;
        const color = open ? theme.colors.ink : theme.colors.mut;
        return (
          <Touchable
            key={key}
            accessibilityRole="tab"
            accessibilityLabel={title}
            accessibilityState={{ selected: open }}
            feedback={open ? 'none' : 'wash'}
            ringRadius={theme.radii.small}
            onPress={() => onTab(key)}
            style={{
              flex: 1,
              minHeight: PILOT_TARGET,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: 6,
              borderRadius: theme.radii.small,
              backgroundColor: open ? theme.colors.sf : 'transparent',
              boxShadow: open ? chartShadows.segmentLift : undefined,
            }}
          >
            <Icon size={17} color={color} strokeWidth={1.75} />
            <Text size={15} weight={600} lh={1.25} color={color} style={{ flexShrink: 1 }}>
              {title}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}
