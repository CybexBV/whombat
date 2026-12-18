/**
 * Whombat mobile: both phone apps, Whombat and Whombat Home, from one project (docs/decisions/product-apps.md).
 * Providers from the outside in: safe area, theme (system light/dark until the user picks one), fonts, then the app
 * the build is for. Whombat is the managed app (cloud sign-in, Whombats over end-to-end sessions) — or, in a demo build
 * (`EXPO_PUBLIC_WHOMBAT_MODE=fixtures`), the demo world on an in-memory box (hermes-engine-app.md AP-5370); Whombat Home
 * is `HomeProductApp`. Android's launch screen stays until the first screen is drawn (one-layout-android.md AP-2643):
 * the placeholders on the way are `StartHold`s.
 */
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ProductStart } from './boot/start';
import { sweepUploadCopies } from './data/uploadCopies';
import { noteEndingsAfterFirstFrame } from './errors/nativeErrorNotes';
import { MobileI18nProvider } from './i18n/mobileProvider';
import { sharedFiles } from './lib/sharedCache';
import { secureStore } from './lib/storage';
import { PageBoundary } from './navigation/PageBoundary';
import { useAppFonts } from './theme/fonts';
import { ThemeProvider, useTheme } from './theme/theme';
import { LAUNCH, StartHold, useLaunchSettle } from './ui/StartHold';
import { AppFrame } from './ui/screenShape';

LAUNCH.start();

// Builds made with EXPO_PUBLIC_WHOMBAT_HARNESS_URL (never a shipped build) run the on-device secure-session
// harness instead of the app (AP-25).
const HARNESS_URL = process.env.EXPO_PUBLIC_WHOMBAT_HARNESS_URL;
const Harness = process.env.EXPO_PUBLIC_WHOMBAT_HARNESS_URL
  ? (require('./managed/DeviceHarness') as typeof import('./managed/DeviceHarness')).DeviceHarness
  : null;
// The app this build is for, and nothing of the other one. The product is fixed when the app is built
// (`src/product.ts`): Expo writes it into this condition, so a release bundle holds only its own app's start. What the
// first screen needs starts loading now, while the fonts load (AP-920).
const product: ProductStart | null = Harness
  ? null
  : process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home'
    ? (require('./boot/home') as typeof import('./boot/home')).startHome()
    : (require('./boot/whombat') as typeof import('./boot/whombat')).startWhombat();

function Root() {
  useLaunchSettle();
  const theme = useTheme();
  const fontsReady = useAppFonts();
  // Downloaded copies of shared files go once they are a day old (BP-A21), and at sign-out.
  // Photos made smaller for an upload that an earlier run didn't finish go as well.
  useEffect(() => {
    sharedFiles.sweep().catch(() => {});
    sweepUploadCopies();
  }, []);
  // How Android says the earlier runs ended, once the first screen is drawn.
  useEffect(() => noteEndingsAfterFirstFrame(), []);
  const Body = product?.Body ?? null;
  const Beside = product?.Beside ?? null;
  // The frame keeps every screen clear of the iPhone Duo's clock and knows the window's shape (iphone-duo.md).
  return (
    <AppFrame>
      <StatusBar style={theme.dark ? 'light' : 'dark'} />
      {fontsReady && Body ? (
        // The last resort, around everything the app draws that no page's own boundary is around (the tab bar, the
        // bridges, the sign-in screens): “This page didn’t load.” with Try again, instead of the app closing.
        <>
          <PageBoundary>
            <Body />
          </PageBoundary>
          {Beside ? <Beside /> : null}
        </>
      ) : (
        <StartHold>
          <View style={{ flex: 1, backgroundColor: theme.colors.bg }} />
        </StartHold>
      )}
    </AppFrame>
  );
}

export function App() {
  if (Harness && HARNESS_URL)
    return (
      <ThemeProvider store={secureStore}>
        <Harness url={HARNESS_URL} />
      </ThemeProvider>
    );
  // Swipes and drags run on the display thread (react-native-gesture-handler, docs/app/decisions/native-feel.md), and
  // so does following the keyboard: its frame is read there as it moves, also when the window changes size under it
  // (unfolding with the keyboard up). The app already draws under Android's system bars, so the provider leaves them.
  return (
    // Any touch wakes the faces' blinking; they go still after two quiet minutes.
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider statusBarTranslucent navigationBarTranslucent>
        <SafeAreaProvider>
          <ThemeProvider store={secureStore}>
            <MobileI18nProvider>
              <Root />
            </MobileI18nProvider>
          </ThemeProvider>
        </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
