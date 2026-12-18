/**
 * A box's own address after its name changed (`<name>.whombat.app`; Whombat docs/decisions/own-address.md, the app's
 * docs/app/decisions/own-address.md). Names are no longer chosen or changed, but an address replaced by an earlier
 * rename works until its date: the banner at that old address, and keeping the phone's copy of the address in step.
 * Pure; the web and the phone show the same words.
 */
import { interpolate, resolveLanguage } from '@whombat/core/i18n';
import { ownAddressLabelOf } from '@whombat/protocol';
import { parseLocalLink } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { OWN_NAME_WORDS } from '../i18n/messages/ownName';
import type { OwnAddressSummary } from '../session/managed-ops';

/** The words at an old address, in a locale (English when none is given). */
export function ownNameText(locale?: string | null) {
  const w = clientTree(locale, OWN_NAME_WORDS);
  return {
    ...w,
    moved: (host: string, date: string) => interpolate(w.moved, { host, date }),
  };
}

/** “23 December”: the day an old address stops, always within the next month or so. */
export function ownAddressDay(iso: string, timeZone?: string, locale?: string | null): string {
  return new Intl.DateTimeFormat(resolveLanguage(locale) === 'nl' ? 'nl-NL' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    ...(timeZone && { timeZone }),
  }).format(new Date(iso));
}

/**
 * The banner on the box's page at its old address: where it moved and when this address stops. Null anywhere else
 * (the new address, the local network, Tailscale, the apps).
 */
export function ownAddressMovedView(
  own: Pick<OwnAddressSummary, 'host' | 'url' | 'leaving'> | null,
  pageHost: string | null,
  now: number = Date.now(),
  timeZone?: string,
  locale?: string | null,
): { host: string; url: string; text: string } | null {
  const l = own?.leaving;
  if (!own || !l || !pageHost || pageHost !== l.host || Date.parse(l.until) <= now) return null;
  return {
    host: own.host,
    url: own.url,
    text: ownNameText(locale).moved(own.host, ownAddressDay(l.until, timeZone, locale)),
  };
}

/**
 * Whether the passkeys section at the box's current address offers “Add a passkey for your new address”: the person has
 * no passkey for this address yet, but has some for the leaving one (they made them before the address changed).
 */
export function ownAddressPasskeyMoved(
  own: Pick<OwnAddressSummary, 'host' | 'leaving'>,
  passkeys: readonly { rpId?: string | undefined }[],
): boolean {
  const old = own.leaving?.host;
  if (!old) return false;
  return !passkeys.some((p) => p.rpId === own.host) && passkeys.some((p) => p.rpId === old);
}

/**
 * The address the phone keeps for a box (`KnownAppliance.ownAddress`, `https://<host>/`) once the box reported its
 * current one: the new URL when it differs from what the phone has, else null (nothing to write). A box without an own
 * address (null) changes nothing: the phone keeps the one it was let in with, which may come back.
 */
export function ownAddressToKeep(
  known: string | null | undefined,
  own: Pick<OwnAddressSummary, 'host' | 'url'> | null | undefined,
): string | null {
  if (!own || ownAddressLabelOf(own.host) === null) return null;
  const url = `https://${own.host}/`;
  return known === url ? null : url;
}

/**
 * Where “Go to the new address” goes: the device link the box made (`enroll.link.create`), which opens at its current
 * address and lets this browser in there in one step; its own page there otherwise (a link without that address, which
 * a box of this release doesn't make).
 */
export function ownAddressMoveTarget(link: string | null, own: Pick<OwnAddressSummary, 'url'>): string {
  const parsed = link ? parseLocalLink(link) : null;
  return parsed && parsed.own === own.url && link ? link : own.url;
}
