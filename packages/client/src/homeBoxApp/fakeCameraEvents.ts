import { EventSourceRow, RuleDetail } from '@whombat/home-api/v2';
import { FRONT_DOOR_RING_SOURCE } from '@whombat/home-api/v2/examples';

export function cameraSources(now: number) {
  return [
    EventSourceRow.parse({
      ...FRONT_DOOR_RING_SOURCE,
      rules: [{ ...FRONT_DOOR_RING_SOURCE.rules[0], name: 'Reading lamp when someone rings' }],
      last: new Date(now - 120000).toISOString(),
    }),
    EventSourceRow.parse({
      source: 'he_gardengateaaaaaa',
      kind: 'camera',
      name: 'Garden path',
      value: 'event.garden-path',
      state: 'off',
      methods: [],
      fields: [
        {
          field: { type: 'choice', field: 'zone', name: 'Zone', options: ['path', 'steps'] },
          value: 'event.garden-path-zone',
          exposed: false,
        },
      ],
      rules: [],
      last: null,
      revision: 1,
    }),
  ];
}

export function ringRule(owner: string, now: number) {
  const stamp = { by: owner, at: new Date(now - 86400000).toISOString() };
  return RuleDetail.parse({
    ...FRONT_DOOR_RING_SOURCE.rules[0],
    name: 'Reading lamp when someone rings',
    says: 'When the front doorbell rings, turn on the reading lamp.',
    on: false,
    kind: 'steps',
    rooms: ['living-room'],
    sets: ['living-reading-lamp.on'],
    takesOver: [],
    problem: null,
    made: stamp,
    changed: stamp,
    editable: true,
    body: {
      kind: 'steps',
      when: [
        { on: 'value', value: FRONT_DOOR_RING_SOURCE.value, test: { is: 'state', states: ['received'] } },
      ],
      onlyIf: [],
      do: [{ do: 'set', device: 'living-reading-lamp', control: 'on', value: true }],
      until: null,
    },
    settings: [],
    lastRun: null,
    runs: [],
  });
}
