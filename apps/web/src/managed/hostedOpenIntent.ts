/**
 * Pure URL intent parsing and matching for hosted direct-door enrollment (`?open=`, `/invite#…`, `/add-device#…`).
 * Kept separate from `HostedDirectEnroll.tsx` so boot routing (`ManagedRoot`, `UnifiedEntry`, `UnifiedApp`) can
 * detect direct-door handoffs without pulling the enrollment screen UI.
 */
import { type KnownAppliance, ownAddressRoute, readLocalLink } from '@whombat/client/managed';
import { PERSONAL_LIST } from './personalPasskey';

export type HostedOpenIntent =
  | { kind: 'invite' | 'device'; host: string; peerId: string; secret: string }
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

/** Parses an invite link, device link, or `/?open=<host>#peer=<peerId>` handoff URL for hosted direct-door enrollment. */
export function parseHostedOpenIntent(
  pathname: string,
  search: string,
  hash: string,
): HostedOpenIntent | null {
  // 1. Invite or device link in path + fragment (`/invite#…` or `/add-device#…`).
  const link = readLocalLink(`https://app.whombat.com${pathname}${search}${hash}`);
  if (link) {
    const host = normalizeHost(link.own);
    if (host) {
      return {
        kind: link.kind,
        host,
        peerId: link.appliance,
        secret: link.secret,
      };
    }
  }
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
