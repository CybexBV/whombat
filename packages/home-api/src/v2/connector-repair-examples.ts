/**
 * Examples of Home API 2.21's repair and rollback of a connector built on the Home box (`connector-repair.ts`), in the
 * design's made-up home: the AirGradient ONE's firmware changed, Mara (the owner) had Home repair its connector, and
 * then put the version that was known good back. `examples.ts` puts the first with the rest; the tests read each.
 */
import { AIR_GRADIENT_REF, AIR_GRADIENT_ROW, BUILD_RUNNING, DISCOVERED_2_9 } from './connectors-examples.js';

const REPAIRED = '2026-12-16T10:00:00+01:00';
const RESTORED = '2026-12-16T14:40:00+01:00';
const REPAIR_BUILD = 'cb_7Kp2Rx9Lm4';
const connector = AIR_GRADIENT_REF.id;

const kept = {
  version: '1.0.0',
  runtime: 'profile',
  from: AIR_GRADIENT_ROW.since,
  until: REPAIRED,
  replacedBy: 'repair',
  knownGood: true,
  confirmed: 5760,
} as const;

/** One input and output for every action of `connectors.repair`, and a repair build's start. */
export const CONNECTOR_REPAIR_EXAMPLES = {
  versions: {
    input: { action: 'versions', connector },
    output: {
      status: 'versions',
      connector: { ...AIR_GRADIENT_ROW, version: '1.1.0', since: REPAIRED },
      retained: [kept],
      repair: null,
    },
  },
  apply: {
    input: { action: 'apply', connector, version: '1.0.0', build: REPAIR_BUILD, understood: true },
    output: {
      status: 'applied',
      connector: { ...AIR_GRADIENT_ROW, version: '1.1.0', since: REPAIRED },
      replaced: '1.0.0',
      from: null,
      signedAt: REPAIRED,
    },
  },
  restore: {
    input: { action: 'restore', connector, version: '1.1.0', to: '1.0.0', understood: true },
    output: {
      status: 'restored',
      connector: { ...AIR_GRADIENT_ROW, version: '1.1.1', since: RESTORED },
      replaced: '1.1.0',
      from: '1.0.0',
      signedAt: RESTORED,
    },
  },
  refused: {
    input: { action: 'restore', connector: 'c-homewizard', version: '1.0.0', to: '0.9.0', understood: true },
    output: { status: 'refused', why: 'not_this_home' },
  },
  buildStart: {
    input: { discovery: DISCOVERED_2_9.airGradient.id, understood: true, repair: connector },
    output: {
      ...BUILD_RUNNING,
      build: REPAIR_BUILD,
      step: 'looking',
      startedAt: '2026-12-16T09:40:00+01:00',
      repairs: connector,
    },
  },
} as const;

/** `examples.ts`'s one example of `connectors.repair`. */
export const CONNECTOR_REPAIR_CALL_EXAMPLES = {
  'connectors.repair': CONNECTOR_REPAIR_EXAMPLES.versions,
} as const;

/** Inputs the call's reader refuses, and why. */
export const CONNECTOR_REPAIR_REFUSED = [
  {
    call: 'connectors.repair',
    input: { action: 'restore', connector, version: '1.1.0', to: '1.0.0' },
    why: 'the owner saw what a restore does',
  },
  {
    call: 'connectors.repair',
    input: { action: 'restore', connector, version: '1.1.0', to: 'latest', understood: true },
    why: 'a restore names a kept version',
  },
  {
    call: 'connectors.build.start',
    input: { discovery: DISCOVERED_2_9.airGradient.id, understood: true, repair: 'airgradient' },
    why: 'a repair names an installed connector',
  },
] as const;
