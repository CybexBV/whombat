import { Linking } from 'react-native';
import { initialNotificationUrl } from '../push/taps';

/** The application and first navigator share one native read. A switch must never replay a launch link. */
let launch: Promise<string | null> | null = null;
let consumed = false;

export function launchNotification(): Promise<string | null> {
  if (consumed) return Promise.resolve(null);
  launch ??= initialNotificationUrl().catch(() => null);
  return launch;
}

export async function initialNavigationUrl(): Promise<string | null> {
  if (consumed) return null;
  const url = (await Linking.getInitialURL().catch(() => null)) ?? (await launchNotification());
  // Managed taps are handled above the navigator. The prior stack remains the Back destination.
  return consumed || url?.startsWith('whombat://push?') ? null : url;
}

export function navigationStarted() {
  consumed = true;
  launch = null;
}
