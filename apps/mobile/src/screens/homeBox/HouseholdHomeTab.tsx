/**
 * Home → Home on the phone, for a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=home` at
 * 390 px): what needs the person first, with the button that helps next (a goal out of reach opens Energy, a light that
 * isn't replying its room), or that nothing does. Around the house includes cameras from 2.31,
 * alarm rehearsals from 2.34 and players and screens from 2.35. Up next and the last reply come from
 * Home's own records. Only the player controls can send commands to equipment here.
 */
import {
  type HouseholdHomeView,
  homeHouseholdWords,
  householdHomeView,
  houseTargetList,
} from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { CircleAlert, CircleCheck } from '../../ui/icons';
import { HomeAlarmHere } from './HomeAlarm';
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

export function HouseholdHomeTab({ base }: { base: HouseholdBase }) {
  const w = homeHouseholdWords(base.o.locale);
  const { state, input } = useHousehold(base);
  const view = input ? householdHomeView(input) : null;
  const empty =
    input && houseTargetList(input.house).length === 0 && (input.plans?.goals.length ?? 0) === 0
      ? w.empty.home
      : null;
  return (
    <View style={{ gap: 14 }}>
      <HouseholdTop base={base} state={state} w={w} stamp={view?.stamp ?? null} empty={empty} />
      {view && !empty ? (
        <>
          <Hero view={view} base={base} />
          {view.attention.slice(1).map((notice) => (
            <HouseholdNoticeRow key={notice.id} notice={notice} onOpen={base.go} />
          ))}
          <HouseholdCard title={w.home.around}>
            {view.around.length ? (
              <HouseholdRows rows={view.around} onOpen={base.go} />
            ) : (
              <HouseholdQuiet text={w.empty.rooms} />
            )}
            <HouseholdMore label={w.nav.rooms} onPress={() => base.go({ kind: 'place', place: 'rooms' })} />
          </HouseholdCard>
          <HouseholdCamerasHere o={base.o} />
          <HomeAlarmHere o={base.o} onSetup={() => base.go({ kind: 'place', place: 'settings' })} />
          <HouseholdMediaHere o={base.o} rooms={input?.rooms} />
          <HomeWorkflowsCardHere o={base.o} />
          <HouseholdCard title={w.home.upNext}>
            {view.upNext.length ? (
              <HouseholdRows rows={view.upNext} onOpen={base.go} />
            ) : (
              <HouseholdQuiet text={w.home.noNext} />
            )}
            <HouseholdMore
              label={w.nav.routines}
              onPress={() => base.go({ kind: 'place', place: 'routines' })}
            />
          </HouseholdCard>
          <HouseholdCard title={w.home.lastReply}>
            {view.lastReply ? (
              <HouseholdRowView row={view.lastReply} first onOpen={base.go} />
            ) : (
              <HouseholdQuiet text={w.home.noReply} />
            )}
          </HouseholdCard>
        </>
      ) : (
        // Keep the independent cards available even before rooms or plans exist.
        <>
          <HomeAlarmHere o={base.o} onSetup={() => base.go({ kind: 'place', place: 'settings' })} />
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
