/** The alarm's own simulated bus. No control, routine or driver can write these channels. */
import {
  ALARM_TRANSFER_GAPS,
  type AlarmBinding,
  type AlarmOwnedOutput,
  type AlarmSensorRow,
  type AlarmSetup,
  type AlarmSetupIssue,
  type AlarmStatusBase,
} from '@whombat/home-api/v2';

interface Channel {
  sense?: string;
  reading?: string | boolean;
  commands?: string[];
}
const channels = new Map<string, Channel>([
  ['front-door-contact.open', { sense: 'open', reading: false }],
  ['front-door-contact.tamper', { sense: 'on', reading: false }],
  ['hall-motion.presence', { sense: 'presence', reading: false }],
  ['living-window.open', { sense: 'open', reading: true }],
  ['living-window.tamper', { sense: 'state', reading: 'clear' }],
  ['panic-button.pressed', { sense: 'on', reading: false }],
  ['shed-door.open', { sense: 'open', reading: false }],
  ['garage-window.open', { sense: 'open', reading: false }],
  ['garage-window.tamper', { sense: 'state', reading: 'clear' }],
  ['landing-motion.presence', { sense: 'presence', reading: false }],
  ['cellar-window.open', { sense: 'open', reading: false }],
  ['attic-window.vibration', { sense: 'state', reading: 'still' }],
  ['hall-siren.on', { commands: ['switch'] }],
  ['hall-buzzer.on', { commands: ['switch'] }],
  ['front-lock.bolt', { commands: ['switch'] }],
  ['front-lock.state', { sense: 'state', reading: 'locked' }],
  ['drive-gate.position', { commands: ['position', 'move'] }],
  ['drive-gate.open', { sense: 'open', reading: true }],
  ['drive-gate-beam.blocked', { sense: 'on', reading: false }],
]);
const devices = new Set([...channels.keys()].map((id) => id.split('.')[0]));

const judged = (
  valueId: string,
  name: string,
  roomName: string,
  over: Omit<AlarmSensorRow, 'deviceId' | 'valueId' | 'name' | 'roomName'>,
): AlarmSensorRow => ({ deviceId: valueId.split('.')[0] ?? valueId, valueId, name, roomName, ...over });

/** What could be a zone, as Home judges it (2.59), by value id: one of each kind the picker shows. */
export const DEMO_ALARM_SENSORS: readonly AlarmSensorRow[] = [
  judged('attic-window.vibration', 'Attic window', 'Attic', {
    sense: 'state',
    activeWhen: ['vibration'],
    tamper: null,
    supervisionS: 14_400,
    fit: 'basic',
    why: ['no_tamper', 'unmeasured'],
  }),
  judged('cellar-window.open', 'Cellar window', 'Cellar', {
    sense: 'open',
    tamper: null,
    supervisionS: null,
    fit: null,
    why: ['open_network'],
  }),
  judged('front-door-contact.open', 'Front door contact', 'Hall', {
    sense: 'open',
    tamper: { deviceId: 'front-door-contact', valueId: 'front-door-contact.tamper' },
    supervisionS: 14_400,
    fit: 'strong',
    why: [],
  }),
  judged('garage-window.open', 'Garage window', 'Garage', {
    sense: 'open',
    tamper: { deviceId: 'garage-window', valueId: 'garage-window.tamper', activeWhen: ['tampered'] },
    supervisionS: 14_400,
    fit: 'strong',
    why: [],
  }),
  judged('landing-motion.presence', 'Landing motion', 'Landing', {
    sense: 'presence',
    tamper: null,
    supervisionS: null,
    fit: 'extra',
    why: ['silent'],
  }),
];

/** The home's own lock and gate, as access knows them (2.55). */
const DOORS: ReadonlySet<string> = new Set(['front-lock', 'drive-gate']);

export function active(binding: AlarmBinding & { activeWhen?: readonly string[] }) {
  const reading = channels.get(binding.valueId)?.reading;
  return typeof reading === 'string' ? !!binding.activeWhen?.includes(reading) : reading === true;
}

export function outputs(setup: AlarmSetup | null): AlarmOwnedOutput[] {
  return setup
    ? [
        ...setup.sirens.map(({ id, output }) => ({ kind: 'siren' as const, id, valueId: output.valueId })),
        ...setup.access.map(({ id, output }) => ({ kind: 'access' as const, id, valueId: output.valueId })),
        ...(setup.sounders ?? []).map(({ id, output }) => ({
          kind: 'sounder' as const,
          id,
          valueId: output.valueId,
        })),
      ]
    : [];
}

