/**
 * The made-up Home box's equipment review (Home API 2.37, `equipment.review`, `docs/contracts/home-equipment.md`):
 * the Victron GX, the car charger and the ventilation, each missing its pin, pinned, invalid, preserved or read only;
 * the built-in choices of a device missing its pin; a preview with its single-use token; and the confirmation, checked
 * in the contract's order with its own helpers (`equipmentPreviewCheck`, `equipmentConfirmCheck`,
 * `equipmentRequestKey`). Invented throughout: the profile and model ids follow the built-in catalogue's, the bounds
 * and serials are made up, and nothing reaches a device.
 *
 * It answers the owner on the home network only; anyone else is `not_allowed`, any other route `refused` with `route`.
 * Tests change it through `bump`, `set`, `failNextVerify` and `mismatchSource`.
 */
import {
  EQUIPMENT_REVIEW_DEVICES,
  EQUIPMENT_REVIEW_SECONDS,
  type EquipmentChoice,
  type EquipmentEntry,
  type EquipmentPinned,
  type EquipmentReviewDevice,
  EquipmentReviewInput,
  type EquipmentReviewOutput,
  type EquipmentReviewRefusal,
  type EquipmentReviewRequest,
  type EquipmentReviewWrite,
  equipmentConfirmCheck,
  equipmentPreviewCheck,
  equipmentRequestKey,
  type HomeCallName,
  type HomeRole,
  type HomeRoute,
  maskEquipmentSerial,
} from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';

export function isEquipmentCall(call: HomeCallName): call is 'equipment.review' {
  return call === 'equipment.review';
}

/** A built-in profile as the made-up Home box holds it: the choice it offers, each write's bounds, its lowest firmware. */
interface FakeProfile {
  device: EquipmentReviewDevice;
  choice: EquipmentChoice;
  writes: Readonly<Record<string, Omit<EquipmentReviewWrite, 'word'>>>;
  /** Writes are refused below this firmware; null when any firmware takes them. */
  firmwareMin: string | null;
}

const EVCS_WRITES = (maxAmps: number) => ({
  charging: { bounds: { kind: 'boolean' as const }, independent: true },
  current: {
    bounds: { kind: 'number' as const, min: 6, max: maxAmps, step: 1, unit: 'A' as const },
    independent: true,
  },
});

const VICTRON_WRITES = {
  'min-soc': {
    bounds: { kind: 'number' as const, min: 10, max: 100, step: 5, unit: '%' as const },
    independent: true,
  },
  'grid-setpoint': {
    bounds: { kind: 'number' as const, min: -3000, max: 3000, step: 50, unit: 'W' as const },
    independent: true,
  },
  'max-feed-in': {
    bounds: { kind: 'number' as const, min: 0, max: 3000, step: 100, unit: 'W' as const },
    independent: true,
  },
  'inverter-mode': {
    bounds: { kind: 'enum' as const, allowed: ['charger_only', 'inverter_only', 'on', 'off'] },
    independent: false,
  },
};

/** The made-up Home box's built-in choices, by device, in the order offered. */
export const FAKE_EQUIPMENT_PROFILES: readonly FakeProfile[] = [
  {
    device: 'victron-gx',
    choice: {
      profile: 'victron-gx-ess-standard',
      models: ['Victron GX', 'Cerbo GX', 'Ekrano GX', 'MultiPlus-II GX'],
      identity: ['model', 'serial'],
      writes: ['min-soc', 'grid-setpoint', 'max-feed-in', 'inverter-mode'],
    },
    writes: VICTRON_WRITES,
    firmwareMin: '2.90',
  },
  {
    device: 'victron-gx',
    choice: {
      profile: 'victron-gx-multiplus-ii-3000',
      models: ['MultiPlus-II 48/3000/35-32', 'MultiPlus-II 24/3000/70-32'],
      identity: ['model', 'serial', 'firmware'],
      writes: ['min-soc', 'grid-setpoint'],
    },
    writes: VICTRON_WRITES,
    firmwareMin: '2.90',
  },
  {
    device: 'car-charger',
    choice: {
      profile: 'victron-evcs-32a-v2',
      models: ['49187', '49189', 'EVCS 32A V2', 'AC22E', 'Victron EVCS'],
      identity: ['model', 'serial', 'firmware'],
      writes: ['charging', 'current'],
    },
    writes: EVCS_WRITES(32),
    firmwareMin: '1.20',
  },
  {
    device: 'car-charger',
    choice: {
      profile: 'victron-evcs-16a-limited',
      models: ['49187', '49188', '49189', '49190', '49191'],
      identity: ['model', 'serial', 'firmware'],
      writes: ['charging', 'current'],
    },
    writes: EVCS_WRITES(16),
    firmwareMin: '1.20',
  },
  {
    device: 'ventilation',
    choice: {
      profile: 'menerga-eddc4-thermocond',
      models: ['E-DDC4.0', 'ThermoCond 19/29', 'Menerga'],
      identity: ['model'],
      writes: ['target'],
    },
    writes: {
      target: {
        bounds: { kind: 'number', min: 15, max: 26, step: 0.5, unit: '°C' },
        independent: true,
      },
    },
    firmwareMin: '03.07.00',
  },
];

