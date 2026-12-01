/**
 * Where a link pasted on Set up this device goes (`parsePastedSetupLink`): “Add a computer”'s link to the pairing
 * (`link`), the Phone app page's code to the phone sign-in (`phone`), and “Show QR code”'s device link to the join a
 * phone does from the first screen's “Add this phone with a link” (`community`, `enroll.link.accept`). Pure.
 */
import type { PastedSetupLink, PhoneSignInLink, SetupLink } from '@whombat/client/managed';
import type { CommunityRoute } from './CommunityApp';

export type SetupLinkStep =
  | { to: 'link'; link: SetupLink }
  | { to: 'phone'; link: PhoneSignInLink }
  | { to: 'community'; start: Extract<CommunityRoute, { name: 'link' }> };

export function setupLinkStep(link: PastedSetupLink): SetupLinkStep {
  switch (link.kind) {
    case 'add':
      return { to: 'link', link };
    case 'phone':
      return { to: 'phone', link: link.link };
    case 'device':
      return { to: 'community', start: { name: 'link', link: link.link } };
  }
}
