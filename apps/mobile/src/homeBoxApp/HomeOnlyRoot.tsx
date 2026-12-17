/**
 * A Home box's own pages on the phone (docs/decisions/home.md): every way of opening a Home box, or adding one, comes
 * here, as a Home box works on its own and no Whombat frames it. Add a Whombat Home, the Home box's Home page with its
 * rooms, devices and automations, its dashboards, its Settings and People, in a navigator of their own. Each opens the Home box by its
 * own ways first: on the home network, or through its own Link at its own address; one of the person's Whombats is the
 * last way, when the place that opened the pages holds them (`whombats`). Back from the first page goes to where they
 * came from (a Whombat, Your Whombats, or the first screen).
 */
import {
  createNavigationContainerRef,
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WhombatClientProvider } from '@whombat/client/react';
import * as Notifications from 'expo-notifications';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler } from 'react-native';
import { BurrowContextsProvider } from '../data/BurrowProvider';
import { useI18n } from '../i18n';
import { AccountScreen } from '../managed/AccountScreen';
import { notePhoneLastBox } from '../managed/lastBox';
import type { RootStackParamList } from '../navigation/routes';
import { ElsewhereBridge, useElsewhere } from '../push/useElsewhere';
import { useTheme } from '../theme/theme';
import { ToastHost } from '../ui/Toast';
import { type HomeAccount, HomeAccountContext } from './account';
import {
  HomeBoxDashboardBringInScreen,
  HomeBoxDashboardEditScreen,
  HomeBoxDashboardScreen,
  HomeBoxDashboardsScreen,
} from './dashboardScreens';
import { type HomeDevice, HomeDeviceContext } from './device';
import { HomeLanguageProvider } from './homeLanguage';
import { type HomeOnlyStart, homeOnlyBurrow, homeOnlyRoutes, noWhombatClient } from './homeOnly';
import { HomeChatHost } from './questionHost';
import {
  HomeAlertScreen,
  HomeBoxAddScreen,
  HomeBoxAssistanceScreen,
  HomeBoxChannelsScreen,
  HomeBoxHandoverScreen,
  HomeBoxMigrateScreen,
  HomeBoxPeopleScreen,
  HomeBoxScreen,
  HomeBoxSettingsScreen,
  HomeBoxWorkflowsScreen,
  HomeBringInScreen,
  HomeDeviceScreen,
  HomeMappingScreen,
  HomeRoomScreen,
  HomeRuleEditScreen,
  HomeRuleScreen,
  HomeSceneEditScreen,
  HomeSwitchOverScreen,
} from './screens';

const Stack = createNativeStackNavigator<RootStackParamList>();

