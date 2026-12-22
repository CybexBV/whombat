/**
 * A Home box's own pages on the phone (docs/decisions/home.md), the Home app's whole navigator: Add a Whombat Home, a
 * Home box's Home page with its rooms, devices and automations, its dashboards, its Settings and People. Each opens the
 * Home box by its own ways: on the home network, or through its own Link at its own address. No Whombat is under these
 * pages and none is asked: they stand on the Home box's own session (`HomeBoxScope`) and a burrow of the person alone
 * for their name, the clock and the time zone. The dashboard is the root. Settings opens the list of homes.
 *
 * Whombat Home's demo build (`demo/HomeDemoRoot.tsx`) opens its made-up homes in this same navigator, on the demo's
 * device. What the navigator does with the phone itself is for the phone's own device alone: the demo's pages read no
 * notification in the shade, set no app icon count, have no account or account page, note no home used last and offer
 * no hand-off to the website.
 */
import {
  createNavigationContainerRef,
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  StackActions,
  useIsFocused,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
  HomeBoxDashboardEditScreen,
  HomeBoxDashboardScreen,
  HomeBoxDashboardsScreen,
} from './dashboardScreens';
import { type HomeDevice, HomeDeviceContext } from './device';
import { HomeNotificationScreen } from './HomeNotification';
import { HomePlace } from './HomePlace';
import { HomeLanguageProvider } from './homeLanguage';
import { type HomeOnlyStart, homeOnlyBurrow, homeStartStack } from './homeOnly';
import type { HomePhoneTap } from './notify';
import { HomeChatHost, HomeWebHostProvider } from './questionHost';
import { HomePlaces } from './scope';
import {
  HomeAlertScreen,
  HomeBoxAddScreen,
  HomeBoxAssistanceScreen,
  HomeBoxAssistantScreen,
  HomeBoxChannelsScreen,
  HomeBoxHandoverScreen,
  HomeBoxMigrateScreen,
  HomeBoxPeopleScreen,
  HomeBoxScreen,
  HomeBoxSettingsScreen,
  HomeBoxWorkflowsScreen,
  HomeBringInScreen,
  HomeDeviceScreen,
  HomeEnergySetupScreen,
  HomeMappingScreen,
  HomeRoomScreen,
  HomeRuleEditScreen,
  HomeRuleScreen,
  HomeSceneEditScreen,
  HomeSwitchOverScreen,
} from './screens';

const Stack = createNativeStackNavigator<RootStackParamList>();

/** No website for the demo's made-up homes: their pages offer no hand-off, so no browser opens a Whombat page. */
const NO_WEBSITE = { origin: null };

