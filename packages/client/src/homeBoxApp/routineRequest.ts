/** A small, offline vocabulary. Match the entire request, including every condition. Text never becomes a call. */
import { HOME_TARGETS_MINOR, targetRequestFits } from '@whombat/home-api/v2';
import {
  HOME_PLACE_MODES,
  type HomeEditorChoices,
  type HomeRuleEditorWords,
  type HomeRuleForm,
  type HomeWhenForm,
  homeRuleInput,
} from '../homeBox/ruleEditor';
import type { HomeAppApi } from './api';
import { houseCurrent, houseHomeNow, housePermissions, houseTargetList, readHouseTargets } from './household';
import { fillWords } from './words';

function normal(text: string) {
  return text.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
}

export function routineRequest(text: string) {
  if (text.length > 300) return null;
  let rest = normal(text).replace(/[.!]$/u, '');
  const guests =
    /,? (?:unless (?:we have guests|guests are here)|tenzij (?:we gasten hebben|er gasten zijn))$/u;
  const skipGuests = guests.test(rest);
  rest = rest.replace(guests, '');
  const mode =
    / and (?:switch to|set (?:the )?mode to) away$| en (?:schakel over naar|zet de modus op) afwezig$/u;
  const away = mode.test(rest);
  rest = rest.replace(mode, '');
  const start =
    /^(when (?:the last (?:person|resident) leaves|everyone leaves|someone arrives)|als (?:de laatste(?: persoon| bewoner)? vertrekt|iedereen weg is|iemand thuiskomt)|(?:at|om) (?:[01]\d|2[0-3]):[0-5]\d|at sun(?:rise|set)|bij zons(?:opkomst|ondergang)),? /u.exec(
      rest,
    );
  if (!start) return null;
  const trigger = start[1] ?? '';
  const when: HomeWhenForm =
    trigger.startsWith('when ') || trigger.startsWith('als ')
      ? /arrives|thuiskomt/u.test(trigger)
        ? { on: 'presence', who: 'anyone', change: 'arrives' }
        : { on: 'presence', who: 'everyone', change: 'leaves' }
      : trigger.includes(':')
        ? { on: 'time', at: trigger.slice(-5), days: [] }
        : {
            on: 'sun',
            event: /sunrise|zonsopkomst/u.test(trigger) ? 'sunrise' : 'sunset',
            offset: 0,
            days: [],
          };
  const action = rest.slice(start[0].length);
  const en = /^(?:turn|switch) (on|off) (?:the )?(?:(.+) lights|lights in (?:the )?(.+))$/u.exec(action);
  const nl =
    /^(?:doe|zet|schakel) (?:de |het )?(?:lampen|lichten|licht) in (?:de |het )?(.+) (aan|uit)$/u.exec(
      action,
    );
  const room = en?.[2] ?? en?.[3] ?? nl?.[1];
  if (!room || /[,;.!?]|\b(?:except|unless|but|not|and|or|tenzij|niet|behalve|maar|en|of)\b/u.test(room))
    return null;
  return { room, when, on: en?.[1] === 'on' || nl?.[2] === 'aan', skipGuests, away };
}

