/**
 * Pure client helpers for House settings → Energy meters (`house.energy.picks*`, session minor
 * `HOUSE_ENERGY_PICKS_MINOR`), shared by web and phone.
 */
import {
  allEnergyPickIds,
  energyPickRoleOf,
  HOUSE_ENERGY_ROLES,
  type HouseEnergyCandidate,
  type HouseEnergyCandidatesFilter,
  type HouseEnergyPicks,
  type HouseEnergyPicksSource,
  type HouseEnergyRole,
  sameHouseEnergyPicks,
  setEnergyPickRole,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { HOUSE_ENERGY_PICKS_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { HOUSE_ENERGY_PICKS_WORDS } from '../i18n/messages/houseEnergyPicks';

export { HOUSE_ENERGY_ROLES, sameHouseEnergyPicks, setEnergyPickRole };

export const HOUSE_ENERGY_CANDIDATE_FILTERS: readonly HouseEnergyCandidatesFilter[] = ['all', 'picked'];

/** Localized words for the Energy meters picker (`HOUSE_ENERGY_PICKS_WORDS`). */
export function houseEnergyPicksWords(locale?: string | null) {
  return clientTree(locale, HOUSE_ENERGY_PICKS_WORDS);
}

/** Whether House settings offers the Energy meters picker (owner only, box at `HOUSE_ENERGY_PICKS_MINOR`). */
export function houseEnergyPicksAvailable(input: {
  protocol: ProtocolVersion | null | undefined;
  owner: boolean;
}): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_ENERGY_PICKS_MINOR);
}

/** Total distinct capabilities currently picked across all energy roles. */
export function energyPicksCount(picks: HouseEnergyPicks): number {
  return allEnergyPickIds(picks).length;
}

/** Count of capabilities picked for one role. */
export function energyRolePickCount(picks: HouseEnergyPicks, role: HouseEnergyRole): number {
  switch (role) {
    case 'grid_in':
      return picks.gridIn.length;
    case 'grid_out':
      return picks.gridOut.length;
    case 'solar':
      return picks.solar.length;
    case 'battery_in':
      return picks.batteryIn.length;
    case 'battery_out':
      return picks.batteryOut.length;
    case 'device':
      return picks.devices.length;
  }
}

/** Toggles `capabilityId` in `role`: adds it (moving it out of any other role) or removes it when already in `role`. */
export function toggleEnergyPickInRole(
  picks: HouseEnergyPicks,
  capabilityId: string,
  role: HouseEnergyRole,
): HouseEnergyPicks {
  const current = energyPickRoleOf(picks, capabilityId);
  return setEnergyPickRole(picks, capabilityId, current === role ? null : role);
}

/** One-line summary for the Energy meters row in House settings. */
export function formatEnergyPicksRow(
  picks: HouseEnergyPicks,
  source: HouseEnergyPicksSource,
  locale?: string | null,
): string {
  const w = houseEnergyPicksWords(locale);
  const count = energyPicksCount(picks);
  if (count === 0) return w.row.none;
  return w.row[source](count);
}

/** Display title for one energy meter candidate (device and capability name without duplicating identical text). */
export function formatEnergyCandidateTitle(
  candidate: Pick<HouseEnergyCandidate, 'deviceName' | 'capName'>,
): string {
  const dev = candidate.deviceName.trim();
  const cap = candidate.capName.trim();
  if (!cap || cap.toLowerCase() === dev.toLowerCase()) return dev;
  if (cap.toLowerCase().startsWith(dev.toLowerCase())) return cap;
  return `${dev} · ${cap}`;
}

/** Secondary metadata line for one energy meter candidate inside an active role tab. */
export function formatEnergyCandidateSubtitle(
  candidate: Pick<HouseEnergyCandidate, 'roomName' | 'sourceName' | 'sourceEnabled' | 'suggestedRole'>,
  currentRole: HouseEnergyRole | null,
  activeRole: HouseEnergyRole,
  locale?: string | null,
): string {
  const w = houseEnergyPicksWords(locale);
  const parts: string[] = [];
  if (candidate.roomName) parts.push(candidate.roomName);
  if (candidate.sourceName) parts.push(candidate.sourceName);
  if (!candidate.sourceEnabled) parts.push(w.paused);
  if (currentRole && currentRole !== activeRole) {
    parts.push(interpolate(w.usedFor, { role: w.roles[currentRole].label }));
  } else if (!currentRole && candidate.suggestedRole === activeRole) {
    parts.push(w.suggestedTag);
  }
  return parts.join(' · ');
}
