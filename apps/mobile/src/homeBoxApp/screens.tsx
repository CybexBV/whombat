/**
 * A Home box's pages in the phone's navigator (docs/decisions/home.md): its Home page (today's Home screens, inside the
 * Home box's scope, with the bar of its places under them from Home API 2.13), a room, a device, an automation and Set up Compare opened from there (each with `homeBox`, so
 * they stay that Home box's), its settings, the person's assistant for it and People, the owner's Control handover, Optional help
 * for one light, Migrate from Home Assistant, and Add a Whombat Home. Each page holds the Home box's one session while it shows (`held.ts`).
 */
import { useNavigationState } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { type HouseholdPlace, householdSpoken } from '@whombat/client/home-box-app';
import { type ComponentProps, type ComponentType, useEffect } from 'react';
import { Keyboard } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { homeHouseholdTabOf } from '../data/homeSection';
import type { RootStackParamList } from '../navigation/routes';
import { HomeBoxStart } from '../screens/homeBox/dashboards/DashboardScreen';
import { EnergySetupPage } from '../screens/homeBox/EnergySetupScreen';
import { HomeDeviceScreen as Device } from '../screens/homeBox/HomeDeviceScreen';
import { HomeMappingScreen as Mapping } from '../screens/homeBox/HomeMappingScreen';
import { HomePlacesFrame, homePlaceOf, useHomeBack } from '../screens/homeBox/HomePlacesBar';
import { HomeRoomScreen as Room } from '../screens/homeBox/HomeRoomScreen';
import {
  HomeRuleEditScreen as RuleEdit,
  HomeSceneEditScreen as SceneEdit,
} from '../screens/homeBox/HomeRuleEditor';
import { HomeRuleScreen as Rule } from '../screens/homeBox/HomeRuleScreen';
import { HomeScreen } from '../screens/homeBox/HomeScreen';
import { HomeWorkflowsPage } from '../screens/homeBox/HomeWorkflows';
import { HouseholdAssistancePage } from '../screens/homeBox/HouseholdAssistance';
import { HouseholdHandoverPage } from '../screens/homeBox/HouseholdHandover';
import { useRoomPilotHere } from '../screens/homeBox/RoomPilot';
import { HomeBoxAddPage } from './AddPage';
import { HomeAlertPage } from './AlertPage';
import { HomeBoxAssistantPage } from './AssistantPage';
import { ChannelSetupPage } from './ChannelSetupPage';
import { useHomeBoxScope } from './here';
import { homeDashboardStack } from './homeOnly';
import { HomeBoxMovePage, type MoveGo } from './MovePage';
import { HomeBoxPeoplePage } from './PeoplePage';
import { HomeBoxSettingsPage } from './SettingsPage';
import { HomeBoxScope } from './scope';

type ScreenProps<N extends keyof RootStackParamList> = NativeStackScreenProps<RootStackParamList, N>;

/** A Home box's own Home page: today's Home screens, talking to that Home box in the person's session. */
export function HomeBoxScreen(props: ScreenProps<'HomeBox'>) {
  return (
    <HomeBoxScope box={props.route.params.box}>
      <HomeBoxPlaces {...props} />
    </HomeBoxScope>
  );
}

/**
 * The Home page with the bar of its five places under it, on a Home box at Home API 2.13 or later. The place is the
 * page's own address (`tab`, and a dashboard's `page`), so choosing one opens nothing over it.
 */
