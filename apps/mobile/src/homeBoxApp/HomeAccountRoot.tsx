/**
 * The person's Account screen from Whombat Home's first screen (docs/decisions/product-apps.md). The account is the
 * person's and not a home's, so it opens with no home on the phone too: the email, Whombat Link, your passkey for the
 * homes this phone keeps, signing out and deleting the account. One page in a navigator of its own, as a home's pages
 * have theirs; Back and Android's back go to the first screen.
 */
import { DarkTheme, DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler } from 'react-native';
import { useI18n } from '../i18n';
import { mobileTranslator } from '../i18n/translate';
import { AccountScreenFrom } from '../managed/AccountScreen';
import type { RootStackParamList } from '../navigation/routes';
import { useTheme } from '../theme/theme';
import { HomeDeviceContext } from './device';
import { nativeHomeDevice } from './native';

const Stack = createNativeStackNavigator<RootStackParamList>();

export function HomeAccountRoot({ onBack }: { onBack: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  // Back names the first screen it goes to.
  const backLabel = mobileTranslator(rawLocale).t('homeEntry.title');
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const [back] = useState(() => () => onBackRef.current());
  // This phone's homes, for your passkey's card; the page opens none of them itself.
  const [device] = useState(nativeHomeDevice);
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

  // Android's back on the one page goes to the first screen. The deletion screen over it takes back first: it asks
  // for it later, and the newest listener hears it first.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => sub.remove();
  }, [back]);

  return (
    <HomeDeviceContext.Provider value={device}>
      <NavigationContainer theme={navTheme}>
        <Stack.Navigator
          screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.colors.bg } }}
        >
          <Stack.Screen name="Account">
            {() => <AccountScreenFrom back={backLabel} onBack={back} />}
          </Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>
    </HomeDeviceContext.Provider>
  );
}