export function HomeOnlyRoot({
  start,
  notification,
  resume = true,
  onTaken,
  device,
  account,
  name,
  onBack,
}: {
  start: HomeOnlyStart;
  notification?: HomePhoneTap | null;
  resume?: boolean;
  onTaken?: () => void;
  /** This phone's key for Home and its own list of Home boxes; the demo's made-up ones in the demo build. */
  device: HomeDevice;
  /** The person's Whombat account, to add a Home box's own Link to it; null on a phone signed in to none (the demo). */
  account: HomeAccount | null;
  /** The person's name, the one they give a Home box when they join. */
  name: string;
  /** Leaves the home's pages, for the Home app's first screen. */
  onBack: () => void;
}) {
  // The phone's own device, never the demo's: only it reaches the shade, the icon, the account and the home used last.
  const onPhone = !device.demo;
  const latest = useRef({ onBack, onPhone });
  latest.current = { onBack, onPhone };
  // Leaving the home's pages: the next start is the Home app's first screen.
  const [leave] = useState(() => () => {
    if (latest.current.onPhone) notePhoneLastBox(null);
    latest.current.onBack();
  });
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } }),
  );
  const [navRef] = useState(() => createNavigationContainerRef<RootStackParamList>());
  const [ready, setReady] = useState(false);
  const [firstTap] = useState(onPhone ? (notification ?? null) : null);
  const taken = useRef<HomePhoneTap | null>(null);
  useEffect(() => {
    if (!ready || !onPhone || !notification || notification === taken.current || !navRef.isReady()) return;
    taken.current = notification;
    if (notification !== firstTap) navRef.dispatch(StackActions.push('HomeNotification', notification));
    onTaken?.();
  }, [ready, onPhone, navRef, notification, firstTap, onTaken]);
  const burrow = useMemo(() => homeOnlyBurrow({ name, locale: rawLocale }), [name, rawLocale]);
  const [initialState] = useState(() => homeStartStack(start, onPhone && resume, firstTap));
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

  // Only a standalone invite or Add flow returns to the welcome screen. Android handles Back at the dashboard.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navRef.isReady() || navRef.canGoBack() || navRef.getCurrentRoute()?.name !== 'HomeBoxAdd')
        return false;
      leave();
      return true;
    });
    return () => sub.remove();
  }, [navRef, leave]);

  // The pages have their own query cache and language, and no Whombat client: nothing here waits for a Whombat.
  const pages = (
    <HomeChatHost>
      <HomeLanguageProvider>
        <QueryClientProvider client={queryClient}>
          <BurrowContextsProvider value={burrow}>
            <HomeDeviceContext.Provider value={device}>
              {/* No Whombat's tabs are under these pages: the shade is read and the app icon counted here. */}
              {onPhone ? (
                <>
                  <ElsewhereBridge />
                  <IconBadge />
                </>
              ) : null}
              <HomeAccountContext.Provider value={onPhone ? account : null}>
                <NavigationContainer
                  ref={navRef}
                  theme={navTheme}
                  initialState={initialState}
                  onReady={() => setReady(true)}
                >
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
                    {onPhone ? (
                      <Stack.Screen name="HomeNotification" component={HomeNotificationScreen} />
                    ) : null}
                    <Stack.Screen name="HomeAlert" component={HomeAlertScreen} />
                    <Stack.Screen name="HomeBoxPeople" component={HomeBoxPeopleScreen} />
                    <Stack.Screen name="HomeBoxAssistant" component={HomeBoxAssistantScreen} />
                    <Stack.Screen name="HomeBoxHandover" component={HomeBoxHandoverScreen} />
                    <Stack.Screen name="HomeBoxWorkflows" component={HomeBoxWorkflowsScreen} />
                    <Stack.Screen name="HomeEnergySetup" component={HomeEnergySetupScreen} />
                    <Stack.Screen name="HomeBoxAssistance" component={HomeBoxAssistanceScreen} />
                    {onPhone ? <Stack.Screen name="Account" component={AccountScreen} /> : null}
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
                    {/* A Home box's dashboards (Home API 2.14): Manage, one dashboard and its editor. */}
                    <Stack.Screen name="HomeBoxDashboards" component={HomeBoxDashboardsScreen} />
                    <Stack.Screen name="HomeBoxDashboard" component={HomeBoxDashboardScreen} />
                    <Stack.Screen name="HomeBoxDashboardEdit" component={HomeBoxDashboardEditScreen} />
                    {/* The pages' way out when a page goes to the tabs, which the Home app hasn't got. */}
                    <Stack.Screen name="Tabs">{() => <Leave onBack={leave} />}</Stack.Screen>
                  </Stack.Navigator>
                  {/* What Bring in and Set up Compare say when they're done. */}
                  <ToastHost />
                </NavigationContainer>
              </HomeAccountContext.Provider>
            </HomeDeviceContext.Provider>
          </BurrowContextsProvider>
        </QueryClientProvider>
      </HomeLanguageProvider>
    </HomeChatHost>
  );
  return onPhone ? (
    <HomePlaces.Provider value={HomePlace}>{pages}</HomePlaces.Provider>
  ) : (
    <HomeWebHostProvider value={NO_WEBSITE}>{pages}</HomeWebHostProvider>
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

/** Manage your homes, leaving a household or cancelling a standalone setup opens the welcome screen. */
function Leave({ onBack }: { onBack: () => void }): ReactNode {
  const focused = useIsFocused();
  useEffect(() => {
    if (focused) onBack();
  }, [onBack, focused]);
  return null;
}
