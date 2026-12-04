/**
 * House for the household, shared by web and phone: the owner's People rows in House settings (each member's
 * permissions in a line, switching one on or off the way the box stores them, the tiles their For you starts with)
 * and what a member's own House page says. Pure; the words are `HOUSE_MEMBERS_WORDS`.
 */
import type {
  ChannelPerson,
  HouseMemberPermissions,
  HouseOverview,
  HousePermission,
  HouseSettingsDeviceItem,
  HouseTileRef,
} from '@whombat/core';
import { EMPTY_HOUSE_PERMISSIONS, HOUSE_FOR_YOU_MAX } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { HOUSE_MEMBERS_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { HOUSE_MEMBERS_WORDS } from '../i18n/messages/houseMembers';
import { type HouseForYouOption, houseForYouOptions, houseTileRefKey } from './sheet';

/** The members' House words in `locale` (English when none is given). */
export function houseMembersWords(locale?: string | null) {
  return clientTree(locale, HOUSE_MEMBERS_WORDS);
}

/** The permissions in the order the screens list them. */
export const HOUSE_PERMISSION_ORDER: readonly HousePermission[] = [
  'see',
  'use',
  'doors',
  'cameras',
  'alerts',
  'technical',
];

/** Whether the box can set members' House permissions (session minor 46). */
export function houseMembersAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_MEMBERS_MINOR);
}

/** A member's row in House settings: “See · Use · Doors · Alerts”, or that they don't see House. */
export function formatHouseMemberPermissions(
  permissions: HouseMemberPermissions,
  locale?: string | null,
): string {
  const w = houseMembersWords(locale);
  if (!permissions.see) return w.noHouse;
  return HOUSE_PERMISSION_ORDER.filter((p) => permissions[p])
    .map((p) => w.short[p])
    .join(' · ');
}

/**
 * Switches one permission the way the box stores it: every permission needs `see`, so turning `see` off turns all off
 * and turning another one on turns `see` on too.
 */
export function setHouseMemberPermission(
  permissions: HouseMemberPermissions,
  permission: HousePermission,
  on: boolean,
): HouseMemberPermissions {
  if (permission === 'see') return on ? { ...permissions, see: true } : { ...EMPTY_HOUSE_PERMISSIONS };
  return { ...permissions, [permission]: on, ...(on ? { see: true } : {}) };
}

/** Whether two permission sets say the same. */
export function sameHouseMemberPermissions(a: HouseMemberPermissions, b: HouseMemberPermissions): boolean {
  return HOUSE_PERMISSION_ORDER.every((p) => a[p] === b[p]);
}

/** A tile a member's For you starts with, named for the owner's list. */
export interface HouseStartTile {
  key: string;
  ref: HouseTileRef;
  /** The room, device or door's own name; null for Technical (the app names it) or a device not loaded yet. */
  name: string | null;
  kind: HouseForYouOption['kind'] | 'scene' | 'device';
  where: string | null;
}

type OverviewParts = Pick<HouseOverview, 'groups' | 'doors' | 'technical'>;
type DeviceParts = Pick<
  HouseSettingsDeviceItem,
  'id' | 'name' | 'placement' | 'roomId' | 'hidden' | 'gone' | 'primaryKinds'
>;

/** Names the tiles a member's For you starts with from the owner's overview and the devices loaded so far. */
export function houseStartTiles(
  refs: readonly HouseTileRef[],
  overview: OverviewParts,
  devices: readonly DeviceParts[],
): HouseStartTile[] {
  const options = houseForYouOptions({ ...overview, forYou: [] }, devices);
  const byKey = new Map(options.map((o) => [o.key, o]));
  return refs.map((ref) => {
    const key = houseTileRefKey(ref);
    const known = byKey.get(key);
    if (known) return { key, ref, name: known.name, kind: known.kind, where: known.where };
    return {
      key,
      ref,
      name: null,
      kind: ref.kind === 'scene' ? 'scene' : ref.kind === 'device' ? 'device' : ref.kind,
      where: null,
    };
  });
}

/** What the owner can add to a member's starting For you: what “Add to For you” offers, less what is picked. */
export function houseStartOptions(
  picked: readonly HouseTileRef[],
  overview: OverviewParts,
  devices: readonly DeviceParts[],
  search?: { query?: string; technicalNames?: readonly string[] },
): HouseForYouOption[] {
  const taken = new Set(picked.map(houseTileRefKey));
  return houseForYouOptions({ ...overview, forYou: [] }, devices, search).filter((o) => !taken.has(o.key));
}

/** Adds a tile to a member's starting For you, at most eight and each once. */
export function addHouseStartTile(picked: readonly HouseTileRef[], ref: HouseTileRef): HouseTileRef[] {
  if (picked.length >= HOUSE_FOR_YOU_MAX) return [...picked];
  const key = houseTileRefKey(ref);
  return picked.some((r) => houseTileRefKey(r) === key) ? [...picked] : [...picked, ref];
}

/** The owner's short name among the channels' people, for a member's page (“Sam picked these for you”). */
export function houseOwnerName(
  people: readonly Pick<ChannelPerson, 'role' | 'shortName'>[] | undefined,
): string | null {
  return people?.find((p) => p.role === 'owner')?.shortName ?? null;
}

/** What a member's For you says under its tiles. */
export function houseMemberForYouHint(owner: string | null, locale?: string | null): string {
  const w = houseMembersWords(locale).page;
  return owner ? interpolate(w.picked, { owner }) : w.pickedNoOwner;
}

/** What a member's House page says when the owner hasn't shared House with them. */
export function houseMemberNotShared(owner: string | null, locale?: string | null): string {
  const w = houseMembersWords(locale).page;
  return owner ? interpolate(w.notShared, { owner }) : w.notSharedNoOwner;
}
