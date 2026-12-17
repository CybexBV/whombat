/**
 * Willow Court, an invented home for the rule burst harness (`homeRuleBurstHarness.tsx`) and its spec: four routines at
 * the front of the house, as a Home box at 2.37 lists them. The porch welcome was switched on before the update and its
 * “Do” steps send more at once than routines may; the garden path lights' “Undo later” steps send two commands more than
 * one device may take; the front door scene can't be changed in the apps; the hall lamp fits every limit. Nothing here
 * is a real home, device or person.
 */

export const PORCH = 'hr_willowporchwelco';
export const PATH = 'hr_willowpathlights';
export const DOOR = 'hr_willowfrontscene';
export const HALL = 'hr_willowhalldusksa';

export const ROOM = 'porch';
export const ROOMS = [
  { id: 'porch', name: 'Porch' },
  { id: 'garden', name: 'Garden' },
];

export type BurstPart = 'do' | 'until_do';
export interface Burst {
  part: BurstPart;
  commands: number;
  max: number;
  windowMs: number;
  perDevice: boolean;
}

/** The bursts a Home box at 2.37 says of the routines over a limit. */
export const BURSTS = {
  [PORCH]: { part: 'do', commands: 24, max: 20, windowMs: 1_000, perDevice: false },
  [PATH]: { part: 'until_do', commands: 12, max: 10, windowMs: 5_000, perDevice: true },
  [DOOR]: { part: 'do', commands: 30, max: 20, windowMs: 1_000, perDevice: false },
} satisfies Record<string, Burst>;

export const SCENES: Partial<Record<string, string>> = {
  [PORCH]: 'hs_willowporchwelco',
  [DOOR]: 'hs_willowfrontscene',
};
const lamps = (area: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${area}-lamp-${i + 1}.brightness`);
// Each path light is one output of the same controller. One comes on now, all go off together later.
const channels = Array.from({ length: BURSTS[PATH].commands }, (_, i) => `brightness-${i + 1}`);
const pathLamp = (control: string, value: number) => ({ do: 'set', device: 'path-bank', control, value });

const STAMP = { at: '2026-11-28T18:10:00+01:00', by: 'Robin Example' };

const presence = (value: string, present: boolean) => ({
  on: 'value',
  value,
  test: { is: 'present', present },
});
const set = (device: string, value: number) => ({ do: 'set', device, control: 'brightness', value });

const BODIES: Record<string, unknown> = {
  [PORCH]: {
    kind: 'steps',
    when: [presence('porch-motion.presence', true)],
    onlyIf: [],
    until: null,
    do: [{ do: 'scene', scene: SCENES[PORCH] }],
  },
  [PATH]: {
    kind: 'steps',
    when: [presence('gate-motion.presence', true)],
    onlyIf: [],
    do: [pathLamp('brightness-1', 70)],
    until: {
      when: { ...presence('gate-motion.presence', false), for: 300 },
      do: channels.map((control) => pathLamp(control, 0)),
    },
  },
  [DOOR]: {
    kind: 'steps',
    when: [presence('door-contact.presence', true)],
    onlyIf: [],
    until: null,
    do: [{ do: 'scene', scene: SCENES[DOOR] }],
  },
  [HALL]: {
    kind: 'steps',
    when: [presence('hall-motion.presence', true)],
    onlyIf: [],
    until: null,
    do: [set('hall-lamp', 40)],
  },
};

interface Routine {
  rule: string;
  name: string;
  says: string;
  on: boolean;
  editable: boolean;
  sets: string[];
}

const ROUTINES: Routine[] = [
  {
    rule: PORCH,
    name: 'Porch welcome',
    says: 'When someone moves on the porch, the welcome scene turns on the porch lights.',
    on: true,
    editable: true,
    sets: lamps('porch', BURSTS[PORCH].commands),
  },
  {
    rule: PATH,
    name: 'Garden path lights',
    says: 'When someone comes through the gate, the first lamp comes on. After five minutes without movement, all path lights go off.',
    on: false,
    editable: true,
    sets: channels.map((control) => `path-bank.${control}`),
  },
  {
    rule: DOOR,
    name: 'Front door scene',
    says: 'When the front door opens, the front door scene turns on the outside lights.',
    on: false,
    editable: false,
    sets: lamps('door', BURSTS[DOOR].commands),
  },
  {
    rule: HALL,
    name: 'Hall lamp at dusk',
    says: 'When someone moves in the hall, the hall lamp comes on softly.',
    on: false,
    editable: true,
    sets: ['hall-lamp.brightness'],
  },
];

/** The routines in memory: rows and pages as a Home box answers them, switched as it switches them. */
export function willowCourt(options: { bursts: boolean }) {
  const bursts: Partial<Record<string, Burst>> = options.bursts ? BURSTS : {};
  const on = new Map(ROUTINES.map((r) => [r.rule, r.on]));
  const row = (r: Routine) => ({
    rule: r.rule,
    name: r.name,
    says: r.says,
    on: on.get(r.rule) ?? false,
    kind: 'steps',
    rooms: [ROOM],
    sets: r.sets,
    takesOver: [],
    lastRun: null,
    problem: null,
    made: STAMP,
    changed: STAMP,
    editable: r.editable,
    ...(bursts[r.rule] ? { burst: bursts[r.rule] } : {}),
  });
  const find = (rule: unknown) => ROUTINES.find((r) => r.rule === rule) ?? null;
  return {
    rows: () => ROUTINES.map(row),
    detail(rule: unknown) {
      const r = find(rule);
      return r ? { ...row(r), body: BODIES[r.rule], settings: [], runs: [] } : null;
    },
    /** Switches as a Home box does: off always; on refused while the routine is over a limit, as `invalid_input`. */
    switch(rule: unknown, to: boolean) {
      const r = find(rule);
      if (!r) return { error: { code: 'not_found' } };
      const burst = bursts[r.rule];
      if (to && burst)
        return { error: { code: 'invalid_input', paths: [burst.part === 'do' ? 'do' : 'until.do'] } };
      on.set(r.rule, to);
      return { row: row(r) };
    },
  };
}
