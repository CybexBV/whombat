/**
 * Copying a routine into another room (Home API 2.20) on a home the person set up themselves: the fake world's new home
 * (`createFakeHomeRules`' `seeded: false`). A routine of steps whose values all belong to one room's devices can be
 * copied to any other room. Each value it reads or sets is a slot, and the new room's values of the same kind of device
 * and the same control are its candidates; none is picked for the person. The review says what the copy would do there,
 * a save keeps it switched off, and undo takes back exactly that copy while nobody changed it. A routine with a scene, a
 * player or a value outside its room isn't offered: the Home box couldn't map it.
 */
import { controlValueFits, deviceOfValue } from '@whombat/home-api';
import type {
  RuleBody,
  RuleDetail,
  RuleDo,
  RuleIf,
  RuleReuseInput,
  RuleReuseOutput,
  RuleWhen,
} from '@whombat/home-api/v2';
import type { FakeDeviceSpec, FakeHomeState } from './fakeHome';
import type { FakeRulesAnswer } from './fakeRules';

type Steps = Extract<RuleBody, { kind: 'steps' }>;
type Room = { room: string; name: string };

interface Slot {
  value: string;
  read: boolean;
  write: boolean;
}

/** How long a review holds, as the Home box's do. */
const REVIEW_MS = 30_000;

/** Every value a routine reads or sets, once each in the order it names them; null when one of its steps can't move. */
function slotsOf(body: Steps): Slot[] | null {
  const slots = new Map<string, Slot>();
  const use = (value: string, as: 'read' | 'write') => {
    const slot = slots.get(value) ?? { value, read: false, write: false };
    slot[as] = true;
    slots.set(value, slot);
  };
  const ifs = (cond: RuleIf) => {
    if (cond.if === 'value') use(cond.value, 'read');
    else if (cond.if === 'any') cond.of.forEach(ifs);
  };
  for (const when of [...body.when, ...(body.until ? [body.until.when] : [])])
    if (when.on === 'value') use(when.value, 'read');
    // A button is on one wall: nothing in another room is that button.
    else if (when.on === 'button') return null;
  body.onlyIf.forEach(ifs);
  for (const step of [...body.do, ...(body.until?.do ?? [])]) {
    if (step.do === 'set') use(`${step.device}.${step.control}`, 'write');
    // A scene keeps its own room's values, a player and a room-off step their own room: none is the routine's to move.
    else if (step.do === 'scene' || step.do === 'media' || step.do === 'room_off') return null;
  }
  return [...slots.values()];
}

/** The routine with each mapped value replaced, everything else exactly as it was. */
function remap(body: Steps, map: ReadonlyMap<string, string>): Steps {
  const value = (id: string) => map.get(id) ?? id;
  const when = (w: RuleWhen): RuleWhen => (w.on === 'value' ? { ...w, value: value(w.value) } : w);
  const cond = (c: RuleIf): RuleIf =>
    c.if === 'value'
      ? { ...c, value: value(c.value) }
      : c.if === 'any'
        ? { ...c, of: c.of.map((one) => cond(one) as typeof one) }
        : c;
  const step = (d: RuleDo): RuleDo => {
    if (d.do !== 'set') return d;
    const to = map.get(`${d.device}.${d.control}`);
    if (!to) return d;
    const device = deviceOfValue(to);
    return { ...d, device, control: to.slice(device.length + 1) };
  };
  return {
    ...body,
    when: body.when.map(when),
    onlyIf: body.onlyIf.map(cond),
    do: body.do.map(step),
    ...(body.until ? { until: { when: when(body.until.when), do: body.until.do.map(step) } } : {}),
  };
}

export interface FakeRoomReuseOptions {
  home: FakeHomeState;
  rules: Map<string, RuleDetail>;
  now: () => Date;
  id: (prefix: string) => string;
  /** The routine's sentence as the Home box says it, or null when it couldn't read a device it names. */
  describe: (body: Steps) => Promise<string | null>;
  changed: (rule: string, removed: boolean) => void;
}