function HomeBoxPlaces(props: ScreenProps<'HomeBox'>) {
  const { navigation, route } = props;
  const { page } = route.params;
  // A dashboard can also push a HomeBox for Rooms. Only the bottom route has no Back button.
  const root = useNavigationState((state) => state.routes[0]?.key === route.key);
  const here = useHomeBoxScope();
  const { minor } = useRoomPilotHere();
  const bar = here !== null && !here.view.notYours && householdSpoken(minor);
  // Home is where the home starts: the person's start dashboard, also for a link that names Home.
  const tab = bar && route.params.tab === 'home' ? undefined : route.params.tab;
  const place = bar ? homePlaceOf(homeHouseholdTabOf(tab)) : null;
  const pick = (to: HouseholdPlace) => {
    Keyboard.dismiss();
    navigation.setParams({ tab: to === 'home' ? undefined : to, page: undefined });
  };
  // Back leaves the app from Home alone. A Home page opened over another goes back to that one, as its own Back says.
  useHomeBack(navigation, root && place !== null && place !== 'home' ? () => pick('home') : null);
  return (
    <HomePlacesFrame place={place} onPick={pick}>
      {/* The person's start dashboard, when they chose one; else Home as it was. */}
      <HomeBoxStart
        navigation={navigation}
        tab={tab}
        page={page}
        fallback={<HomeScreen {...(props as unknown as ComponentProps<typeof HomeScreen>)} root={root} />}
      />
    </HomePlacesFrame>
  );
}

export function HomeBoxSettingsScreen({ route }: ScreenProps<'HomeBoxSettings'>) {
  return (
    <HomeBoxScope box={route.params.box}>
      <HomeBoxSettingsPage
        addHomeDevice={route.params.addHomeDevice}
        addHomeMedia={route.params.addHomeMedia}
        addKnxButton={route.params.addKnxButton}
        cameraAccess={route.params.cameraAccess}
        back={route.params.back}
        section={route.params.section}
      />
    </HomeBoxScope>
  );
}

/** The person's assistant for a Home box; `setup` right after claiming it. */
export function HomeBoxAssistantScreen({ route }: ScreenProps<'HomeBoxAssistant'>) {
  const { box, back, setup } = route.params;
  return (
    <HomeBoxScope box={box}>
      <HomeBoxAssistantPage {...(back !== undefined && { back })} setup={setup === true} />
    </HomeBoxScope>
  );
}

/** An incident alert opened from its notification (2.30): a page of its own for each Home box and alert. */
export function HomeAlertScreen({ route }: ScreenProps<'HomeAlert'>) {
  return (
    <HomeBoxScope box={route.params.box}>
      <HomeAlertPage key={`${route.params.box}:${route.params.ref}`} alertRef={route.params.ref} />
    </HomeBoxScope>
  );
}

export function HomeBoxPeopleScreen({ route }: ScreenProps<'HomeBoxPeople'>) {
  return (
    <HomeBoxScope box={route.params.box}>
      <HomeBoxPeoplePage {...(route.params.back !== undefined && { back: route.params.back })} />
    </HomeBoxScope>
  );
}

/** The owner's Control handover: a simulated rehearsal, only where the app was handed one. */
export function HomeBoxHandoverScreen({ route }: ScreenProps<'HomeBoxHandover'>) {
  return (
    <HomeBoxScope box={route.params.box}>
      <HouseholdHandoverPage
        box={route.params.box}
        {...(route.params.back !== undefined && { back: route.params.back })}
      />
    </HomeBoxScope>
  );
}

/** Climate, water and charging (Home API 2.33): rehearsal only, on simulated equipment. */
export function HomeBoxWorkflowsScreen({ route }: ScreenProps<'HomeBoxWorkflows'>) {
  const { box, kind, back } = route.params;
  return (
    <HomeBoxScope box={box}>
      <HomeWorkflowsPage
        box={box}
        {...(kind !== undefined && { kind })}
        {...(back !== undefined && { back })}
      />
    </HomeBoxScope>
  );
}

/** What Home may do with the home's energy (Home API 2.56), opened at one unit from its own card. */
export function HomeEnergySetupScreen({ route }: ScreenProps<'HomeEnergySetup'>) {
  const { box, unit, back } = route.params;
  return (
    <HomeBoxScope box={box}>
      <EnergySetupPage
        box={box}
        {...(unit !== undefined && { unit })}
        {...(back !== undefined && { back })}
      />
    </HomeBoxScope>
  );
}

