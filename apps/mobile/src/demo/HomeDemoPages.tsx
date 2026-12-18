/**
 * The demo homes' pages in Whombat Home's demo build: the same pages, in the same order, as a home's own pages on a
 * phone (`homeBoxApp/HomeOnlyRoot.tsx`), over the demo phone's made-up homes. What the real navigator does with the
 * phone itself stays out: it reads no notification in the shade and sets no app icon count, opens no account page and
 * notes no home used last. The website's hand-offs (asking private Chat, finding Home Assistant through a Whombat) have
 * no website here, so those buttons don't show; the demo's own Whombat answers the move from Home Assistant.
 */
import {
  createNavigationContainerRef,
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler } from 'react-native';
import { BurrowContextsProvider } from '../data/BurrowProvider';
import {
  HomeBoxDashboardEditScreen,
  HomeBoxDashboardScreen,
  HomeBoxDashboardsScreen,
} from '../homeBoxApp/dashboardScreens';
import { type HomeDevice, HomeDeviceContext } from '../homeBoxApp/device';
import { HomeLanguageProvider } from '../homeBoxApp/homeLanguage';
import { type HomeOnlyStart, homeOnlyBurrow, homeOnlyRoutes } from '../homeBoxApp/homeOnly';
import { HomeChatHost, HomeWebHostProvider } from '../homeBoxApp/questionHost';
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
} from '../homeBoxApp/screens';
import { useI18n } from '../i18n';
import type { RootStackParamList } from '../navigation/routes';
import { useTheme } from '../theme/theme';
import { ToastHost } from '../ui/Toast';

const Stack = createNativeStackNavigator<RootStackParamList>();

/** No website: the pages offer no hand-off to it, so the demo never opens the browser on a real Whombat page. */
const NO_WEBSITE = { origin: null };

export function HomeDemoPages({
  start,
  device,
  name,
  onBack,
}: {
  start: HomeOnlyStart;
  /** The demo phone: its made-up homes, its memory-only list and key. */
  device: HomeDevice;
  /** The name the person gives a home when they join one. */
  name: string;
  /** Leaves the home's pages, for the demo's first screen. */
  onBack: () => void;
}) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const [leave] = useState(() => () => onBackRef.current());
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } }),
  );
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

  return (
    <HomeChatHost>
      <HomeWebHostProvider value={NO_WEBSITE}>
        <HomeLanguageProvider>
          <QueryClientProvider client={queryClient}>
            <BurrowContextsProvider value={burrow}>
              <HomeDeviceContext.Provider value={device}>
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
                    <Stack.Screen name="HomeBoxDashboards" component={HomeBoxDashboardsScreen} />
                    <Stack.Screen name="HomeBoxDashboard" component={HomeBoxDashboardScreen} />
                    <Stack.Screen name="HomeBoxDashboardEdit" component={HomeBoxDashboardEditScreen} />
                    {/* The pages' way out when a page goes to the tabs, which the Home app hasn't got. */}
                    <Stack.Screen name="Tabs">{() => <Leave onBack={leave} />}</Stack.Screen>
                  </Stack.Navigator>
                  {/* What Bring in and Set up Compare say when they're done. */}
                  <ToastHost />
                </NavigationContainer>
              </HomeDeviceContext.Provider>
            </BurrowContextsProvider>
          </QueryClientProvider>
        </HomeLanguageProvider>
      </HomeWebHostProvider>
    </HomeChatHost>
  );
}

/** Reached when a page goes back with nothing under it: the demo's pages close. */
function Leave({ onBack }: { onBack: () => void }): ReactNode {
  useEffect(() => onBack(), [onBack]);
  return null;
}
