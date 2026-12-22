/**
 * What a Home box says in the person's sealed session, into the query cache (docs/decisions/home.md). The home's own
 * messages (values, Compare, the box, the pause, rooms/devices/settings changed) patch the Home screens' reads as
 * Whombat's `homeBox.message` did; people, invites, joins and the person's own ways in make People read again; remote
 * help (2.7) makes its card read again; phone messages (2.8) read the person's devices and settings again; a room's
 * targets, light results and decisions (2.13) read the room again; media players (2.35) are read again when devices,
 * rooms or the person change, and an automation's media review when rules, scenes, devices or rooms do; the car
 * charger (2.52) is read again when its state, the household's choice or the pause changes; the buttons (2.54) when
 * devices, rooms or automations do, and what goes off with a room when devices or rooms do; a skipped
 * message or a new session reads everything again.
 */
import type { QueryClient } from '@tanstack/query-core';
import type { HomeLiveMessage, MoveAi, MoveAiLive } from '@whombat/home-api/v2';
import type { HomeLiveEvent } from '../homeBox/v2/session';
import { applyHomeBoxMessage } from '../query/homeBox';
import { QUERY_ROOT } from '../query/keys';
import { accessStateChanged } from './accessCache';
import { chargerStateChanged } from './chargerCache';
import { patchDashboardReadings } from './dashboardsCache';
import { patchFavouriteReadings } from './quickAccessCache';
import { patchHomeRuleRun } from './rulesCache';

/**
 * People's reads, each read again when the Home box says its part changed; from 2.27 a phone's sharing made, replaced,
 * revoked or ended comes as `you` to its person and as `people` to everyone when it was shared with the household.
 */
const PEOPLE_CALLS = {
  people: ['people', 'app.sensors'],
  invites: ['invites'],
  joins: ['joins'],
  you: ['me', 'people', 'app.sensors'],
} as const;

/** What a Home box's automations and scenes change, from Home API 2.1: their own reads, and the rooms' scene buttons. */
const RULE_CALLS = {
  rules: ['rules', 'rule', 'rules.runs', 'rules.workshop', 'rules.helpers', 'rules.flows'],
  scenes: ['scenes', 'room', 'rules', 'rule'],
} as const;

/** What device health changes, from Home API 2.8: the list itself, the overview's counts and the devices' marks. */
const HEALTH_CALLS = ['health', 'overview', 'devices', 'device', 'room'] as const;

/**
 * What the move from Home Assistant changes, from Home API 2.4: the move itself, its guesses and the card on Home; from
 * 2.22 also where each thing stands (and so the routes of the owner's dashboard taps), from 2.24 the ledger of Home
 * Assistant's automations, from 2.27 the coverage of its entries. Not Home Assistant's dashboards:
 * reading those makes the Home box read Home Assistant, which it does only when someone asks.
 */
const MIGRATION_CALLS = [
  'migration',
  'import.review',
  'overview',
  'homeAssistant',
  'migration.status',
  'migration.ledger',
  'migration.entities',
] as const;

/** The AI move from Home Assistant, from Home API 2.14: where it stands and its suggestions. */
const MOVE_AI_CALLS = ['move.ai', 'move.ai.proposals'] as const;

/** Where the last `move_ai` live message is kept: outside the Home box's reads, so reading everything again keeps it. */
export const HOME_MOVE_AI_LIVE_KEY = [QUERY_ROOT, 'homeBoxLive', 'move_ai'] as const;

/** The person's phone messages, from Home API 2.8: their devices and their settings (both say whether Link is on). */
const NOTIFY_CALLS = ['notify.devices', 'notify.settings'] as const;

/** The connectors built on the Home box and one connector's versions (2.21). */
const CONNECTOR_CALLS = ['connectors', 'connectors.repair'] as const;