/** Optional help for one light in Routines: a simulation, only where the app was handed one. */
export function HomeBoxAssistanceScreen({ route }: ScreenProps<'HomeBoxAssistance'>) {
  const { box, start, back } = route.params;
  return (
    <HomeBoxScope box={box}>
      <HouseholdAssistancePage
        box={box}
        {...(start !== undefined && { start })}
        {...(back !== undefined && { back })}
      />
    </HomeBoxScope>
  );
}

/** Migrate from Home Assistant: where the move stands, or the step, page or way of connecting the address names. */
export function HomeBoxMigrateScreen({ route, navigation }: ScreenProps<'HomeBoxMigrate'>) {
  const { box, back, step, status, manual } = route.params;
  const at: MoveGo = {
    ...(step === 'connect' || step === 'bring_in' || step === 'brought_in' ? { step } : {}),
    ...(status === true && { status: true }),
    ...(manual === true && { manual: true }),
  };
  return (
    <HomeBoxScope box={box}>
      <HomeBoxMovePage
        {...(back !== undefined && { back })}
        at={at}
        onGo={(to) => navigation.setParams({ step: to.step, status: to.status, manual: to.manual })}
      />
    </HomeBoxScope>
  );
}

/** A Home box's channels and local devices (Home API 2.25), for its owner: channel review, or local devices with `push`. */
export function HomeBoxChannelsScreen({ route, navigation }: ScreenProps<'HomeBoxChannels'>) {
  const { box, push, back } = route.params;
  return (
    <HomeBoxScope box={box}>
      <ChannelSetupPage
        push={push === true}
        {...(back !== undefined && { back })}
        onPush={(next) => navigation.setParams({ push: next })}
      />
    </HomeBoxScope>
  );
}

/** Bring in's old address: Bring in is a step of the move, so a Home box's opens the move; anywhere else, Home. */
export function HomeBringInScreen({ route, navigation }: ScreenProps<'HomeBringIn'>) {
  const box = route.params?.homeBox;
  const back = route.params?.back;
  useEffect(() => {
    if (box) navigation.replace('HomeBoxMigrate', { box, ...(back !== undefined && { back }) });
    else navigation.replace('Home');
  }, [navigation, box, back]);
  return null;
}

/**
 * The old switch-over page's address: the move takes Home Assistant's automations over, so a Home box's opens the move;
 * anywhere else, Home.
 */
export function HomeSwitchOverScreen({ route, navigation }: ScreenProps<'HomeSwitchOver'>) {
  const box = route.params?.homeBox;
  const back = route.params?.back;
  useEffect(() => {
    if (box) navigation.replace('HomeBoxMigrate', { box, ...(back !== undefined && { back }) });
    else navigation.replace('Home');
  }, [navigation, box, back]);
  return null;
}

export function HomeBoxAddScreen({ route, navigation }: ScreenProps<'HomeBoxAdd'>) {
  const { me } = useBurrowBase();
  return (
    <HomeBoxAddPage
      {...(route.params?.invite !== undefined && { invite: route.params.invite })}
      defaultName={me.name}
      onOpen={(box) => navigation.reset(homeDashboardStack(box))}
    />
  );
}

/** A Home page opened from a Home box's own pages stays inside that Home box; anywhere else it is this Whombat's. */
function inHomeBox<P extends { route: { params?: object } }>(Screen: ComponentType<P>): ComponentType<P> {
  function InHomeBox(props: P) {
    const box = (props.route.params as { homeBox?: string } | undefined)?.homeBox;
    return box ? (
      <HomeBoxScope box={box}>
        <Screen {...props} />
      </HomeBoxScope>
    ) : (
      <Screen {...props} />
    );
  }
  InHomeBox.displayName = `InHomeBox(${Screen.displayName ?? Screen.name})`;
  return InHomeBox;
}

export const HomeRoomScreen = inHomeBox(Room);
export const HomeDeviceScreen = inHomeBox(Device);
export const HomeMappingScreen = inHomeBox(Mapping);
export const HomeRuleScreen = inHomeBox(Rule);
export const HomeRuleEditScreen = inHomeBox(RuleEdit);
export const HomeSceneEditScreen = inHomeBox(SceneEdit);
