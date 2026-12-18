/**
 * Shared React Navigation hook and container ref used by both Whombat and Whombat Home.
 * Kept apart from `navigation/hooks.ts` so Home builds do not pull Whombat's full route parser, finance link helpers,
 * or BurrowProvider context.
 */
import { createNavigationContainerRef, type NavigationProp, useNavigation } from '@react-navigation/native';
import type { RootStackParamList, Route } from './routes';

export type AppNavigation = NavigationProp<RootStackParamList>;

/** The app's one navigation container, for what lives outside it (notification taps, the share bridge). */
export const navigationRef = createNavigationContainerRef<RootStackParamList>();

export function useAppNavigation(): AppNavigation {
  return useNavigation<AppNavigation>();
}

export function navigateTo(navigation: AppNavigation, route: Route): void {
  // The union is exhaustive over the stack's routes; TypeScript cannot pair name and params itself.
  (navigation.navigate as (name: string, params: unknown) => void)(route.name, route.params);
}
