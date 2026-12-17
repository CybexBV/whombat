/** A demo box keeps one grant per phone. The session, never the request, supplies its owner and way in. */
import {
  APP_SENSOR_HOUSEHOLD_MAX,
  type AppSensorBind,
  type AppSensorBinding,
  type AppSensorsInput,
  type AppSensorsOutput,
  appSensorBindCheck,
  appSensorFresh,
  appSensorReportCheck,
  appSensorRevokeCheck,
} from '@whombat/home-api/v2';

type Way = Pick<AppSensorBinding, 'way'> & {
  kind: 'browser' | 'phone' | 'passkey' | 'whombat';
  name: string;
};
type Person = { person: string; name: string; ways: readonly Way[] };
type Receipt =
  | { action: 'bind'; input: AppSensorBind; grant: AppSensorBinding }
  | { action: 'revoke'; binding: string };
type Resident = { grants: Map<string, AppSensorBinding>; receipts: Map<string, Receipt> };
const ref = () =>
  'as_' +
  Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32],
  ).join('');

export function createDemoAppSensors(
  now: () => number,
  find: (person: string) => Person | undefined,
  changed: (person: string, household: boolean) => void,
) {
  const residents = new Map<string, Resident>();

  function expire(time: number) {
    for (const [person, resident] of residents) {
      for (const grant of resident.grants.values()) {
        if (grant.state === 'active' && time >= Date.parse(grant.expires)) {
          grant.state = 'ended';
          grant.readings = [];
          changed(person, grant.audience === 'household');
        }
      }
    }
  }

  function answer(input: AppSensorsInput, person: string, way: Way): AppSensorsOutput {
    const time = now();
    expire(time);
    const resident = residents.get(person) ?? {
      grants: new Map<string, AppSensorBinding>(),
      receipts: new Map<string, Receipt>(),
    };
    const { grants, receipts } = resident;
    const readings = (g: AppSensorBinding) =>
      g.readings.map((r) => ({ ...r, fresh: appSensorFresh(r.at, time) }));
    const refuse = (why: Extract<AppSensorsOutput, { status: 'refused' }>['why']): AppSensorsOutput => ({
      status: 'refused',
      why,
    });
    switch (input.action) {
      case 'mine':
        return {
          status: 'mine',
          bindings: Array.from(grants.values(), (g) => ({
            ...g,
            device: find(person)?.ways.find((w) => w.way === g.way)?.name ?? g.device,
            thisOne: g.way === way.way,
            readings: readings(g),
          })),
        };
      case 'household': {
        const phones = [];
        for (const [id, r] of residents) {
          const owner = find(id);
          if (!owner) continue;
          for (const g of r.grants.values()) {
            const phone = owner.ways.find((w) => w.way === g.way && w.kind === 'phone');
            if (phone && g.state === 'active' && g.audience === 'household')
              phones.push({ person: id, name: owner.name, device: phone.name, readings: readings(g) });
          }
        }
        return {
          status: 'household',
          phones: phones.slice(0, APP_SENSOR_HOUSEHOLD_MAX),
          more: Math.max(0, phones.length - APP_SENSOR_HOUSEHOLD_MAX),
        };
      }
      case 'bind': {
        const { request } = input;
        const prior = receipts.get(request);
        if (prior && (prior.action !== 'bind' || prior.grant.way !== way.way))
          return refuse('request_reused');
        const check = appSensorBindCheck(input, { way: way.kind, earlier: prior?.input ?? null });
        if (check.do === 'refuse') return refuse(check.why);
        if (prior) return { status: 'bound', request, again: true, binding: prior.grant };
        const previous = grants.get(way.way);
        const binding: AppSensorBinding = {
          binding: ref(),
          way: way.way,
          thisOne: true,
          device: way.name,
          sensors: input.sensors,
          audience: input.audience,
          since: new Date(time).toISOString(),
          expires: new Date(time + input.days * 86_400_000).toISOString(),
          state: 'active',
          readings: [],
        };
        // A receipt only ever holds the original, empty grant, even after a report or revocation.
        receipts.set(request, { action: 'bind', input, grant: binding });
        grants.set(way.way, { ...binding, readings: [] });
        residents.set(person, resident);
        changed(person, previous?.audience === 'household' || binding.audience === 'household');
        return { status: 'bound', request, again: false, binding };
      }
      case 'report': {
        const grant = way.kind === 'phone' ? grants.get(way.way) : undefined;
        const check = appSensorReportCheck(input, {
          now: time,
          binding: grant ?? null,
          kept: (sensor) => grant?.readings.find((r) => r.sensor === sensor) ?? null,
        });
        if (check.do === 'refuse') return refuse(check.why);
        if (!grant) return refuse('unknown_ref');
        const kept = check.keep.map((r) => r.sensor);
        grant.readings = [
          ...grant.readings.filter((r) => !kept.includes(r.sensor)),
          ...check.keep.map((r) => ({ ...r, fresh: true })),
        ];
        return { status: 'reported', binding: input.binding, kept, ignored: [...check.ignored] };
      }
      case 'revoke': {
        const { request, binding } = input;
        const prior = receipts.get(request);
        if (prior && prior.action !== 'revoke') return refuse('request_reused');
        const grant = Array.from(grants.values()).find((g) => g.binding === binding);
        const check = appSensorRevokeCheck(input, { earlier: prior?.binding ?? null, holds: () => !!grant });
        if (check.do === 'refuse') return refuse(check.why);
        if (check.do === 'revoke' && grant) {
          grants.delete(grant.way);
          receipts.set(request, { action: 'revoke', binding });
          changed(person, grant.audience === 'household');
        }
        return { status: 'revoked', binding, request, again: check.do === 'again' };
      }
    }
  }

  return {
    answer,
    expire: () => expire(now()),
    forget(person: string, way?: string) {
      if (!way) residents.delete(person);
      else {
        const resident = residents.get(person);
        resident?.grants.delete(way);
        for (const [key, receipt] of resident?.receipts ?? [])
          if (receipt.action === 'bind' && receipt.grant.way === way) resident?.receipts.delete(key);
      }
    },
  };
}
