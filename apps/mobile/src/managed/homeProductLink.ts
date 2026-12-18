/**
 * Whombat's one way to Whombat Home (docs/decisions/product-apps.md): a plain https link to Home's
 * entry on the hosted app, `/homebox`, or one home's pages under it. Home's app owns those paths (its verified links),
 * so the phone opens Home where it is installed and the browser shows Home's web entry, with the apps' downloads,
 * where it isn't. The link only navigates: no invite, key, session or anything else that grants access goes in it.
 */
import { Linking } from 'react-native';
import { UI_ORIGINS } from './config';

/** Where in Home a link opens: its entry (to open or add a home), or one home's pages. */
export type HomeProductTarget =
  | { screen: 'add'; invite?: string }
  | { screen: 'box'; box: string; page?: 'settings' | 'people' };

/** The hosted app this build talks to (its environment's, never a hardcoded production address). */
const ORIGIN = UI_ORIGINS[0] ?? 'https://app.whombat.com';

/**
 * The https link for `target` on the hosted app: `/homebox`, or `/homebox/<box>` with its Settings or People. An
 * invite stays out of it: an invite is a secret, and Home takes it only through its own protected way in.
 */
export function homeProductUrl(target?: HomeProductTarget | null, origin: string = ORIGIN): string {
  const base = `${origin.replace(/\/+$/, '')}/homebox`;
  if (target?.screen !== 'box' || !target.box.trim()) return base;
  const box = `${base}/${encodeURIComponent(target.box)}`;
  return target.page ? `${box}/${target.page}` : box;
}

/**
 * Opens Whombat Home at `target`: the Home app where it is installed, else the browser. A phone that can open
 * neither keeps the page it shows (nothing changes in Whombat).
 */
export function openHomeProduct(target?: HomeProductTarget | null): void {
  void Linking.openURL(homeProductUrl(target)).catch(() => {});
}
