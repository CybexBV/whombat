/**
 * Willow Court, an invented home for the rule burst harness (`homeRuleBurstHarness.tsx`) and its spec: four routines at
 * the front of the house, as a Home box at 2.37 lists them. The porch welcome was switched on before the update and its
 * “Do” steps send more at once than routines may; the garden path lights' “Undo later” steps send one lamp more than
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
export const BURSTS: Record<string, Burst> = {
  [PORCH]: { part: 'do', commands: 24, max: 20, windowMs: 1_000, perDevice: false },
  [PATH]: { part: 'until_do', commands: 12, max: 10, windowMs: 5_000, perDevice: true },
  [DOOR]: { part: 'do', commands: 30, max: 20, windowMs: 1_000, perDevice: false },
};

const STAMP = { at: '2026-11-28T18:10:00+01:00', by: { who: 'person', name: 'Robin Example' } };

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
    do: [set('porch-lamp', 80), set('porch-wall-left', 60), set('porch-wall-right', 60)],
  },
  [PATH]: {
    kind: 'steps',
    when: [presence('gate-motion.presence', true)],
    onlyIf: [],
    do: [set('path-lamp-1', 70), set('path-lamp-2', 70)],
    until: {
      when: { ...presence('gate-motion.presence', false), for: 300 },
      do: [set('path-lamp-1', 0), set('path-lamp-2', 0)],
    },
  },
  [DOOR]: {
    kind: 'steps',
    when: [presence('door-contact.presence', true)],
    onlyIf: [],
    do: [set('porch-lamp', 100)],
  },
  [HALL]: {
    kind: 'steps',
    when: [presence('hall-motion.presence', true)],
    onlyIf: [],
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
    says: 'When someone moves on the porch, the porch lamp and both wall lights come on.',
    on: true,
    editable: true,
    sets: ['porch-lamp.brightness', 'porch-wall-left.brightness', 'porch-wall-right.brightness'],
  },
  {
    rule: PATH,
    name: 'Garden path lights',
    says: 'When someone comes through the gate, the path lamps come on, and go off five minutes after.',
    on: false,
    editable: true,
    sets: ['path-lamp-1.brightness', 'path-lamp-2.brightness'],
  },
  {
    rule: DOOR,
    name: 'Front door scene',
    says: 'When the front door opens, the porch lamp comes on full.',
    on: false,
    editable: false,
    sets: ['porch-lamp.brightness'],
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
    ...(options.bursts && BURSTS[r.rule] ? { burst: BURSTS[r.rule] } : {}),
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
      const burst = options.bursts ? BURSTS[r.rule] : undefined;
      if (to && burst)
        return { error: { code: 'invalid_input', paths: [burst.part === 'do' ? 'do' : 'until.do'] } };
      on.set(r.rule, to);
      return { row: row(r) };
    },
  };
}
