/**
 * A Home box's pages in the phone's navigator (docs/decisions/home.md): its Home page (today's Home screens, inside the
 * Home box's scope), a room, a device, an automation and the switch-over, Bring in and Set up Compare opened from there
 * (each with `homeBox`, so they stay that Home box's), its settings and People, and Add a Whombat Home. Each page holds
 * the Home box's one session while it shows (`held.ts`).
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { ComponentProps, ComponentType } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import type { RootStackParamList } from '../navigation/routes';
import { HomeBringInScreen as BringIn } from '../screens/homeBox/HomeBringInScreen';
import { HomeDeviceScreen as Device } from '../screens/homeBox/HomeDeviceScreen';
import { HomeMappingScreen as Mapping } from '../screens/homeBox/HomeMappingScreen';
import { HomeRoomScreen as Room } from '../screens/homeBox/HomeRoomScreen';
import { HomeRuleScreen as Rule } from '../screens/homeBox/HomeRuleScreen';
import { HomeScreen } from '../screens/homeBox/HomeScreen';
import { HomeSwitchOverScreen as SwitchOver } from '../screens/homeBox/HomeSwitchOverScreen';
import { HomeBoxAddPage } from './AddPage';
import { HomeBoxPeoplePage } from './PeoplePage';
import { HomeBoxSettingsPage } from './SettingsPage';
import { HomeBoxScope } from './scope';

type ScreenProps<N extends keyof RootStackParamList> = NativeStackScreenProps<RootStackParamList, N>;

/** A Home box's own Home page: today's Home screens, talking to that Home box in the person's session. */
export function HomeBoxScreen(props: ScreenProps<'HomeBox'>) {
  return (
    <HomeBoxScope box={props.route.params.box}>
      <HomeScreen {...(props as unknown as ComponentProps<typeof HomeScreen>)} />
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

export function HomeBoxPeopleScreen({ route }: ScreenProps<'HomeBoxPeople'>) {
  return (
    <HomeBoxScope box={route.params.box}>
      <HomeBoxPeoplePage {...(route.params.back !== undefined && { back: route.params.back })} />
    </HomeBoxScope>
  );
}

export function HomeBoxAddScreen({ route, navigation }: ScreenProps<'HomeBoxAdd'>) {
  const { me } = useBurrowBase();
  return (
    <HomeBoxAddPage
      {...(route.params?.invite !== undefined && { invite: route.params.invite })}
      defaultName={me.name}
      onOpen={(box) => navigation.replace('HomeBox', { box })}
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
export const HomeSwitchOverScreen = inHomeBox(SwitchOver);