export function HomeOnlyRoot({
  start,
  device,
  account,
  name,
  onBack,
}: {
  start: HomeOnlyStart;
  /** This phone's key for Home and its own list of Home boxes. */
  device: HomeDevice;
  /** The person's Whombat account, to add a Home box's own Link to it; null on a phone with no account. */
  account: HomeAccount | null;
  /** The person's name, the one they give a Home box when they join. */
  name: string;
  /** Leaves the Home-only pages. */
  onBack: () => void;
}) {
  // Leaving the home's pages: the next start is the Whombat used last, or the list.
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const [leave] = useState(() => () => {
    notePhoneLastBox(null);
    onBackRef.current();
  });
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } }),
  );
  const [client] = useState(noWhombatClient);
  const [navRef] = useState(() => createNavigationContainerRef<RootStackParamList>());
  const burrow = useMemo(() => homeOnlyBurrow({ name, locale: rawLocale }), [name, rawLocale]);
  const [initialState] = useState(() => {
    const routes = homeOnlyRoutes(start);
    return { index: routes.length - 1, routes };
  });
  const navTheme = useMemo(() => {
    const base = theme.dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      dark: theme.dark,
      colors: {
        ...base.colors,
        primary: theme.colors.brand,
        background: theme.colors.bg,
        card: theme.colors.bg,
        text: theme.colors.ink,
        border: theme.colors.line,
        notification: theme.colors.btn,
      },
    };
  }, [theme]);

  // Android's back on the first page leaves; on any other page the navigator goes back itself.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (navRef.isReady() && navRef.canGoBack()) return false;
      leave();
      return true;
    });
    return () => sub.remove();
  }, [navRef, leave]);

  // The pages have their own client and language. Only the private Chat picker can reach open Whombats.
  return (
    <HomeChatHost>
      <HomeLanguageProvider>
        <QueryClientProvider client={queryClient}>
          <WhombatClientProvider client={client} connect={false}>
            <BurrowContextsProvider value={burrow}>
              <HomeDeviceContext.Provider value={device}>
                {/* No Whombat's tabs are under these pages: the shade is read and the app icon counted here. */}
                <ElsewhereBridge />
                <IconBadge />
                <HomeAccountContext.Provider value={account}>
                  <NavigationContainer ref={navRef} theme={navTheme} initialState={initialState}>
                    <Stack.Navigator
                      screenOptions={{
                        headerShown: false,
                        contentStyle: { backgroundColor: theme.colors.bg },
                        animation: 'slide_from_right',
                      }}
                    >
                      <Stack.Screen name="HomeBoxAdd" component={HomeBoxAddScreen} />
                      <Stack.Screen name="HomeBox" component={HomeBoxScreen} />
                      <Stack.Screen name="HomeBoxSettings" component={HomeBoxSettingsScreen} />
                      <Stack.Screen name="HomeAlert" component={HomeAlertScreen} />
                      <Stack.Screen name="HomeBoxPeople" component={HomeBoxPeopleScreen} />
                      <Stack.Screen name="HomeBoxHandover" component={HomeBoxHandoverScreen} />
                      <Stack.Screen name="HomeBoxWorkflows" component={HomeBoxWorkflowsScreen} />
                      <Stack.Screen name="HomeBoxAssistance" component={HomeBoxAssistanceScreen} />
                      <Stack.Screen name="Account" component={AccountScreen} />
                      <Stack.Screen name="HomeBoxMigrate" component={HomeBoxMigrateScreen} />
                      <Stack.Screen name="HomeBoxChannels" component={HomeBoxChannelsScreen} />
                      <Stack.Screen name="HomeRoom" component={HomeRoomScreen} />
                      <Stack.Screen name="HomeDevice" component={HomeDeviceScreen} />
                      <Stack.Screen name="HomeRule" component={HomeRuleScreen} />
                      <Stack.Screen name="HomeRuleEdit" component={HomeRuleEditScreen} />
                      <Stack.Screen name="HomeSceneEdit" component={HomeSceneEditScreen} />
                      <Stack.Screen name="HomeSwitchOver" component={HomeSwitchOverScreen} />
                      <Stack.Screen name="HomeBringIn" component={HomeBringInScreen} />
                      <Stack.Screen name="HomeMapping" component={HomeMappingScreen} />
                      {/* A Home box's dashboards (Home API 2.14): Manage, one dashboard, its editor and Bring in. */}
                      <Stack.Screen name="HomeBoxDashboards" component={HomeBoxDashboardsScreen} />
                      <Stack.Screen name="HomeBoxDashboard" component={HomeBoxDashboardScreen} />
                      <Stack.Screen name="HomeBoxDashboardEdit" component={HomeBoxDashboardEditScreen} />
                      <Stack.Screen
                        name="HomeBoxDashboardBringIn"
                        component={HomeBoxDashboardBringInScreen}
                      />
                      {/* The pages' way out when nothing is under them (a Whombat's tabs, inside a Whombat). */}
                      <Stack.Screen name="Tabs">{() => <Leave onBack={leave} />}</Stack.Screen>
                    </Stack.Navigator>
                    {/* What Bring in and Set up Compare say when they're done. */}
                    <ToastHost />
                  </NavigationContainer>
                </HomeAccountContext.Provider>
              </HomeDeviceContext.Provider>
            </BurrowContextsProvider>
          </WhombatClientProvider>
        </QueryClientProvider>
      </HomeLanguageProvider>
    </HomeChatHost>
  );
}

/**
 * The app icon counts what waits on every box (docs/decisions/multi-box.md): with no Whombat open, that is every
 * notification a box sent that is still in the shade, this home's own included.
 */
function IconBadge(): null {
  const { total } = useElsewhere(null);
  useEffect(() => {
    Notifications.setBadgeCountAsync(total).catch(() => {});
  }, [total]);
  return null;
}

/** Reached when a page goes back with nothing under it: the Home-only pages close. */
function Leave({ onBack }: { onBack: () => void }): ReactNode {
  useEffect(() => onBack(), [onBack]);
  return null;
}