/** Where a device stands on the made-up Home box; a missing one offers its built-in choices. */
export type FakeEquipmentState =
  | { status: 'missing' }
  | Omit<EquipmentPinned, 'device'>
  | { status: 'invalid'; why: 'pin_invalid' | 'pin_stale' | 'source_mismatch' }
  | { status: 'preserved' }
  | { status: 'read_only' };

/** The devices a made-up Home box has, as the contract's example: a device left out isn't on the box. */
export const FAKE_EQUIPMENT_START: Readonly<Partial<Record<EquipmentReviewDevice, FakeEquipmentState>>> = {
  'victron-gx': {
    status: 'pinned',
    profile: 'victron-gx-multiplus-ii-3000',
    model: 'MultiPlus-II 48/3000/35-32',
    writes: ['min-soc', 'grid-setpoint'],
  },
  'car-charger': { status: 'missing' },
  ventilation: { status: 'preserved' },
};

/** Whether firmware `given` is below `least`, compared part by part (`1.9` < `1.20`, `03.07.00` = `3.7`). */
function firmwareBelow(given: string, least: string): boolean {
  const parts = (v: string) => v.split(/[.\-_]/).map((p) => Number.parseInt(p, 10));
  const a = parts(given);
  const b = parts(least);
  if (a.some((n) => !Number.isFinite(n))) return true;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

interface Pending {
  confirm: string;
  person: string;
  device: EquipmentReviewDevice;
  request: string;
  expires: number;
}

export interface FakeEquipmentAsker {
  person: string;
  role: HomeRole;
  route: HomeRoute;
}

export function createDemoEquipment(box: {
  now(): number;
  /** A pin was stored: everyone hears `changed` with `devices`. */
  changed?(): void;
  start?: Readonly<Partial<Record<EquipmentReviewDevice, FakeEquipmentState>>>;
  /** The first revision; 41 as in the contract's examples. */
  revision?: number;
}) {
  const states = new Map<EquipmentReviewDevice, FakeEquipmentState>();
  for (const device of EQUIPMENT_REVIEW_DEVICES) {
    const state = (box.start ?? FAKE_EQUIPMENT_START)[device];
    if (state) states.set(device, state);
  }
  let revision = box.revision ?? 41;
  let tokens = 0;
  let failVerify = false;
  const sourceMismatch = new Set<EquipmentReviewDevice>();
  // One open preview per owner: a new one replaces the earlier token.
  const pending = new Map<string, Pending>();

  const entryOf = (device: EquipmentReviewDevice): EquipmentEntry | null => {
    const state = states.get(device);
    if (!state) return null;
    if (state.status === 'missing')
      return {
        device,
        status: 'missing',
        choices: FAKE_EQUIPMENT_PROFILES.filter((p) => p.device === device).map((p) => p.choice),
      };
    return { device, ...state } as EquipmentEntry;
  };
  const refused = (why: EquipmentReviewRefusal): EquipmentReviewOutput => ({
    status: 'refused',
    why,
    revision,
  });
  const nextToken = () => {
    tokens += 1;
    return `${(0xe9 + revision).toString(16)}${tokens.toString(16)}`.padStart(64, 'c');
  };

  /** The contract's checks, then the Home box's own: firmware, and the source the profile says. */
  const check = (
    input: EquipmentReviewRequest,
  ): { do: 'preview'; profile: FakeProfile } | { do: 'refuse'; why: EquipmentReviewRefusal } => {
    const seen = equipmentPreviewCheck(input, { revision, entry: entryOf(input.device) });
    if (seen.do === 'refuse') return seen;
    const profile = FAKE_EQUIPMENT_PROFILES.find(
      (p) => p.device === input.device && p.choice.profile === input.profile,
    );
    if (!profile) return { do: 'refuse', why: 'unknown_profile' };
    const firmware = input.identity.firmware;
    if (firmware !== null && profile.firmwareMin !== null && firmwareBelow(firmware, profile.firmwareMin))
      return { do: 'refuse', why: 'firmware_unsupported' };
    if (sourceMismatch.has(input.device)) return { do: 'refuse', why: 'source_mismatch' };
    return { do: 'preview', profile };
  };

  function answer(raw: unknown, asker: FakeEquipmentAsker): EquipmentReviewOutput {
    if (asker.role !== 'owner') throw new HomeBoxV2Error({ code: 'not_allowed', need: 'owner' });
    const parsed = EquipmentReviewInput.safeParse(raw ?? {});
    if (!parsed.success)
      throw new HomeBoxV2Error({
        code: 'invalid_input',
        paths: parsed.error.issues.slice(0, 8).map((i) => i.path.join('.') || '(input)'),
      });
    if (asker.route !== 'home_network') return refused('route');
    const input = parsed.data;
    if (input.action === 'list')
      return {
        status: 'list',
        revision,
        devices: EQUIPMENT_REVIEW_DEVICES.map(entryOf).filter((e): e is EquipmentEntry => e !== null),
      };
    const now = box.now();
    if (input.action === 'preview') {
      const { action: _action, ...request } = input;
      const seen = check(request);
      if (seen.do === 'refuse') return refused(seen.why);
      const confirm = nextToken();
      pending.set(asker.person, {
        confirm,
        person: asker.person,
        device: input.device,
        request: equipmentRequestKey(request),
        expires: now + EQUIPMENT_REVIEW_SECONDS * 1000,
      });
      const offered = seen.profile.choice.writes;
      return {
        status: 'preview',
        device: input.device,
        revision,
        profile: input.profile,
        identity: {
          model: input.identity.model,
          serial: maskEquipmentSerial(input.identity.serial),
          firmware: input.identity.firmware,
        },
        writes: offered
          .filter((w) => input.writes.includes(w))
          .map((word) => ({ word, ...(seen.profile.writes[word] as Omit<EquipmentReviewWrite, 'word'>) })),
        keptOff: offered.filter((w) => !input.writes.includes(w)),
        confirm,
        expires: new Date(now + EQUIPMENT_REVIEW_SECONDS * 1000).toISOString(),
      };
    }
    const { action: _action, confirm: _confirm, ...request } = input;
    const held = pending.get(asker.person) ?? null;
    const confirmed = equipmentConfirmCheck(input, { now, revision, person: asker.person, pending: held });
    if (confirmed.do === 'refuse') return refused(confirmed.why);
    const seen = check(request);
    if (seen.do === 'refuse') return refused(seen.why);
    // Stored, then read back: a pin that doesn't read back as reviewed is taken back and the token is used up.
    pending.delete(asker.person);
    if (failVerify) {
      failVerify = false;
      return refused('verify_failed');
    }
    const offered = seen.profile.choice.writes;
    const pinned = {
      status: 'pinned' as const,
      profile: input.profile,
      model: input.identity.model,
      writes: offered.filter((w) => input.writes.includes(w)),
    };
    states.set(input.device, pinned);
    revision += 1;
    box.changed?.();
    return { status: 'saved', revision, entry: { device: input.device, ...pinned } };
  }

  return {
    answer,
    revision: () => revision,
    /** Something else changed on the Home box: every open preview is stale now. */
    bump() {
      revision += 1;
    },
    /** A device's state now (null: not on the box), as an operator or a restore would leave it. */
    set(device: EquipmentReviewDevice, state: FakeEquipmentState | null) {
      if (state) states.set(device, state);
      else states.delete(device);
      revision += 1;
    },
    /** The next stored pin doesn't read back as reviewed. */
    failNextVerify() {
      failVerify = true;
    },
    /** The device's record and the box's sources disagree (`source_mismatch`), until switched back. */
    mismatchSource(device: EquipmentReviewDevice, on = true) {
      if (on) sourceMismatch.add(device);
      else sourceMismatch.delete(device);
    },
  };
}

export type FakeEquipment = ReturnType<typeof createDemoEquipment>;
