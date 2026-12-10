/**
 * Examples of Home API 2.8's on-box Matter voice bridge (`voice.ts`), in the made-up home (Linden Lane).
 */

const PAIRING_UNTIL = '2026-12-12T14:47:00+01:00';

export const VOICE_STATES = {
  off: {
    on: false,
    controllers: 0,
    pairing: null,
    exposedKinds: ['light', 'blind', 'climate', 'power'],
    exposedDevices: 0,
  },
  on: {
    on: true,
    controllers: 2,
    pairing: null,
    exposedKinds: ['light', 'blind', 'climate', 'power'],
    exposedDevices: 26,
  },
  pairingOpen: {
    on: true,
    controllers: 1,
    pairing: {
      manualCode: '3497-011-2332',
      qrPayload: 'MT:Y.K9042C00KA0648G00',
      until: PAIRING_UNTIL,
    },
    exposedKinds: ['light', 'blind', 'climate', 'power'],
    exposedDevices: 26,
  },
} as const;

export const VOICE_CALL_EXAMPLES = {
  voice: {
    input: {},
    output: VOICE_STATES.on,
  },
  'voice.set': {
    input: { on: true, openPairing: true },
    output: VOICE_STATES.pairingOpen,
  },
} as const;

export const VOICE_LIVE = {
  changed: { kind: 'changed' as const, what: ['voice'] as 'voice'[] },
} as const;

export const VOICE_REFUSED = [
  {
    call: 'voice.set',
    input: { on: false, openPairing: true },
    why: 'cannot open pairing while voice bridge is off',
  },
] as const;
