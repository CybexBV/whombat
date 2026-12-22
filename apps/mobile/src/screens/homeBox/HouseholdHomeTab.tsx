/**
 * Home → Home on the phone, for a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=home` at
 * 390 px) and the default dashboard of someone who chose no start (Pulse Luminous): what genuinely needs the person
 * first, with the button that helps next (a goal out of reach opens Energy, a light that isn't replying its room); then
 * the lights hero and the rooms by floor from the overview the page already reads; then the climate rows of Around the
 * house, Up next (Home's own next changes and pause ends, never a preview) and the last reply. Without the overview's
 * rooms, Home says that nothing needs the person and Around the house lists the rooms as before. Turn all off asks
 * first and goes through Home's own lights-off call, and the bulb of a room with one lamp switches it; while the
 * session is away or control is paused nothing here changes anything at home.
 * Cameras, alarm rehearsal, players and workflow controls have their own cards.
 */
import {
  dashHomeGroups,
  dashLightSummary,
  type HouseholdHomeView,
  homeHouseholdWords,
  householdHomeView,
  houseTargetList,
} from '@whombat/client/home-box-app';
import { useMemo } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { CircleAlert, CircleCheck } from '../../ui/icons';
import { AccessLookHere } from './access/DoorsHere';
import { LightsHero, type RoomActions, RoomGroups, useWholeHomeOff } from './dashboards/luminous';
import { useRoomLamps } from './dashboards/useRoomLamps';
import { HomeAlarmHere } from './HomeAlarm';
import { HomeSafetyHere } from './HomeSafety';
import { HomeWorkflowsCardHere } from './HomeWorkflows';
import { HouseholdCamerasHere } from './HouseholdCameras';
import { HouseholdMediaHere } from './HouseholdMedia';
import { type HouseholdBase, useHousehold } from './householdHere';
import {
  HouseholdActions,
  HouseholdButton,
  HouseholdCard,
  HouseholdMore,
  HouseholdNoticeRow,
  HouseholdQuiet,
  HouseholdRows,
  HouseholdRowView,
  HouseholdText,
  HouseholdTop,
  householdLinkIcon,
} from './householdParts';
import { PilotEyebrow } from './roomPilotParts';

/** The overview Home already reads for the page: its floors with their rooms, and the home's lights. */
export type HouseholdOverview = Parameters<typeof dashLightSummary>[0];

