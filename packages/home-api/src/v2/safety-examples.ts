/** Examples of Home API 2.59's safety sensors in a made-up home (Heron Row). The bathroom's pipe leaks at night. */
import { ALARM_PEOPLE } from './alarm-examples.js';
import type { SafetyCallName } from './safety.js';

const AT = '2026-12-18T02:41:00+01:00';
export const SAFETY_IDS = {
  landing: 'ss_landingsmokeaaaa',
  boiler: 'ss_boilercoaaaaaaaa',
  bathroom: 'ss_bathroomleakaaaa',
  leak: 'sw_nightleakaaaaaaa',
} as const;

const landing = {
  id: SAFETY_IDS.landing,
  name: 'Landing',
  kind: 'smoke',
  deviceId: 'landing-smoke',
  valueId: 'landing-smoke.smoke',
  active: { is: 'state', active: ['alarm', 'warning'], clear: ['clear'] },
  silentAfterS: 90_000,
} as const;
const boiler = {
  id: SAFETY_IDS.boiler,
  name: 'Boiler cupboard',
  kind: 'carbon_monoxide',
  deviceId: 'boiler-co',
  valueId: 'boiler-co.carbon-monoxide',
  active: { is: 'state', active: ['alarm'], clear: ['clear'] },
  silentAfterS: 90_000,
} as const;
const bathroom = {
  id: SAFETY_IDS.bathroom,
  name: 'Bathroom floor',
  kind: 'water',
  deviceId: 'bathroom-leak',
  valueId: 'bathroom-leak.water-leak',
  active: { is: 'state', active: ['wet'], clear: ['dry'] },
  silentAfterS: 90_000,
} as const;

export const SAFETY_CALL_EXAMPLES = {
  safety: {
    input: {},
    output: {
      revision: 3,
      checked: AT,
      sensors: [
        {
          id: landing.id,
          name: landing.name,
          kind: landing.kind,
          device: landing.deviceId,
          roomName: 'Landing',
          state: 'ok',
          since: '2026-12-01T10:00:00+01:00',
          heard: '2026-12-18T02:10:00+01:00',
          battery: 'ok',
          testedAt: '2026-12-01T10:05:00+01:00',
          testingUntil: null,
          canBeImitated: false,
        },
        {
          id: boiler.id,
          name: boiler.name,
          kind: boiler.kind,
          device: boiler.deviceId,
          roomName: 'Utility room',
          state: 'lost',
          since: '2026-12-17T20:00:00+01:00',
          heard: '2026-12-16T19:00:00+01:00',
          battery: 'low',
          testedAt: null,
          testingUntil: null,
          canBeImitated: false,
        },
        {
          id: bathroom.id,
          name: bathroom.name,
          kind: bathroom.kind,
          device: bathroom.deviceId,
          roomName: 'Bathroom',
          state: 'active',
          since: '2026-12-18T02:35:00+01:00',
          heard: AT,
          battery: 'ok',
          testedAt: '2026-12-01T10:12:00+01:00',
          testingUntil: null,
          canBeImitated: false,
        },
      ],
      alarms: [
        {
          id: SAFETY_IDS.leak,
          sensor: bathroom.id,
          name: bathroom.name,
          kind: 'water',
          roomName: 'Bathroom',
          startedAt: '2026-12-18T02:35:00+01:00',
          endedAt: null,
          answered: null,
          told: 3,
          test: false,
        },
      ],
      found: 1,
      reach: { link: true, people: 3, of: 3 },
    },
  },
  'safety.setup': {
    input: {},
    output: {
      revision: 3,
      sensors: [landing, boiler, bathroom],
      found: [
        {
          deviceId: 'kitchen-heat',
          valueId: 'kitchen-heat.on',
          name: 'Kitchen',
          roomName: 'Kitchen',
          kind: null,
          active: { is: 'on', on: true },
          silentAfterS: null,
          canBeImitated: true,
        },
      ],
      to: { everyone: true },
      addNew: true,
      routines: [
        { valueId: 'bathroom-leak.water-leak', rule: 'hr_leakmessageaaaaa', name: 'Leak in the bathroom' },
      ],
      notice: 'not_certified',
    },
  },
  'safety.save': {
    input: {
      revision: 3,
      sensors: [
        landing,
        boiler,
        bathroom,
        {
          id: null,
          name: 'Kitchen',
          kind: 'heat',
          deviceId: 'kitchen-heat',
          valueId: 'kitchen-heat.on',
          active: { is: 'on', on: true },
          silentAfterS: null,
        },
      ],
      to: { people: [ALARM_PEOPLE.lieke, ALARM_PEOPLE.joris, ALARM_PEOPLE.femke] },
      addNew: true,
    },
    output: { status: 'saved', revision: 4 },
  },
  'safety.answer': { input: { alarm: SAFETY_IDS.leak }, output: { status: 'done' } },
  'safety.test': {
    input: { sensor: SAFETY_IDS.landing, on: true },
    output: { status: 'set', until: '2026-12-18T10:10:00+01:00' },
  },
} as const satisfies { [N in SafetyCallName]: { input: unknown; output: unknown } };
