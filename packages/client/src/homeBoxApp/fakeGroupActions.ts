/** Group reviews and actions share the same box, clock and channel picker. */

import { HOME_API as HOME_API_1 } from '@whombat/home-api';
import {
  type ChannelRow,
  type ControlInput,
  type ControlOutput,
  channelWrites,
  GROUP_ACTION_CONFIRM_SECONDS,
  GROUP_ACTION_RESULTS_KEPT_SECONDS,
  GROUP_ACTION_SKIPS_MAX,
  type GroupActionMemberFacts,
  type GroupActionPreviewInput,
  type GroupActionRan,
  type GroupActionsInput,
  type GroupActionsOutput,
  type GroupActionsRefusal,
  type GroupActionWrite,
  type GroupMember,
  groupActionBound,
  groupActionCheck,
  groupActionMemberRequest,
  groupActionOutcomeOf,
  groupActionRunCheck,
  groupExpansionSteps,
  groupStepsDrift,
  type HomeError,
  type HomeLiveMessage,
  type Reading,
  type ValueRange,
  wantedReading,
} from '@whombat/home-api/v2';
import { GROUP_ACTION_EXAMPLES as examples, GROUP_MEMBERS } from '@whombat/home-api/v2/examples';
import type { FakeHomeBox } from '../homeBox/fake';
import type { createDemoGroups } from './fakeGroups';

type Groups = ReturnType<typeof createDemoGroups>;
type Owner = Parameters<Groups['current']>[0];
type Preview = GroupActionPreviewInput & { person: string; bound: string; confirm: string; expires: number };
type Target = { value: string; range: ValueRange };
type Control = (input: ControlInput) => Promise<ControlOutput | HomeError>;
type Inventory = (value: string) => Reading | null | undefined;
const on: ValueRange = { kind: 'on' };
const percent: ValueRange = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' };

function selected(channel: ChannelRow | null): Target[] {
  if (!channel || !channelWrites(channel.writer) || channel.identity.match !== 'exact') return [];
  const { value, terms } = channel;
  if (terms.valueType === 'boolean') return [{ value, range: on }];
  if (terms.valueType === 'number' && terms.unit === '%' && terms.step && terms.range)
    return [{ value, range: { kind: 'number', ...terms.range, step: terms.step, unit: terms.unit } }];
  return [];
}

