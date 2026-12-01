/**
 * The links that set up a device for a Whombat it doesn't know yet (AP-64): an add-a-device link from a device that's
 * already set up. It names the Whombat's identity (`p`), so the device pins it from the link, never from the directory.
 * Pasted on the phone's pairing page or either app's “Set up this device” page.
 */
import { type LocalLinkParts, parseLocalLink } from '@whombat/protocol/session';
import { type PhoneSignInLink, parsePhoneSignInLink } from './phone-handoff';
import { parseAddDeviceLink } from './pin';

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
 * A computer's “Set up this device”: the link to open, or null. It opens like any link to its page: an add-a-device
 * link here, a device link on the Whombat's own page. A phone's sign-in code is for a phone.
 */
export function computerSetupLinkTarget(text: string, uiOrigins: readonly string[]): string | null {
  const link = parsePastedSetupLink(text, uiOrigins);
  return link && link.kind !== 'phone' ? text.trim() : null;
}
