/**
 * The links that set up a device for a Whombat it doesn't know yet (AP-64): an add-a-device link from a device that's
 * already set up. It names the Whombat's identity (`p`), so the device pins it from the link, never from the directory.
 * Pasted on the phone's pairing page or either app's “Set up this device” page.
 */
import { type LocalLinkParts, localLinkFor, parseLocalLink } from '@whombat/protocol/session';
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
 * phone in and asks the Whombat it names (`phone`); and, on a Whombat with its own address, “Show QR code”'s device
 * link from the box (`device`, `enroll.link.accept`). An invitation isn't one: it joins someone else's Whombat.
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
 * pasted, or null. It never opens the text itself, only an address rebuilt from what it names: this page's own
 * add-a-device link, or a device link at the box's own address (a host under Whombat's own zone; the box's page there
 * lets the device in). A device link with only the local network's or Tailscale's way names an address this page
 * can't check, and a phone's sign-in code is for a phone: both are refused.
 */
export function computerSetupLinkTarget(text: string, uiOrigins: readonly string[]): string | null {
  const link = parsePastedSetupLink(text, uiOrigins);
  const here = uiOrigins[0];
  if (link?.kind === 'add') return here ? addDeviceLink(here, link.device, link.peerId) : null;
  if (link?.kind === 'device' && link.link.own) return localLinkFor(link.link);
  return null;
}
