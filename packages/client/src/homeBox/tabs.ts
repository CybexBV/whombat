import { type BoxStatus, MAKERS, type Maker } from '@whombat/home-api';
import { HOME_BOX_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';

export { MAKERS, type Maker };

export const HOME_TABS = ['rooms', 'devices', 'energy', 'automations', 'compare'] as const;
export type HomeTab = (typeof HOME_TABS)[number];

/** Whether this Whombat speaks Whombat Home (session minor 104). */
export function homeBoxSpoken(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOME_BOX_MINOR);
}

/**
 * The Home place in the sidebar and phone Places: shown to everyone on the Whombat (owners and invited members alike),
 * and only while a Home box is paired on a Whombat that speaks Whombat Home.
 */
export function homePlaceShown(input: {
  protocol: ProtocolVersion | null | undefined;
  status: BoxStatus | null | undefined;
}): boolean {
  return protocolAtLeast(input.protocol, HOME_BOX_MINOR) && input.status?.paired === true;
}

/** The sidebar label for the Home place (“Home” in English, “Thuis” in Dutch). */
export function homePlaceName(locale?: string | null): string {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('nl') ? 'Thuis' : 'Home';
}