type Words = HomeRuleEditorWords['request'];
export type RoutineProblem = 'unsupported' | 'room' | 'lights' | 'sharing' | 'changed';
export interface RoutineReview {
  form: HomeRuleForm;
  lines: string[];
  current: (choices: HomeEditorChoices) => Promise<boolean>;
}
export async function reviewRoutine(
  api: HomeAppApi,
  minor: number,
  choices: HomeEditorChoices,
  text: string,
  w: Words,
  clock = Date.now,
): Promise<RoutineReview | RoutineProblem> {
  const request = routineRequest(text);
  if (!request) return 'unsupported';
  const session = api.reviewSession?.();
  if (!session || minor < HOME_TARGETS_MINOR) return 'changed';
  const start = clock();
  const valid = () => session() && clock() >= start && clock() - start < 600_000;
  const { when, on, skipGuests, away, room: roomName } = request;
  async function resolve(options: HomeEditorChoices) {
    if (!valid()) return 'changed' as const;
    const rooms = options.rooms.filter((r) => r.id && r.name && normal(r.name) === roomName);
    const room = rooms[0];
    if (rooms.length !== 1 || !room?.name || !room.id) return 'room' as const;
    const sharing =
      when.on === 'presence' ? (await api.call('presence', {})).people.map((p) => p.person).sort() : null;
    if (sharing && !sharing.length) return 'sharing' as const;
    if (!valid()) return 'changed' as const;
    const roomId = room.id;
    const page = await api.call('room', { room: roomId });
    if (page.room.id !== roomId || normal(page.room.name) !== roomName || !valid()) return 'changed' as const;
    const house = await readHouseTargets(
      (after) => api.call('targets', { room: roomId, ...(after ? { after } : {}) }),
      clock,
    );
    if (!valid() || !houseCurrent(minor, house, clock()) || !housePermissions(house)?.configure)
      return 'changed' as const;
    const lights = houseTargetList(house).filter((t) => t.room === room.id && t.kind === 'light');
    if (!lights.length || lights.length !== page.tiles.lights?.of) return 'lights' as const;
    const steps: HomeRuleForm['do'] = [];
    const observed = [];
    const labels = [];
    const devices = page.groups.flatMap((g) => g.devices);
    const policy = housePermissions(house)?.policy;
    const now = houseHomeNow(house, clock());
    for (const t of lights) {
      const value = t.channels.power ? options.value(t.channels.power) : null;
      const device = devices.find((d) => d.id === t.device && d.room === roomId && d.kind === 'light');
      const control = device && [device.main, ...device.more].find((v) => v?.id === t.channels.power);
      if (
        !value?.writable ||
        value.device !== t.device ||
        value.range?.kind !== 'on' ||
        !control?.writable ||
        control.range?.kind !== 'on' ||
        control.reading?.kind !== 'on' ||
        device?.health?.state === 'not_responding' ||
        device?.maker === 'connector' ||
        (control.lastSet && control.lastSet.state !== 'confirmed') ||
        t.hold ||
        t.state.basis !== 'measured' ||
        t.state.reading.kind !== 'on' ||
        t.state.reading.on !== control.reading.on ||
        t.state.freshness.state !== 'fresh' ||
        Date.parse(t.state.freshness.at) > now ||
        Date.parse(t.state.freshness.validUntil) <= now
      )
        return 'lights' as const;
      // 'existing' is the read-only equipment projection. Only the ordinary room value and
      // rules.draft grant an editor a writable step. Never call targets.choose or control.
      if (policy === 'existing') {
        if (
          t.unavailable !== 'unsupported' ||
          t.handover.state !== 'unknown' ||
          t.dependencies.length ||
          !t.capabilities.some((c) => c.action === 'power' && c.range.kind === 'on' && c.permission === 'off')
        )
          return 'lights' as const;
      } else if (
        !t.capabilities.some((c) => c.action === 'power' && c.permission === 'allowed') ||
        !targetRequestFits(
          t,
          {
            request: 'routine-preview',
            target: t.target,
            revision: t.revision,
            choice: { kind: 'set', intent: { action: 'power', value: on } },
          },
          now,
        )
      )
        return 'lights' as const;
      observed.push([control.id, control.since, control.reading.on, control.lastSet?.request]);
      labels.push(
        lights.some((other) => other !== t && t.name === other.name)
          ? t.name + ' (' + control.name + ')'
          : t.name,
      );
      steps.push({ do: 'set', device: t.device, control: value.word, value: on });
    }
    if (new Set(labels.map(normal)).size !== lights.length) return 'lights' as const;
    if (away) steps.push({ do: 'mode', to: 'away' });
    const form: HomeRuleForm = {
      name: fillWords(on ? w.on : w.off, { room: room.name }).slice(0, 80),
      when: [when],
      onlyIf: skipGuests ? [{ if: 'mode', is: [...HOME_PLACE_MODES], guests: false }] : [],
      do: steps,
      until: null,
      takesOver: [],
    };
    if (!homeRuleInput(form, { choices: options }).ok) return 'lights' as const;
    const lines = [
      ...(when.on === 'presence' ? [when.change === 'leaves' ? w.departure : w.presence] : []),
      fillWords(on ? w.turnOn : w.turnOff, { lights: labels.join(', ') }),
      ...(away ? [w.away] : []),
      ...(skipGuests ? [w.guests] : []),
      w.save,
    ];
    const binding = JSON.stringify([
      room.id,
      sharing,
      policy,
      labels,
      observed,
      lights.map((t) => [t.target, t.revision, t.channels.power, t.name]),
      form,
    ]);
    return { binding, form, lines };
  }
  try {
    const first = await resolve(choices);
    if (typeof first === 'string') return first;
    return {
      form: first.form,
      lines: first.lines,
      current: async (options) => {
        try {
          const next = await resolve(options);
          return typeof next !== 'string' && next.binding === first.binding;
        } catch {
          return false;
        }
      },
    };
  } catch {
    return 'changed';
  }
}