/** The owner's channel review and local push setup (2.25): which parts each is read again on. */
const SETUP_CALLS = {
  'devices.channels': ['devices', 'rules'],
  'push.setup': ['devices', 'discovery', 'connectors'],
  // What the owner connects in the app, the weather and what may start a routine (2.60).
  'connections.setup': ['connectors', 'devices', 'discovery'],
  'weather.setup': ['settings', 'dashboards', 'devices'],
  'events.setup': ['rules', 'connectors', 'people', 'presence'],
} as const;

/** What a gate, garage door or lock that moved changes (2.55), and what setting one up or a right changes besides. */
const ACCESS_MOVED_CALLS = ['access', 'access.history'] as const;
const ACCESS_CALLS = [...ACCESS_MOVED_CALLS, 'access.setup', 'access.rights'] as const;

/** What the alarm changes (2.59): how it stands, its setup, the steps, codes and log; and what the detectors do. */
const ALARM_CALLS = ['alarm', 'alarm.setup', 'alarm.checks', 'alarm.codes', 'alarm.log'] as const;
const SAFETY_CALLS = ['safety', 'safety.setup'] as const;

function readAgain(qc: QueryClient, call: string): void {
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

/** The remote help card's reads (`useRemoteHelp`'s keys), from Home API 2.7. */
function readRemoteHelpAgain(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'remoteHelp.get'] });
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'remoteHelp.visits'] });
}

/**
 * The AI move's run moved on or ended (2.14): its step and state into `move.ai` at once, the message kept for the
 * notice that it is done (`useHomeMoveAiDone`), and once it ended, everything about it read again.
 */
function applyMoveAiLive(qc: QueryClient, message: MoveAiLive): void {
  qc.setQueriesData<MoveAi>({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'move.ai' }] }, (old) =>
    old?.run && old.run.id === message.run
      ? { ...old, state: message.state, problem: message.problem, run: { ...old.run, step: message.step } }
      : old,
  );
  qc.setQueryData(HOME_MOVE_AI_LIVE_KEY, message);
  if (message.state !== 'running' || message.step === 'ready')
    for (const call of MOVE_AI_CALLS) readAgain(qc, call);
  else readAgain(qc, 'move.ai');
}

