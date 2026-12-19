/**
 * Pure URL intent parsing and matching for hosted enrollment (`?open=`, `/join#…`, `/add-device#…`).
 * Kept separate from `HostedDirectEnroll.tsx` so boot routing (`ManagedRoot`, `UnifiedEntry`, `UnifiedApp`) can
 * detect handoffs and links without pulling the enrollment screen UI.
 */
import { type KnownAppliance, linkAddresses, ownAddressRoute, readLocalLink } from '@whombat/client/managed';
import type { DirectAddresses } from '@whombat/protocol/session';
import { PERSONAL_LIST } from './personalPasskey';

export type HostedOpenIntent =
  | {
      kind: 'invite' | 'device';
      /**
       * The box's own address the link names (`o`), or null: a link opens by its PeerId through the relay (the open
       * route, open-route.md) whether it names one or not.
       */
      host: string | null;
      peerId: string;
      secret: string;
      /** The link's ways to the box (`welcome.direct`'s shape); a page on `https://` keeps only the `wss://` ones. */
      direct?: DirectAddresses;
    }
  | { kind: 'open'; host: string; peerId: string }
  | { kind: 'open-need-pin'; host: string; way?: 'screen' | 'recover' };

export function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
  if (!trimmed) return null;
  return ownAddressRoute(`https://${trimmed}/`) ? trimmed : null;
}

/** An invite or device link's intent: its PeerId, secret, own address (when it names one) and ways. */
export function linkIntentOf(text: string): Extract<HostedOpenIntent, { kind: 'invite' | 'device' }> | null {
  const link = readLocalLink(text);
  if (!link) return null;
  return {
    kind: link.kind,
    host: normalizeHost(link.own),
    peerId: link.appliance,
    secret: link.secret,
    ...(link.routes.length > 0 && { direct: linkAddresses(link.routes) }),
  };
}

/** Parses an invite link, device link, or `/?open=<host>#peer=<peerId>` handoff URL for hosted enrollment. */
export function parseHostedOpenIntent(
  pathname: string,
  search: string,
  hash: string,
): HostedOpenIntent | null {
  // 1. Invite or device link in path + fragment (`/join#…` or `/add-device#…`): opened by its PeerId (`p`), with its
  // own address (`o`) and ways as fallbacks. The hosted links the box makes land here; so does one pasted.
  const link = linkIntentOf(`https://app.whombat.com${pathname}${search}${hash}`);
  if (link) return link;
  // 2. Box handoff (`/?open=<host>#peer=<peerId>`): ignore untrusted name/device parameters and keep peer in fragment only.
  if (pathname !== '/') return null;
  const params = new URLSearchParams(search);
  const host = normalizeHost(params.get('open'));
  if (!host) return null;
  const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const rawPeer =
    hashParams.get('peer') ??
    PERSONAL_LIST.get()?.places.find((p) => normalizeHost(p.host) === host)?.appliance ??
    null;
  const peer = rawPeer?.trim() || null;
  if (!peer) return { kind: 'open-need-pin', host };
  return { kind: 'open', host, peerId: peer };
}

/**
 * Looks up an already-enrolled Whombat matching a handoff intent.
 * When the intent carries a pinned PeerId, matches strictly by PeerId so a rotated or swapped box at the
 * same hostname never opens a stale pin.
 */
export function findEnrolledForIntent(
  appliances: readonly KnownAppliance[],
  intent: HostedOpenIntent,
): KnownAppliance | null {
  if ('peerId' in intent) {
    return appliances.find((a) => a.enrolled && a.peerId === intent.peerId) ?? null;
  }
  return appliances.find((a) => a.enrolled && normalizeHost(a.ownAddress) === intent.host) ?? null;
}

/**
 * Where a link to a Whombat this browser already has goes: that Whombat's own page, in place of the link's address.
 * A link's path (`/join`, `/add-device`) is no page inside a Whombat, and its fragment holds a secret this browser no
 * longer needs. Null while there is no such Whombat, or the address is the start page already (`/?open=`).
 */
export function knownLinkTarget(path: string, matched: KnownAppliance | null): string | null {
  if (!matched || path === '/') return null;
  return `/?box=${encodeURIComponent(matched.device)}`;
}
