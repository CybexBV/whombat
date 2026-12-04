/**
 * Where a house automation runs, in words (`Automation.house`): on the house's own service, which keeps it going while
 * Whombat restarts, or in Whombat when it needs something only Whombat has. The Automations list's row and the
 * automation's page on web and phone read these. Pure: words only, in the locale given (English without one).
 */
import type { AutomationHouseState, HouseAutomationRunnerKind } from '../domain/automation-house.js';
import type { HousePlacementReasonCode } from '../house/automations/placement.js';
import { type CoreMessageKey, coreTranslator } from '../i18n/catalog.js';

const PLACE: Record<HouseAutomationRunnerKind, CoreMessageKey> = {
  house: 'houseAutomation.place.house',
  server: 'houseAutomation.place.server',
};

const REASON: Record<HousePlacementReasonCode, CoreMessageKey> = {
  all_native: 'houseAutomation.reason.all_native',
  uses_bridge: 'houseAutomation.reason.uses_bridge',
  uses_victron: 'houseAutomation.reason.uses_victron',
  uses_protect: 'houseAutomation.reason.uses_protect',
  uses_server_device: 'houseAutomation.reason.uses_server_device',
  uses_server_feature: 'houseAutomation.reason.uses_server_feature',
  needs_dusty: 'houseAutomation.reason.needs_dusty',
  needs_mail: 'houseAutomation.reason.needs_mail',
  needs_approval: 'houseAutomation.reason.needs_approval',
  house_service_unavailable: 'houseAutomation.reason.house_service_unavailable',
};

const isReason = (code: string): code is HousePlacementReasonCode => Object.hasOwn(REASON, code);

export interface HouseAutomationWhere {
  /** “In the house” or “In Whombat”: where it runs now; while off or a draft, where it would run. */
  place: string;
  /**
   * What is under way: “Turning off…”, “Moving to the house…”, “Moving to Whombat…”, “Waiting for the house…”; null
   * once settled.
   */
  state: string | null;
  /** Why it runs there, one short sentence from the first reason placement gave; null when none is known. */
  reason: string | null;
  /**
   * What its row on the list adds after On or Off: the place, then what is under way. Empty while it is off or a
   * draft, so those rows read like every other off or draft row.
   */
  row: string[];
}

/** Where it runs now: the side it is leaving while it moves, the owner while it turns off, else where it would run. */
function placeOf(house: AutomationHouseState): HouseAutomationRunnerKind {
  switch (house.state) {
    case 'running_in_house':
      return 'house';
    case 'running_in_server':
      return 'server';
    case 'moving_to_house':
      return house.owner ?? 'server';
    case 'moving_to_server':
      return house.owner ?? 'house';
    case 'turning_off':
      return house.owner ?? house.targetRunner;
    default:
      return house.targetRunner;
  }
}

/**
 * Where a house automation runs, what is under way and why, in `locale`. `agent` names the assistant in the reason for
 * one that asks it (“It asks Dusty, so Whombat runs it.”); without it the words say “the assistant”.
 */
export function houseAutomationWhere(
  house: AutomationHouseState,
  locale?: string | null,
  agent?: string | null,
): HouseAutomationWhere {
  const tr = coreTranslator(locale);
  const place = tr.t(PLACE[placeOf(house)]);
  // The house runs an older revision until it confirms the newest one (it was away, or is still taking it).
  const waiting = house.state === 'running_in_house' && (house.houseAckRevision ?? 0) < house.revision;
  const state =
    house.state === 'turning_off' || house.state === 'moving_to_house' || house.state === 'moving_to_server'
      ? tr.t(`houseAutomation.state.${house.state}`)
      : waiting
        ? tr.t('houseAutomation.state.waiting_for_house')
        : null;
  const code = house.placementReasons.find(isReason);
  const reason = code
    ? tr.t(REASON[code], { agent: agent?.trim() || tr.t('houseAutomation.theAssistant') })
    : null;
  const listed = house.state !== 'off' && house.state !== 'draft';
  return { place, state, reason, row: listed ? [place, ...(state ? [state] : [])] : [] };
}

/** The page's headings for a house automation: where it runs, and What Whombat watches for all of them. */
export function houseAutomationWords(locale?: string | null) {
  const tr = coreTranslator(locale);
  return {
    whereTitle: tr.t('houseAutomation.where.title'),
    watchTitle: tr.t('houseAutomation.watch.title'),
    watchNote: tr.t('houseAutomation.watch.note'),
  };
}
