import { Linking } from 'react-native';
import { initialNotificationUrl } from '../push/taps';
import { parsePushTapUrl } from './pushTapUrl';

let launch: Promise<string | null> | null = null;
let consumed = false;

/** The managed app reads Android's one-use tray extras here before mounting its first navigator. */
export async function launchUrl(readTrayTap?: () => string | null): Promise<string | null> {
  if (consumed) return null;
  if (!launch) {
    // Read and clear the iOS response even when an explicit link wins.
    const tap = readTrayTap?.() ?? initialNotificationUrl().catch(() => null);
    launch = Linking.getInitialURL()
      .catch(() => null)
      .then((link) => link ?? tap);
  }
  const url = await launch;
  return consumed ? null : url;
}

/** A normal launch starts on Chat. A switch or a managed notification needs the saved tab for Back. */
export async function initialNavigation() {
  const url = await launchUrl();
  if (consumed) return { url: null, restoreTab: true };
  // Only the managed app routes a push. A malformed tap opens nothing.
  if (url?.startsWith('whombat://push?')) return { url: null, restoreTab: !!parsePushTapUrl(url) };
  return { url, restoreTab: false };
}

export async function initialNavigationUrl(): Promise<string | null> {
  return (await initialNavigation()).url;
}

export function navigationStarted() {
  consumed = true;
  launch = null;
}