export function review(setup: AlarmSetup, present: (person: string) => boolean) {
  const issues: AlarmSetupIssue[] = [];
  function check(path: string, value: AlarmBinding, expected: string | string[]) {
    const channel = channels.get(value.valueId);
    if (!channel) issues.push({ path, code: devices.has(value.deviceId) ? 'no_value' : 'no_device' });
    else if (typeof expected === 'string') {
      if (channel.sense !== expected) issues.push({ path, code: 'wrong_reading' });
    } else if (!channel.commands) issues.push({ path, code: 'not_writable' });
    else if (expected.some((command) => !channel.commands?.includes(command)))
      issues.push({ path, code: 'wrong_target' });
  }
  setup.zones.forEach((zone, i) => {
    check(`zones[${i}].input`, zone.input, zone.input.sense);
    if (DEMO_ALARM_SENSORS.some((s) => s.valueId === zone.input.valueId && s.fit === null))
      issues.push({ path: `zones[${i}].input`, code: 'open_network' });
    if (zone.tamper) check(`zones[${i}].tamper`, zone.tamper, zone.tamper.activeWhen ? 'state' : 'on');
  });
  setup.sirens.forEach((s, i) => {
    check(`sirens[${i}].output`, s.output, ['switch']);
  });
  setup.access.forEach((a, i) => {
    check(`access[${i}].output`, a.output, [a.release.kind, a.secure.kind]);
    check(`access[${i}].feedback`, a.feedback, a.feedback.sense);
    if (a.obstruction) check(`access[${i}].obstruction`, a.obstruction, a.obstruction.sense);
  });
  setup.sounders?.forEach((s, i) => {
    check(`sounders[${i}].output`, s.output, ['switch']);
  });
  setup.doors?.forEach((d, i) => {
    if (!DOORS.has(d.device)) issues.push({ path: `doors[${i}]`, code: 'not_a_door' });
  });
  setup.duressTo?.forEach((person, i) => {
    if (!present(person)) issues.push({ path: `duressTo[${i}]`, code: 'no_way' });
  });
  setup.grants.forEach((g, i) => {
    if (!present(g.person)) issues.push({ path: `grants[${i}].person`, code: 'not_on_box' });
  });
  setup.partitions.forEach((p, i) => {
    if (!setup.grants.some((g) => present(g.person) && g.disarm.includes(p.id)))
      issues.push({ path: `partitions[${i}]`, code: 'no_disarm' });
  });
  return issues.slice(0, 64);
}

export function disconnected(
  setup: AlarmSetup,
  digest: string,
  setupRevision: number,
  revision: number,
  checked: string,
): AlarmStatusBase {
  const state: AlarmStatusBase = {
    status: 'alarm',
    operation: 'off',
    outputs: 'disconnected',
    fault: null,
    fenced: false,
    revision,
    setupRevision,
    checked,
    latches: [],
    partitions: setup.partitions.map(({ id, name, modes, maxBypass, remoteDisarm }) => ({
      id,
      name,
      modes,
      maxBypass,
      remoteDisarm,
      phase: 'disarmed',
      mode: null,
      since: checked,
      deadline: null,
      sirenUntil: null,
      audible: false,
      bypassed: [],
      blocking: [],
      lockedUntil: null,
    })),
    zones: setup.zones.map(({ id, name, partition, type, modes, bypassable }) => ({
      id,
      name,
      partition,
      type,
      modes,
      bypassable,
    })),
    sirens: setup.sirens.map(({ id, name, partitions }) => ({ id, name, partitions, told: false })),
    access: setup.access.map(
      ({ id, name, kind, partition, armRequiresSecured, remoteRelease, feedback }) => ({
        id,
        name,
        kind,
        partition,
        armRequiresSecured,
        remoteRelease,
        lockedUntil: null,
        secured: channels.get(feedback.valueId)?.reading === feedback.securedWhen ? 'secured' : 'not_secured',
      }),
    ),
    gaps: {
      digest,
      engine: 'local-alarm/1',
      missing: [...ALARM_TRANSFER_GAPS],
      peopleGone: [],
      walkTestPending: setup.zones.map((z) => z.id),
    },
  };
  for (const p of state.partitions) {
    for (const z of setup.zones) {
      if (z.partition !== p.id) continue;
      const tamper = !!z.tamper && active(z.tamper);
      if (tamper || active(z.input))
        p.blocking.push({ kind: 'zone', id: z.id, problem: tamper ? 'tamper' : 'open', tamper });
    }
    for (const a of state.access) {
      if (a.partition === p.id && a.armRequiresSecured && a.secured !== 'secured')
        p.blocking.push({ kind: 'access', id: a.id, problem: 'not_secured' });
    }
  }
  return state;
}
