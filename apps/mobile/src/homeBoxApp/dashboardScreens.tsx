/**
 * A Home box's dashboard screens (Home API 2.14), each inside its Home box's scope: Manage dashboards, one dashboard,
 * its editor and Bring in from Home Assistant. A Home box below 2.14 has none of them: they go back.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { type ReactNode, useEffect } from 'react';
import type { RootStackParamList } from '../navigation/routes';
import { DashboardScreen, useDashboardsHere } from '../screens/homeBox/dashboards/DashboardScreen';
import { DashboardEditPage } from '../screens/homeBox/dashboards/EditScreen';
import { DashboardsBringInPage, DashboardsManagePage } from '../screens/homeBox/dashboards/ManageScreen';
import { Screen } from '../ui/headers';
import { useHomeBoxScope } from './here';
import { HomeBoxScope } from './scope';

type ScreenProps<N extends keyof RootStackParamList> = NativeStackScreenProps<RootStackParamList, N>;
type Nav = ScreenProps<'HomeBox'>['navigation'];

/** The page once the Home box has said it speaks dashboards; back where it doesn't. */
function WithDashboards({
  navigation,
  children,
}: {
  navigation: Nav;
  children: (here: NonNullable<ReturnType<typeof useDashboardsHere>>) => ReactNode;
}) {
  const here = useDashboardsHere();
  return here ? children(here) : <NotHere navigation={navigation} />;
}

function NotHere({ navigation }: { navigation: Nav }) {
  const scope = useHomeBoxScope();
  const open = scope?.state.phase === 'open';
  useEffect(() => {
    // Only once the session is open does the Home box say which calls it speaks.
    if (open && navigation.canGoBack()) navigation.goBack();
  }, [open, navigation]);
  return <Screen>{null}</Screen>;
}

export function HomeBoxDashboardsScreen({ route, navigation }: ScreenProps<'HomeBoxDashboards'>) {
  const nav = navigation as unknown as Nav;
  return (
    <HomeBoxScope box={route.params.box}>
      <WithDashboards navigation={nav}>
        {(here) => <DashboardsManagePage here={here} navigation={nav} back={route.params.back} />}
      </WithDashboards>
    </HomeBoxScope>
  );
}

export function HomeBoxDashboardScreen({ route, navigation }: ScreenProps<'HomeBoxDashboard'>) {
  const nav = navigation as unknown as Nav;
  const { box, dashboard, page, back } = route.params;
  return (
    <HomeBoxScope box={box}>
      <WithDashboards navigation={nav}>
        {(here) => (
          <DashboardScreen
            here={here}
            id={dashboard}
            pageKey={page ?? null}
            asStart={false}
            navigation={nav}
            {...(back !== undefined && { back })}
          />
        )}
      </WithDashboards>
    </HomeBoxScope>
  );
}

export function HomeBoxDashboardEditScreen({ route, navigation }: ScreenProps<'HomeBoxDashboardEdit'>) {
  const nav = navigation as unknown as Nav;
  const { box, dashboard, page } = route.params;
  return (
    <HomeBoxScope box={box}>
      <WithDashboards navigation={nav}>
        {(here) => <DashboardEditPage here={here} id={dashboard} pageKey={page ?? null} navigation={nav} />}
      </WithDashboards>
    </HomeBoxScope>
  );
}

export function HomeBoxDashboardBringInScreen({ route, navigation }: ScreenProps<'HomeBoxDashboardBringIn'>) {
  const nav = navigation as unknown as Nav;
  return (
    <HomeBoxScope box={route.params.box}>
      <WithDashboards navigation={nav}>
        {(here) => <DashboardsBringInPage here={here} navigation={nav} back={route.params.back} />}
      </WithDashboards>
    </HomeBoxScope>
  );
}
