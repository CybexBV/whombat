/**
 * A whole house's routines for the made-up Home box: every room gets the same dozen or so, until there are as many as a
 * large home has, so a page that lists them can be seen and tested at that size. Most came from Home Assistant, which
 * can't be read now (`away`) or still runs its own version of them (`still`).
 */
import type { HaCounterpart, RuleRow } from '@whombat/home-api/v2';
import type { FakeHomeRules } from './fakeRules';

export const FAKE_ROUTINE_STORIES = ['away', 'still'] as const;
export type FakeRoutineStory = (typeof FAKE_ROUTINE_STORIES)[number];

export function isFakeRoutineStory(value: unknown): value is FakeRoutineStory {
  return FAKE_ROUTINE_STORIES.some((s) => s === value);
}

const ROOMS = [
  ['kitchen', 'Kitchen'],
  ['living-room', 'Living room'],
  ['utility-room', 'Utility room'],
  ['garage', 'Garage'],
  ['bathroom', 'Bathroom'],
  ['bedroom', 'Bedroom'],
  ['study', 'Study'],
  ['garden', 'Garden'],
] as const;

const ROUTINES = [
  ['lights at dusk', 'At sunset, the lights go on at 40 %.'],
  ['lights off at night', 'At 23:30, every light goes off.'],
  ['lights on movement', 'When someone moves, the lights go on, and off again after 5 minutes.'],
  ['heating down at night', 'At 22:00, the heating goes to 17 °C.'],
  ['heating up in the morning', 'At 06:30, the heating goes to 20 °C.'],
  ['blind down at sunset', 'At sunset, the blind closes.'],
  ['blind up in the morning', 'At sunrise, the blind opens.'],
  ['window open too long', 'When a window is open for 10 minutes, everyone gets a message.'],
] as const;

const DUSK = { kind: 'steps', when: [{ on: 'sun', event: 'sunset', offset: 0 }], onlyIf: [] } as const;

/** Fills the made-up home up to `total` routines (156, as a large home has), and gives them all Home Assistant's `story`. */
export function addFakeManyRoutines(rules: FakeHomeRules, story: FakeRoutineStory, total = 156): void {
  // What a Home box says of a rule is more than its body: the row is given the rest of it here.
  const say = (rule: string, fields: Partial<RuleRow>) => rules.setCheck(rule, fields as RuleRow);
  const before = rules.rows();
  if (story === 'away')
    for (const row of before)
      if (row.takesOver.length)
        say(row.rule, { takesOver: row.takesOver.map((c) => ({ ...c, state: 'unknown' as const })) });
  for (let i = 0; rules.rows().length < total; i++) {
    const [room, roomName] = ROOMS[i % ROOMS.length] as (typeof ROOMS)[number];
    const [name, says] = ROUTINES[
      Math.floor(i / ROOMS.length) % ROUTINES.length
    ] as (typeof ROUTINES)[number];
    const again = Math.floor(i / (ROOMS.length * ROUTINES.length));
    const named = `${roomName} ${name}${again ? ` ${again + 1}` : ''}`;
    const rule = rules.workshop.create(named, {
      ...DUSK,
      when: [...DUSK.when],
      onlyIf: [],
      do: [{ do: 'set', device: 'kitchen-ceiling', control: 'on', value: true }],
      until: null,
    });
    const counterpart: HaCounterpart = {
      entity: `automation.${room.replace('-', '_')}_${i}`,
      name: named,
      state: story === 'away' ? 'unknown' : 'on',
      switched: null,
    };
    // Every sixth was made in Home, so it has nothing to say about Home Assistant.
    const own = i % 6 === 5;
    say(rule, { rooms: [room], says, on: own || i % 3 === 0, takesOver: own ? [] : [counterpart] });
  }
}
