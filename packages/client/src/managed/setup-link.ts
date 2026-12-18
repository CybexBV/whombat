/**
 * The links that set up a device for a Whombat it doesn't know yet (AP-64): an add-a-device link from a device that's
 * already set up. It names the Whombat's identity (`p`), so the device pins it from the link, never from the directory.
 * Pasted on the phone's pairing page or either app's “Set up this device” page.
 */
import {
  LOCAL_LINK_PATHS,
  type LocalLinkParts,
  localLinkFor,
  parseLocalLink,
} from '@whombat/protocol/session';
import { type PhoneSignInLink, parsePhoneSignInLink } from './phone-handoff';
import { addDeviceLink, parseAddDeviceLink } from './pin';

export type SetupLink = { kind: 'add'; device: string; peerId: string };

export function parseSetupLink(text: string, uiOrigins: readonly string[]): SetupLink | null {
  const add = parseAddDeviceLink(text, uiOrigins);
  return add ? { kind: 'add', ...add } : null;
}

/**
 * What the phone's “Set up this device” takes as pasted: every link Settings → Sign-in and security gives out for a
 * device of your own. “Add a computer”'s link (`add`); “Add a phone”'s QR code on the Mobile app page, which signs the
 * phone in and asks the Whombat it names (`phone`); and “Show QR code”'s device link from the box (`device`,
 * `enroll.link.accept`). An invitation isn't one: it joins someone else's Whombat.
 */
export type PastedSetupLink =
  | SetupLink
  | { kind: 'phone'; link: PhoneSignInLink }
  | { kind: 'device'; link: LocalLinkParts };

export function parsePastedSetupLink(text: string, uiOrigins: readonly string[]): PastedSetupLink | null {
  const trimmed = text.trim();
  const add = parseSetupLink(trimmed, uiOrigins);
  if (add) return add;
  const phone = parsePhoneSignInLink(trimmed, uiOrigins);
  if (phone) return { kind: 'phone', link: phone };
  const local = parseLocalLink(trimmed);
  return local?.kind === 'device' ? { kind: 'device', link: local } : null;
}

/**
 * A computer's “Set up this device” (the hosted page, `uiOrigins[0]` its own origin): the address to open for what was
 * pasted, or null. It never opens the text itself, only an address on this page rebuilt from what it names: this page's
 * own add-a-device link, or a device link as this page's `/add-device` link. The page then reaches the box by the
 * PeerId the link names, through the relay, with the link's own address and ways as fallbacks, so it works without the
 * box's own page and whatever the link names. A phone's sign-in code is for a phone: refused.
 */
export function computerSetupLinkTarget(text: string, uiOrigins: readonly string[]): string | null {
  const link = parsePastedSetupLink(text, uiOrigins);
  const here = uiOrigins[0];
  if (!here) return null;
  if (link?.kind === 'add') return addDeviceLink(here, link.device, link.peerId);
  if (link?.kind !== 'device') return null;
  try {
    const rebuilt = localLinkFor({ ...link.link, kind: 'device', own: link.link.own ?? null });
    return `${here.replace(/[/]$/, '')}${LOCAL_LINK_PATHS.device}${rebuilt.slice(rebuilt.indexOf('#'))}`;
  } catch {
    return null;
  }
}