/** `rules.reuse` on the fake world's new home, for owners and admins (the caller checks who may). */
export function fakeRoomReuse(options: FakeRoomReuseOptions) {
  const { home, rules, now } = options;
  const reviews = new Map<
    string,
    { person: string; until: number; rule: string; room: string; name: string; map: Map<string, string> }
  >();
  const undos = new Map<string, { person: string; copy: RuleDetail }>();

  const deviceOf = (value: string): FakeDeviceSpec | undefined =>
    home.devices.find((d) => d.id === deviceOfValue(value) && d.values.some((v) => v.id === value));
  const roomOf = (room: string): Room | null => {
    const found = home.rooms.find((r) => r.id === room);
    return found ? { room: found.id, name: found.name } : null;
  };
  /** A value as the picker names it: its device, and its own name where that differs. */
  const label = (value: string) => {
    const device = deviceOf(value);
    const own = device?.values.find((v) => v.id === value);
    if (!device || !own) return null;
    return { value, name: device.name === own.name ? own.name : `${device.name} · ${own.name}` };
  };
  /** The routine as a copy's source: its slots and its one room, or null when it can't be copied. */
  const source = (rule: RuleDetail) => {
    if (rule.kind !== 'steps' || rule.body.kind !== 'steps') return null;
    const slots = slotsOf(rule.body);
    if (!slots?.length || slots.length > 64) return null;
    const rooms = new Set(slots.map((s) => deviceOf(s.value)?.room ?? null));
    const [only] = [...rooms];
    const origin = rooms.size === 1 && only ? roomOf(only) : null;
    if (!origin) return null;
    return {
      slots,
      origin,
      info: { rule: rule.rule, name: rule.name, origin, lastSuccess: null },
    };
  };
  /** Whether another routine already sets this value: a copy would fight it. */
  const taken = (value: string) => [...rules.values()].some((r) => r.sets.includes(value));
  /** The new room's values that can stand in for a slot's: the same kind of device, the same control, read or set. */
  const candidates = (slot: Slot, room: string) => {
    const from = deviceOf(slot.value);
    const own = from?.values.find((v) => v.id === slot.value);
    if (!from || !own) return [];
    const word = slot.value.slice(from.id.length + 1);
    return home.devices
      .filter((d) => d.room === room && d.kind === from.kind)
      .flatMap((d) => {
        const v = d.values.find((x) => x.id === `${d.id}.${word}`);
        if (!v || v.reading?.kind !== own.reading?.kind) return [];
        if (slot.write && (!v.writable || !v.range || v.range.kind !== own.range?.kind)) return [];
        const named = label(v.id);
        return named ? [{ ...named, conflict: slot.write && taken(v.id) }] : [];
      });
  };
  const reply = (output: RuleReuseOutput): FakeRulesAnswer => ({ ok: true, output });
  const expired = (): FakeRulesAnswer => ({ ok: false, error: { code: 'expired' } });
  const invalid = (path: string): FakeRulesAnswer => ({
    ok: false,
    error: { code: 'invalid_input', paths: [path] },
  });
  /** The routine and the room a person picked, checked again on every step. */
  const pick = (ruleId: string, room: string) => {
    const rule = rules.get(ruleId);
    const from = rule ? source(rule) : null;
    const destination = roomOf(room);
    if (!rule || !from || !destination) return null;
    return { rule, from, destination };
  };

  return async (ask: RuleReuseInput, person: string): Promise<FakeRulesAnswer> => {
    switch (ask.action) {
      case 'list': {
        const sources = [...rules.values()]
          .sort((a, b) => a.rule.localeCompare(b.rule))
          .filter((r) => !ask.after || r.rule.localeCompare(ask.after) > 0)
          .flatMap((r) => {
            const from = source(r);
            return from ? [from.info] : [];
          });
        return reply({
          status: 'list',
          sources: sources.slice(0, 32),
          rooms: home.rooms.map((r) => ({ room: r.id, name: r.name })),
          next: sources.length > 32 ? (sources[31]?.rule ?? null) : null,
        });
      }
      case 'targets': {
        const picked = pick(ask.rule, ask.room);
        if (!picked) return expired();
        if (picked.destination.room === picked.from.origin.room) return invalid('room');
        const slots = picked.from.slots.map((slot) => {
          const from = label(slot.value);
          return from
            ? { from, read: slot.read, write: slot.write, candidates: candidates(slot, ask.room) }
            : null;
        });
        if (slots.some((s) => s === null)) return expired();
        return reply({
          status: 'targets',
          source: picked.from.info,
          destination: picked.destination,
          slots: slots.flatMap((s) => (s ? [s] : [])),
        });
      }
      case 'preview': {
        const { edit } = ask;
        const picked = pick(edit.rule, edit.room);
        if (!picked) return expired();
        if (picked.destination.room === picked.from.origin.room) return invalid('edit.room');
        const map = new Map(edit.mapping.map((m) => [m.from, m.to]));
        const slots = picked.from.slots;
        // Every value mapped once, each to one of its own candidates in the new room, none twice.
        if (
          map.size !== edit.mapping.length ||
          map.size !== slots.length ||
          new Set(map.values()).size !== map.size ||
          !slots.every((s) => candidates(s, edit.room).some((c) => c.value === map.get(s.value)))
        )
          return invalid('edit.mapping');
        const body = remap(picked.rule.body as Steps, map);
        for (const step of [...body.do, ...(body.until?.do ?? [])]) {
          if (step.do !== 'set') continue;
          const range = deviceOf(`${step.device}.${step.control}`)?.values.find(
            (v) => v.id === `${step.device}.${step.control}`,
          )?.range;
          if (!range || !controlValueFits(range, step.value)) return invalid('edit.mapping');
        }
        const says = await options.describe(body);
        if (!says) return expired();
        const conflicts = slots.flatMap((s) => {
          const to = map.get(s.value) as string;
          return s.write && taken(to) ? [{ why: 'another_routine' as const, value: to }] : [];
        });
        const until = now().getTime() + REVIEW_MS;
        const review = conflicts.length ? null : options.id('review');
        if (review)
          reviews.set(review, {
            person,
            until,
            rule: edit.rule,
            room: edit.room,
            name: edit.name,
            map,
          });
        return reply({
          status: 'preview',
          edit,
          review,
          expires: new Date(until).toISOString(),
          effect: 'routine_off',
          conflicts,
          reuse: {
            source: picked.from.info,
            destination: picked.destination,
            mapping: slots.map((s) => ({
              from: label(s.value) as { value: string; name: string },
              read: s.read,
              write: s.write,
              to: label(map.get(s.value) as string) as { value: string; name: string },
            })),
            lines: [says],
            backoffScope: 'device',
            backoffSeconds: 0,
            cooldownSeconds: 0,
          },
        });
      }
      case 'cancel':
      case 'save': {
        const held = reviews.get(ask.review);
        if (!held || held.person !== person) return expired();
        reviews.delete(ask.review);
        if (ask.action === 'cancel') return reply({ status: 'cancelled' });
        const picked = pick(held.rule, held.room);
        // The routine, the room or a chosen value changed since the review: nothing is saved.
        if (
          !picked ||
          held.until <= now().getTime() ||
          [...held.map.values()].some((to) => taken(to)) ||
          !picked.from.slots.every((s) =>
            candidates(s, held.room).some((c) => c.value === held.map.get(s.value)),
          )
        )
          return expired();
        const body = remap(picked.rule.body as Steps, held.map);
        const says = await options.describe(body);
        if (!says) return expired();
        const stamp = { by: person, at: now().toISOString() };
        const sets = [
          ...new Set(
            [...body.do, ...(body.until?.do ?? [])].flatMap((d) =>
              d.do === 'set' ? [`${d.device}.${d.control}`] : [],
            ),
          ),
        ];
        const copy: RuleDetail = {
          rule: options.id('hr'),
          name: held.name,
          says,
          on: false,
          kind: 'steps',
          rooms: [held.room],
          sets,
          takesOver: [],
          lastRun: null,
          problem: null,
          made: stamp,
          changed: stamp,
          editable: true,
          body,
          settings: [],
          runs: [],
        };
        rules.set(copy.rule, copy);
        options.changed(copy.rule, false);
        const undo = options.id('undo');
        undos.set(undo, { person, copy });
        return reply({ status: 'saved', created: copy.rule, undo });
      }
      case 'undo': {
        const held = undos.get(ask.undo);
        // Only the copy exactly as it was saved: once someone changed or switched it, undo would take their change.
        if (!held || held.person !== person || rules.get(held.copy.rule) !== held.copy) return expired();
        undos.delete(ask.undo);
        rules.delete(held.copy.rule);
        options.changed(held.copy.rule, true);
        return reply({ status: 'undone' });
      }
    }
  };
}