export function createDemoGroupActions(
  now: () => string,
  emit: (message: HomeLiveMessage) => void,
  groups: Groups,
  home: FakeHomeBox,
  paused: () => boolean,
) {
  const inventory: Inventory = (value) =>
    home.homeState?.devices.find((d) => d.id === value.split('.')[0])?.values.find((v) => v.id === value)
      ?.reading;
  const control: Control = async (input) => {
    const { body } = await home.call({ api: HOME_API_1, lang: 'en', call: 'control', input });
    const result = body as { ok: true; output: ControlOutput } | { ok: false; error: HomeError };
    return result.ok ? result.output : result.error;
  };
  const tokens = new Map<string, Preview>();
  const runs = new Map<string, { confirm: string; at: number; answer: Promise<GroupActionRan> }>();
  // The group examples add lights and switches beyond the device pages. Bind a value to just
  // one inventory at setup so deleting a device can never bring a copy of it back.
  const targets = new Map<string, Target[]>();
  const simulated = new Map<string, Reading | null>();
  function add(member: string, value: string, range: ValueRange, reading: Reading | null) {
    targets.set(member, [...(targets.get(member) ?? []), { value, range }]);
    if (inventory(value) === undefined) simulated.set(value, reading);
  }
  for (const sample of [examples.preview, examples.dim, examples.study, examples.expand])
    for (const w of sample.output.writes)
      add(w.member, w.value, typeof w.to === 'boolean' ? on : percent, w.now);
  for (const { value } of GROUP_MEMBERS.kitchenArea) add(value, value, on, null);
  add('study-lock.on', 'study-lock.on', on, null);
  add('kitchen-ceiling.on', 'kitchen-ceiling.level', percent, null);
  const read = (value: string) => (simulated.has(value) ? simulated.get(value) : inventory(value));
  function memberTargets(m: GroupMember, channel: (value: string) => ChannelRow | null) {
    if (!m.value) return [];
    const fixture = targets.get(m.value);
    if (fixture) return fixture;
    const picked = selected(channel(m.value));
    for (const { value } of picked) if (read(value) === undefined) simulated.set(value, null);
    return picked;
  }

  async function send(w: GroupActionWrite, request: string): Promise<GroupActionRan['outcomes'][number]> {
    const { member, value, device, control: word, to } = w;
    const base = { member, value, request };
    if (!simulated.has(value)) {
      const answer = await control({ device, control: word, value: to, request });
      if ('code' in answer) return { ...base, ...groupActionOutcomeOf(answer), reading: null };
      return { ...base, result: answer.outcome, failure: null, reading: answer.reading };
    }
    // The reading lamp's dimmer is offline. Its switch has no report in the group-only fixture.
    if (value === 'living-reading-lamp.brightness')
      return { ...base, result: 'failed', failure: 'unreachable', reading: null };
    if (value === 'living-reading-lamp.on')
      return { ...base, result: 'not_confirmed', failure: null, reading: null };
    const reading = wantedReading(typeof to === 'boolean' ? on : percent, to);
    if (!reading) return { ...base, result: 'failed', failure: 'out_of_range', reading: null };
    simulated.set(value, reading);
    emit({
      kind: 'values',
      at: now(),
      changes: [{ value, device, reading, compare: 'not_compared', request, confirmed: true }],
    });
    return { ...base, result: 'confirmed', failure: null, reading };
  }

  return async function answer(input: GroupActionsInput, owner: Owner): Promise<GroupActionsOutput> {
    const { revision, find, channel } = groups.current(owner);
    const refuse = (why: GroupActionsRefusal) => ({ status: 'refused', why, revision }) as const;
    const { person } = owner;
    const time = Date.parse(now());
    for (const [key, run] of runs)
      if (run.at + GROUP_ACTION_RESULTS_KEPT_SECONDS * 1000 <= time) runs.delete(key);
    const key = 'request' in input ? JSON.stringify([person, input.request]) : '';
    const earlier = runs.get(key);
    if (input.action === 'result') {
      if (!earlier) return refuse('unknown_request');
      const answer = await earlier.answer;
      const outcomes = answer.outcomes.map((o) => {
        if (o.result === 'failed') return o;
        const reading = read(o.value) ?? null;
        if (!reading || reading.kind === 'presence')
          return { ...o, reading: null, result: 'not_confirmed' as const };
        if (o.result === 'confirmed' && JSON.stringify(o.reading) !== JSON.stringify(reading))
          return { ...o, reading, result: 'overridden' as const };
        return { ...o, reading };
      });
      return { ...answer, again: true, checked: now(), outcomes };
    }
    if (input.action === 'drift') {
      const g = find(input.group);
      if (!g) return refuse('unknown_ref');
      const members = g.members.map((m) => {
        const values = memberTargets(m, channel)
          .filter((t) => read(t.value) !== undefined)
          .map((t) => t.value);
        return {
          member: m.value,
          change: m.change.change,
          write: values.length ? m.write : ('none' as const),
          values: values.length ? values : m.value ? [m.value] : [],
        };
      });
      const drift = groupStepsDrift(input.steps, members);
      return {
        status: 'drift',
        revision,
        group: input.group,
        version: g.row.version,
        steps: [...drift.steps],
        uncovered: drift.uncovered,
      };
    }
    function check(ask: GroupActionPreviewInput | Extract<GroupActionsInput, { action: 'expand' }>) {
      const g = find(ask.group);
      const members: GroupActionMemberFacts[] = (g?.members ?? []).map((m) => {
        const target = memberTargets(m, channel).find(
          (t) => (t.range.kind === 'on' ? 'power' : 'brightness') === ask.set.action,
        );
        const reading = target && read(target.value);
        return {
          ...m,
          member: m.value,
          change: m.change.change,
          now: reading ?? null,
          channel: target ? { ...target, changed: reading === undefined, may: 'writes' } : null,
        };
      });
      return groupActionCheck(ask, {
        revision,
        group: g?.row ?? null,
        members,
        paused: input.action !== 'run' && paused(),
      });
    }
    if (input.action === 'run') {
      const { confirm, request } = input;
      const pending = tokens.get(confirm);
      const checked = pending && check(pending);
      const plan = checked?.do === 'answer' ? checked.plan : null;
      const bound =
        pending && plan ? groupActionBound(pending.group, pending.version, pending.set, plan.writes) : '';
      const run = groupActionRunCheck(input, {
        person,
        revision,
        now: time,
        paused: paused(),
        earlier: earlier?.confirm ?? null,
        pending: pending ?? null,
        bound,
      });
      if (run.do === 'refuse') return refuse(run.why);
      if (run.do === 'again' && earlier) return { ...(await earlier.answer), again: true };
      if (!pending || !plan) return refuse('stale');
      tokens.delete(confirm);
      const { group, version, set } = pending;
      const at = now();
      // A second session can retry while the first is still awaiting a device report.
      const result = Promise.resolve().then(async () => {
        const outcomes: GroupActionRan['outcomes'] = [];
        for (const [i, w] of plan.writes.entries()) {
          const id = groupActionMemberRequest(request, i);
          const current = groups.current(owner);
          if (paused() || current.revision !== revision) {
            outcomes.push({
              member: w.member,
              value: w.value,
              request: id,
              result: 'failed',
              failure: paused() ? 'paused' : 'not_controllable',
              reading: null,
            });
            continue;
          }
          outcomes.push(await send(w, id));
        }
        const answer: GroupActionRan = {
          status: 'ran',
          request,
          again: false,
          group,
          version,
          set,
          at,
          checked: now(),
          outcomes,
          skipped: plan.skipped.length,
        };

        emit({ kind: 'changed', what: ['devices'] });
        return answer;
      });
      runs.set(key, { confirm, at: time, answer: result });
      return result;
    }
    const checked = check(input);
    if (checked.do === 'refuse') return refuse(checked.why);
    const { writes, skipped } = checked.plan;
    const { group, version, set } = input;
    const details = {
      revision,
      group,
      version,
      set,
      writes: [...writes],
      skipped: skipped.slice(0, GROUP_ACTION_SKIPS_MAX),
      skippedMore: Math.max(0, skipped.length - GROUP_ACTION_SKIPS_MAX),
    };
    if (input.action === 'expand')
      return { status: 'expansion', ...details, steps: groupExpansionSteps(writes) };
    for (const [id, p] of tokens) if (p.expires <= time) tokens.delete(id);
    const confirm = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    const expires = time + GROUP_ACTION_CONFIRM_SECONDS * 1000;
    tokens.set(confirm, {
      ...input,
      person,
      confirm,
      expires,
      bound: groupActionBound(group, version, set, writes),
    });
    return { status: 'preview', ...details, confirm, expires: new Date(expires).toISOString() };
  };
}
