/**
 * The Home-only pages on the phone (docs/decisions/home.md): a person whose Home box no Whombat of theirs carries (or
 * who has no Whombat at all) adds it and uses it here. The same pages as inside a Whombat: Add a Whombat Home, the Home
 * box's Home page with its rooms, devices and automations, its Settings and People, in a navigator of their own. Each
 * opens the Home box by its own way: on the home network, or through its own Link at its own address. Back from the
 * first page goes to where they came from (Your Whombats, or the first screen).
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
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { BackHandler } from 'react-native';
import { BurrowContextsProvider } from '../data/BurrowProvider';
import { useI18n } from '../i18n';
import type { RootStackParamList } from '../navigation/routes';
import { useTheme } from '../theme/theme';
import { ToastHost } from '../ui/Toast';
import { type HomeAccount, HomeAccountContext } from './account';
import { type HomeDevice, HomeDeviceContext } from './device';
import { type HomeOnlyStart, homeOnlyBurrow, homeOnlyFirstRoute, noWhombatClient } from './homeOnly';
import {
  HomeBoxAddScreen,
  HomeBoxPeopleScreen,
  HomeBoxScreen,
  HomeBoxSettingsScreen,
  HomeBringInScreen,
  HomeDeviceScreen,
  HomeMappingScreen,
  HomeRoomScreen,
  HomeRuleScreen,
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
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } }),
  );
  const [client] = useState(noWhombatClient);
  const [navRef] = useState(() => createNavigationContainerRef<RootStackParamList>());
  const burrow = useMemo(() => homeOnlyBurrow({ name, locale: rawLocale }), [name, rawLocale]);
  const first = homeOnlyFirstRoute(start);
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
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [navRef, onBack]);

  return (
    <QueryClientProvider client={queryClient}>
      <WhombatClientProvider client={client} connect={false}>
        <BurrowContextsProvider value={burrow}>
          <HomeDeviceContext.Provider value={device}>
            <HomeAccountContext.Provider value={account}>
              <NavigationContainer ref={navRef} theme={navTheme}>
                <Stack.Navigator
                  initialRouteName={first.name}
                  screenOptions={{
                    headerShown: false,
                    contentStyle: { backgroundColor: theme.colors.bg },
                    animation: 'slide_from_right',
                  }}
                >
                  <Stack.Screen
                    name="HomeBoxAdd"
                    component={HomeBoxAddScreen}
                    {...(first.name === 'HomeBoxAdd' && first.params && { initialParams: first.params })}
                  />
                  <Stack.Screen
                    name="HomeBox"
                    component={HomeBoxScreen}
                    {...(first.name === 'HomeBox' && { initialParams: first.params })}
                  />
                  <Stack.Screen name="HomeBoxSettings" component={HomeBoxSettingsScreen} />
                  <Stack.Screen name="HomeBoxPeople" component={HomeBoxPeopleScreen} />
                  <Stack.Screen name="HomeRoom" component={HomeRoomScreen} />
                  <Stack.Screen name="HomeDevice" component={HomeDeviceScreen} />
                  <Stack.Screen name="HomeRule" component={HomeRuleScreen} />
                  <Stack.Screen name="HomeSwitchOver" component={HomeSwitchOverScreen} />
                  <Stack.Screen name="HomeBringIn" component={HomeBringInScreen} />
                  <Stack.Screen name="HomeMapping" component={HomeMappingScreen} />
                  {/* The pages' way out when nothing is under them (a Whombat's tabs, inside a Whombat). */}
                  <Stack.Screen name="Tabs">{() => <Leave onBack={onBack} />}</Stack.Screen>
                </Stack.Navigator>
                {/* What Bring in and Set up Compare say when they're done. */}
                <ToastHost />
              </NavigationContainer>
            </HomeAccountContext.Provider>
          </HomeDeviceContext.Provider>
        </BurrowContextsProvider>
      </WhombatClientProvider>
    </QueryClientProvider>
  );
}

/** Reached when a page goes back with nothing under it: the Home-only pages close. */
function Leave({ onBack }: { onBack: () => void }): ReactNode {
  useEffect(() => onBack(), [onBack]);
  return null;
}