/** One message of the Home box's own, into the cache. Returns false for a known kind that doesn't fit. */
export function applyHomeLiveMessage(qc: QueryClient, message: HomeLiveMessage): boolean {
  switch (message.kind) {
    case 'values':
      // From 2.8 the person's favourites show the same values.
      patchFavouriteReadings(qc, message.changes);
      // From 2.14 the dashboards show them too.
      patchDashboardReadings(qc, message.changes);
      // From 2.52 a charger's own answer follows its state: a car plugged in, a charge that began or stopped.
      if (chargerStateChanged(qc, message.changes)) readAgain(qc, 'charger');
      // From 2.55 a gate, garage door or lock that moved: who asked, what may be asked now and what happened.
      if (accessStateChanged(qc, message.changes)) for (const call of ACCESS_MOVED_CALLS) readAgain(qc, call);
      return applyHomeBoxMessage(qc, message);
    case 'compare':
    case 'box':
      return applyHomeBoxMessage(qc, message);
    case 'control':
      // Owner pause or resume affects targets, shared screens and plans at once, and whether anything goes through Home
      // Assistant while the home moves (2.22).
      readAgain(qc, 'targets');
      readAgain(qc, 'targets.shared');
      readAgain(qc, 'plans');
      readAgain(qc, 'charger');
      readAgain(qc, 'access');
      readAgain(qc, 'energy.setup');
      readAgain(qc, 'energy.now');
      // A paused home can't sound an alarm.
      readAgain(qc, 'alarm');
      readAgain(qc, 'alarm.checks');
      readAgain(qc, 'migration.status');
      return applyHomeBoxMessage(qc, message);
    case 'changed': {
      const home = message.what.filter(
        (part): part is 'rooms' | 'devices' | 'settings' =>
          part === 'rooms' || part === 'devices' || part === 'settings',
      );
      if (home.length > 0) applyHomeBoxMessage(qc, { kind: 'changed', what: home });
      // A replacement or connection change can arrive from another app. Refresh the local evidence
      // and the owner's tap routes together, without asking for Home Assistant's dashboard list.
      if (
        !message.what.includes('migration') &&
        message.what.some((part) =>
          [
            'devices',
            'rooms',
            'settings',
            'connectors',
            'discovery',
            'health',
            'rules',
            'scenes',
            'dashboards',
            'you',
          ].includes(part),
        )
      )
        readAgain(qc, 'migration.status');
      for (const [call, parts] of Object.entries(SETUP_CALLS))
        if (message.what.some((part) => (parts as readonly string[]).includes(part))) readAgain(qc, call);
      for (const part of message.what) {
        if (part === 'settings') {
          readAgain(qc, 'place');
          readAgain(qc, 'updates.internet');
          readAgain(qc, 'energy.contract');
          readAgain(qc, 'energy.providers');
          readAgain(qc, 'energy.prices');
          readAgain(qc, 'energy');
          readAgain(qc, 'backup.list');
        }
        if (part === 'builder') readAgain(qc, 'builder.status');
        // A connector repaired or put back elsewhere: its version and permissions change under an open screen.
        if (part === 'connectors') for (const call of CONNECTOR_CALLS) readAgain(qc, call);
        if (part === 'discovery') readAgain(qc, 'discovery');
        if (part === 'people' || part === 'invites' || part === 'joins' || part === 'you')
          for (const call of PEOPLE_CALLS[part]) readAgain(qc, call);
        if (part === 'rules' || part === 'scenes') for (const call of RULE_CALLS[part]) readAgain(qc, call);
        // Groups (2.26): a group's change reaches its owner as `rules` and `devices`; so does a comparison of an
        // automation's steps with a group (2.29), which reads both.
        if (part === 'rules' || part === 'devices') {
          readAgain(qc, 'groups');
          readAgain(qc, 'groups.actions');
        }
        if (part === 'migration') for (const call of MIGRATION_CALLS) readAgain(qc, call);
        if (part === 'move_ai') for (const call of MOVE_AI_CALLS) readAgain(qc, call);
        if (part === 'health') for (const call of HEALTH_CALLS) readAgain(qc, call);
        if (part === 'remote_help') readRemoteHelpAgain(qc);
        // From 2.8: the person's favourites, which name rooms, devices and scenes; the home mode.
        if (part === 'favourites' || part === 'rooms' || part === 'devices' || part === 'scenes')
          readAgain(qc, 'favourites');
        if (part === 'mode') readAgain(qc, 'mode');
        // Dashboards (2.14): the list and the dashboards themselves, which name rooms, devices and scenes; a person's
        // start choice comes as `people`.
        if (part === 'dashboards' || part === 'people') readAgain(qc, 'dashboards');
        if (part === 'dashboards' || part === 'rooms' || part === 'devices' || part === 'scenes')
          readAgain(qc, 'dashboard');
        // A household board (2.39): another person's event, item or timer, or a dashboard shared or unshared.
        if (part === 'dashboards' || part === 'people') readAgain(qc, 'dashboard.planner');
        if (part === 'notify') for (const call of NOTIFY_CALLS) readAgain(qc, call);
        // An open alert (2.30): answered on another device, or the person no longer bound to it.
        if (part === 'notify' || part === 'you') readAgain(qc, 'notify.alert.open');
        if (part === 'voice') readAgain(qc, 'voice');
        // Who's home (2.8): its own read.
        if (part === 'presence') readAgain(qc, 'presence');
        // The person's own presence inputs (2.30): a consent, a binding the operator changed, sharing turned off.
        if (part === 'presence' || part === 'people' || part === 'you') readAgain(qc, 'presence.inputs');
        // A room's lights, their results and Home's decisions (2.13): each reader reads its own permitted view again.
        // When access or consent changes, every private household view reads again so revoked details leave at once.
        if (
          part === 'targets' ||
          part === 'decisions' ||
          part === 'you' ||
          part === 'rooms' ||
          part === 'devices'
        )
          readAgain(qc, 'targets');
        if (part === 'light_results' || part === 'you') readAgain(qc, 'lights.results');
        if (part === 'decisions' || part === 'you' || part === 'presence') readAgain(qc, 'rules.decisions');
        if (part === 'plans' || part === 'you' || part === 'presence') readAgain(qc, 'plans');
        // A shared screen's projection, and the owner's diagnostics: only their own readers hold them.
        if (part === 'targets' || part === 'you' || part === 'rooms' || part === 'devices')
          readAgain(qc, 'targets.shared');
        if (part === 'diagnostics' || part === 'you') {
          readAgain(qc, 'energy.diagnostics');
          readAgain(qc, 'devices.impact');
        }
        // The charger (2.52): what anyone in the house chose for it, its prices and plan, and who may choose.
        if (
          part === 'devices' ||
          part === 'settings' ||
          part === 'plans' ||
          part === 'rooms' ||
          part === 'you'
        )
          readAgain(qc, 'charger');
        // The alarm and the safety sensors (2.59): their own words, and who and what they name.
        if (part === 'alarm') for (const call of ALARM_CALLS) readAgain(qc, call);
        if (
          part === 'safety' ||
          part === 'devices' ||
          part === 'rooms' ||
          part === 'you' ||
          part === 'people'
        )
          for (const call of SAFETY_CALLS) readAgain(qc, call);
        // Doors and gates (2.55): moved, set up or shared out; their names and rooms; who this person is here.
        if (part === 'access') for (const call of ACCESS_CALLS) readAgain(qc, call);
        else if (part === 'devices' || part === 'rooms' || part === 'you' || part === 'people')
          for (const call of ACCESS_CALLS) if (call !== 'access.history') readAgain(qc, call);
        // What Home does with the energy (2.56): its setup, the equipment it uses, the automation that turns it on.
        if (part === 'settings' || part === 'devices' || part === 'rules' || part === 'you') {
          readAgain(qc, 'energy.setup');
          readAgain(qc, 'energy.now');
        }
        // Media players and displays (2.35): their state reaches their devices' values and `changed` devices; what a
        // person may ask follows their role. A review follows the steps, the players' rooms and identities.
        if (part === 'devices' || part === 'rooms' || part === 'you' || part === 'settings')
          readAgain(qc, 'media');
        // Buttons (2.54): their names and what they start; and what goes off with a room.
        if (part === 'devices' || part === 'rooms' || part === 'rules' || part === 'you')
          readAgain(qc, 'buttons');
        if (part === 'devices' || part === 'rooms' || part === 'you') readAgain(qc, 'rooms.off');
        if (part === 'rules' || part === 'scenes' || part === 'devices' || part === 'rooms')
          readAgain(qc, 'media.review');
      }
      return true;
    }
    case 'connector_build':
      readAgain(qc, 'builder.status');
      // A fix being learned says in its connector's versions when it is ready.
      readAgain(qc, 'connectors.repair');
      return true;
    case 'move_ai':
      applyMoveAiLive(qc, message);
      return true;
    case 'rule_ran':
      // An automation acted (or didn't, and why): its row's last run and its page's runs.
      patchHomeRuleRun(qc, message.rule, message.run);
      return true;
    case 'join_waiting':
      readAgain(qc, 'joins');
      return true;
    // Adding devices (2.8): the stick's state, and the devices and rooms a device joins or leaves.
    case 'zigbee_permit_join':
      readAgain(qc, 'zigbee');
      return true;
    case 'zigbee_joined':
    case 'zigbee_left':
      for (const call of ['zigbee', 'devices', 'overview', 'room', 'migration.status'] as const)
        readAgain(qc, call);
      return true;
    default:
      // Whombat's own messages (links, tunnels) never come in the sealed session.
      return true;
  }
}

/** A sealed session's live event, into the cache: a message, or read everything of Home again. */
export function applyHomeLiveEvent(qc: QueryClient, event: HomeLiveEvent): boolean {
  if (event.type === 'read_again') {
    void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
    readRemoteHelpAgain(qc);
    return true;
  }
  return applyHomeLiveMessage(qc, event.message);
}
