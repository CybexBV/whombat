/**
 * A Home box's pages in the phone's navigator (docs/decisions/home.md): its Home page (today's Home screens, inside the
 * Home box's scope), a room, a device, an automation and the switch-over, Bring in and Set up Compare opened from there
 * (each with `homeBox`, so they stay that Home box's), its settings and People, its channels and local devices, the owner's Control handover, Optional
 * help for one light, the move from Home Assistant, and Add a Whombat Home. Each page holds the Home box's one session while it shows (`held.ts`).
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { ComponentProps, ComponentType } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import type { RootStackParamList } from '../navigation/routes';
import { HomeBoxStart } from '../screens/homeBox/dashboards/DashboardScreen';
import { HomeBringInScreen as BringIn } from '../screens/homeBox/HomeBringInScreen';
import { HomeDeviceScreen as Device } from '../screens/homeBox/HomeDeviceScreen';
import { HomeMappingScreen as Mapping } from '../screens/homeBox/HomeMappingScreen';
import { HomeRoomScreen as Room } from '../screens/homeBox/HomeRoomScreen';
import {
  HomeRuleEditScreen as RuleEdit,
  HomeSceneEditScreen as SceneEdit,
} from '../screens/homeBox/HomeRuleEditor';
import { HomeRuleScreen as Rule } from '../screens/homeBox/HomeRuleScreen';
import { HomeScreen } from '../screens/homeBox/HomeScreen';
import { HomeSwitchOverScreen as SwitchOver } from '../screens/homeBox/HomeSwitchOverScreen';
import { HomeWorkflowsPage } from '../screens/homeBox/HomeWorkflows';
import { HouseholdAssistancePage } from '../screens/homeBox/HouseholdAssistance';
import { HouseholdHandoverPage } from '../screens/homeBox/HouseholdHandover';
import { HomeBoxAddPage } from './AddPage';
import { HomeAlertPage } from './AlertPage';
import { ChannelSetupPage } from './ChannelSetupPage';
import { HomeBoxMigratePage } from './MigratePage';
import { HomeBoxPeoplePage } from './PeoplePage';
import { HomeBoxSettingsPage } from './SettingsPage';
import { HomeBoxScope } from './scope';

type ScreenProps<N extends keyof RootStackParamList> = NativeStackScreenProps<RootStackParamList, N>;

/** A Home box's own Home page: today's Home screens, talking to that Home box in the person's session. */
export function HomeBoxScreen(props: ScreenProps<'HomeBox'>) {
  const { tab, page } = props.route.params;
  return (
    <HomeBoxScope box={props.route.params.box}>
      {/* The person's start dashboard, when they chose one; else Home as it was. */}
      <HomeBoxStart
        navigation={props.navigation}
        tab={tab}
        page={page}
        fallback={<HomeScreen {...(props as unknown as ComponentProps<typeof HomeScreen>)} />}
      />
    </HomeBoxScope>
  );
}

export function HomeBoxSettingsScreen({ route }: ScreenProps<'HomeBoxSettings'>) {
  return (
    <HomeBoxScope box={route.params.box}>
      <HomeBoxSettingsPage {...(route.params.back !== undefined && { back: route.params.back })} />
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

/** The move from Home Assistant: where it was left, Shadow, or Take over. */
export function HomeBoxMigrateScreen({ route, navigation }: ScreenProps<'HomeBoxMigrate'>) {
  const { box, back, take, pick, sort, show } = route.params;
  return (
    <HomeBoxScope box={box}>
      <HomeBoxMigratePage
        {...(back !== undefined && { back })}
        take={take === true}
        pick={pick === true}
        sort={sort === true}
        show={show === 'starts' || show === 'status' || show === 'restart' || show === 'clear' ? show : null}
        onPicked={() => navigation.setParams({ pick: false })}
        onSort={(open) => navigation.setParams({ sort: open })}
        onShow={(next) => navigation.setParams({ show: next ?? undefined })}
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

export function HomeBoxAddScreen({ route, navigation }: ScreenProps<'HomeBoxAdd'>) {
  const { me } = useBurrowBase();
  return (
    <HomeBoxAddPage
      {...(route.params?.invite !== undefined && { invite: route.params.invite })}
      defaultName={me.name}
      onOpen={(box, migrate) => {
        navigation.replace('HomeBox', { box });
        // A Whombat of the person's reaches a Home Assistant that works: Open goes on into the move from it.
        if (migrate) navigation.push('HomeBoxMigrate', { box });
      }}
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
export const HomeBringInScreen = inHomeBox(BringIn);
export const HomeMappingScreen = inHomeBox(Mapping);
export const HomeRuleScreen = inHomeBox(Rule);
export const HomeRuleEditScreen = inHomeBox(RuleEdit);
export const HomeSceneEditScreen = inHomeBox(SceneEdit);
export const HomeSwitchOverScreen = inHomeBox(SwitchOver);