export function HouseholdHomeTab({
  base,
  overview,
  canSwitch,
  show,
}: {
  base: HouseholdBase;
  /** The page's overview; without it Home lists the rooms as Around the house. */
  overview?: HouseholdOverview | undefined;
  canSwitch: boolean;
  /** What a tapped message is about: its card comes before everything else. */
  show?: 'alarm' | 'safety' | undefined;
}) {
  const w = homeHouseholdWords(base.o.locale);
  const { state, input } = useHousehold(base);
  const view = input ? householdHomeView(input) : null;
  const { o, go } = base;
  const groups = useMemo(() => (overview ? dashHomeGroups(overview, o) : []), [overview, o]);
  const summary = useMemo(() => (overview ? dashLightSummary(overview, o) : null), [overview, o]);
  const live = state.problem !== 'lost' && (groups.length > 0 || !!summary);
  // Turn all off only while Home is read live and nothing holds control.
  const may = canSwitch && state.active && !state.cached && !state.pause;
  const { off, note } = useWholeHomeOff(summary?.on ?? 0, may, o);
  const lamps = useRoomLamps(groups, may, o);
  const empty =
    !live && input && houseTargetList(input.house).length === 0 && (input.plans?.goals.length ?? 0) === 0
      ? w.empty.home
      : null;
  // The bulb of a room with one lamp is that lamp's switch once its room was read; any other opens the room.
  const actions: RoomActions = {
    open: (r) => go({ kind: 'room', room: r.room }),
    lights: (r) => go({ kind: 'room', room: r.room }),
    ...(lamps.taps ? { taps: lamps.taps } : {}),
  };
  const shown = view && !empty ? view : null;
  // With the rooms drawn as tiles, Around the house keeps what the tiles don't say: the comfort of each room.
  const around = shown ? (live ? shown.around.filter((r) => r.to?.kind !== 'room') : shown.around) : [];
  const toSettings = () => base.go({ kind: 'place', place: 'settings' });
  const safety = <HomeSafetyHere key="safety" o={o} onSetup={toSettings} />;
  const alarm = <HomeAlarmHere key="alarm" o={o} onSetup={toSettings} />;
  return (
    <View style={{ gap: 14 }}>
      {show === 'alarm' ? alarm : show === 'safety' ? safety : null}
      <HouseholdTop base={base} state={state} w={w} stamp={view?.stamp ?? null} empty={empty} />
      {shown && (shown.attention.length > 0 || !live) ? <Hero view={shown} base={base} /> : null}
      {shown
        ? shown.attention
            .slice(1)
            .map((notice) => <HouseholdNoticeRow key={notice.id} notice={notice} onOpen={go} />)
        : null}
      {shown ? <AccessLookHere back={w.nav.home} /> : null}
      {live && summary ? (
        <LightsHero
          summary={summary}
          o={o}
          onHeadline={() => go({ kind: 'place', place: 'rooms' })}
          onRoom={(room) => go({ kind: 'room', room })}
          off={off}
          note={note}
        />
      ) : null}
      {live ? <RoomGroups groups={lamps.groups} o={o} actions={actions} /> : null}
      {shown ? (
        <>
          {!live || around.length > 0 ? (
            <HouseholdCard title={w.home.around}>
              {around.length ? (
                <HouseholdRows rows={around} onOpen={go} />
              ) : (
                <HouseholdQuiet text={w.empty.rooms} />
              )}
              <HouseholdMore label={w.nav.rooms} onPress={() => go({ kind: 'place', place: 'rooms' })} />
            </HouseholdCard>
          ) : null}
          <HouseholdCamerasHere o={base.o} />
          {show === 'safety' ? null : safety}
          {show === 'alarm' ? null : alarm}
          <HouseholdMediaHere o={base.o} rooms={input?.rooms} />
          <HomeWorkflowsCardHere o={base.o} />
          <HouseholdCard title={w.home.upNext}>
            {shown.upNext.length ? (
              <HouseholdRows rows={shown.upNext} onOpen={go} />
            ) : (
              <HouseholdQuiet text={w.home.noNext} />
            )}
            <HouseholdMore label={w.nav.routines} onPress={() => go({ kind: 'place', place: 'routines' })} />
          </HouseholdCard>
          <HouseholdCard title={w.home.lastReply}>
            {shown.lastReply ? (
              <HouseholdRowView row={shown.lastReply} first onOpen={go} />
            ) : (
              <HouseholdQuiet text={w.home.noReply} />
            )}
          </HouseholdCard>
        </>
      ) : (
        // Keep the independent cards available even before rooms or plans exist.
        <>
          {show === 'safety' ? null : safety}
          {show === 'alarm' ? null : alarm}
          <HouseholdCamerasHere o={base.o} />
          <HouseholdMediaHere o={base.o} rooms={input?.rooms} />
          <HomeWorkflowsCardHere o={base.o} />
        </>
      )}
    </View>
  );
}

/** The first thing that needs the person, with its next action; or that nothing does. */
function Hero({ view, base }: { view: HouseholdHomeView; base: HouseholdBase }) {
  const theme = useTheme();
  const w = homeHouseholdWords(base.o.locale);
  const first = view.attention[0] ?? null;
  const action = first?.action ?? null;
  return (
    <HouseholdCard lit>
      <PilotEyebrow
        icon={first ? CircleAlert : CircleCheck}
        text={first ? w.home.needsYou : w.home.allGood}
        color={first ? theme.colors.warnText : theme.colors.okText}
      />
      <Text
        size={23}
        weight={700}
        lh={1.2}
        tracking={-0.02}
        accessibilityRole="header"
        style={{ marginTop: 10, marginBottom: 6 }}
      >
        {first ? first.title : w.home.calm}
      </Text>
      <HouseholdText text={first ? first.detail : w.home.calmDetail} />
      {action ? (
        <HouseholdActions top={14}>
          <HouseholdButton
            label={action.label}
            spoken={`${action.label} · ${first?.title ?? ''}`}
            icon={householdLinkIcon(action.to)}
            kind="primary"
            grow
            onPress={() => base.go(action.to)}
          />
        </HouseholdActions>
      ) : null}
    </HouseholdCard>
  );
}
