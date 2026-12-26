import { canonicalJson } from '@whombat/core';
import {
  HOME_DEVICE_GUIDE_MINOR,
  type HomeCallInput,
  type OperationReviewOf,
  type RuleDetail,
  type RuleDraft,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_DEVICE_GUIDE_WORDS } from '../i18n/messages/homeDeviceGuide';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import { homeRuleCanSet, homeRuleWouldOpen, homeTarget } from './homeSnapshot';
import { homeOperationReviewRead, readHomeOperationReview } from './operationReview';

export const guideWords = (locale?: string | null) => clientTree(locale, HOME_DEVICE_GUIDE_WORDS);
export function deviceGuideAvailable(state: HomeConnectionState) {
  return (
    state.phase === 'open' &&
    state.route === 'home_network' &&
    state.you?.role === 'owner' &&
    state.api.major === 2 &&
    state.api.minor >= HOME_DEVICE_GUIDE_MINOR
  );
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Device review changed');
}

export interface Visit {
  api: HomeAppApi;
  current: () => boolean;
}
interface Routine {
  device: string;
  value: string;
  on: boolean;
  input: HomeCallInput<'rules.draft'>;
  binding: string;
}
export interface DraftReview {
  routine: Routine;
  draft: string;
  digest: string;
}
export interface SavedReview {
  routine: Routine;
  rule: string;
  changed: string;
}
export interface TestReview extends SavedReview {
  digest: string;
  already: boolean;
  next: string | null;
}

function same(r: RuleDraft | RuleDetail, p: Routine) {
  return (
    r.name === p.input.name &&
    canonicalJson(r.body) === canonicalJson(p.input.body) &&
    r.takesOver.length === 0 &&
    r.sets.length === 1 &&
    r.sets[0] === p.value
  );
}
async function binding({ api, current }: Visit, device: string, value: string, on: boolean) {
  check(current());
  const page = await api.call('device', { device });
  const v = page.values.find((v) => v.id === value);
  const target = v && homeTarget(page, v);
  check(
    current() &&
      target &&
      target.device === device &&
      target.kind === 'light' &&
      target.range.kind === 'on' &&
      page.health?.state !== 'not_responding' &&
      homeRuleCanSet(target) &&
      !homeRuleWouldOpen(target, on),
  );
  return target.binding;
}
async function review(visit: Visit, p: Routine, of: OperationReviewOf) {
  const read = await readHomeOperationReview(visit.api, of, { stillCurrent: visit.current, restarts: 0 });
  check(read.status === 'review');
  const r = read.review;
  const [effect] = r.effects;
  check(
    r.complete &&
      r.accepts &&
      r.grant &&
      homeOperationReviewRead(r) &&
      !r.together.length &&
      !r.counts.issues &&
      r.counts.writes === 1 &&
      r.effects.length === 1 &&
      effect?.kind === 'write' &&
      effect.path === 'actions[0]' &&
      !effect.when.length &&
      !effect.inScene &&
      !effect.issue &&
      effect.device === p.device &&
      effect.value === p.value &&
      effect.operation === 'switch' &&
      effect.terms?.privilege === 'everyday' &&
      r.grant.operations.length === 1 &&
      r.grant.operations[0]?.operation === 'switch',
  );
  return r.digest;
}
export async function previewGuideRoutine(
  visit: Visit,
  device: string,
  value: string,
  on: boolean,
  name: string,
): Promise<DraftReview> {
  const pinned = await binding(visit, device, value, on);
  const input: Routine['input'] = {
    name: name.slice(0, 80).trim(),
    body: {
      kind: 'steps',
      when: [{ on: 'time', at: on ? '19:00' : '22:00' }],
      onlyIf: [],
      do: [{ do: 'set', device, control: value.slice(device.length + 1), value: on }],
      until: null,
    },
    takesOver: [],
  };
  const routine = { device, value, on, input, binding: pinned };
  check(visit.current());
  const d = await visit.api.call('rules.draft', input);
  check(!d.rule && d.by.who === 'person' && d.willBe === 'off' && same(d, routine));
  return { routine, draft: d.draft, digest: await review(visit, routine, { of: 'draft', draft: d.draft }) };
}
export async function saveGuideRoutine(
  visit: Visit,
  { routine: p, draft, digest }: DraftReview,
): Promise<SavedReview> {
  check((await binding(visit, p.device, p.value, p.on)) === p.binding);
  check((await review(visit, p, { of: 'draft', draft })) === digest && visit.current());
  const saved = await visit.api.call('rules.save', { draft, reviewed: digest });
  check(!saved.on && !saved.accepted && !saved.group && same(saved, p));
  return { routine: p, rule: saved.rule, changed: canonicalJson(saved.changed) };
}
export async function testGuideRoutine(visit: Visit, saved: SavedReview): Promise<TestReview> {
  const { routine: p, rule, changed } = saved;
  check((await binding(visit, p.device, p.value, p.on)) === p.binding);
  const r = await visit.api.call('rule', { rule });
  check(
    visit.current() &&
      r.rule === rule &&
      !r.on &&
      !r.problem &&
      !r.group &&
      !r.burst &&
      same(r, p) &&
      canonicalJson(r.changed) === changed,
  );
  const out = await visit.api.call('rules.workshop', {
    action: 'dry_run',
    of: { of: 'rule', rule },
    part: 'do',
  });
  check(out.status === 'dry_run');
  const d = out.dryRun;
  const [c] = d.changes;
  check(
    d.sent === 0 &&
      d.would === 'off' &&
      d.of.of === 'rule' &&
      d.of.rule === rule &&
      d.part === 'do' &&
      d.triggers.length === 1 &&
      d.triggers[0]?.permitted &&
      d.changes.length === 1 &&
      !d.changesMore &&
      c?.device === p.device &&
      c.value === p.value &&
      c.wanted.kind === 'on' &&
      c.wanted.on === p.on &&
      (c.expect === 'change' || c.expect === 'already'),
  );
  return {
    ...saved,
    digest: await review(visit, p, { of: 'rule', rule }),
    already: c.expect === 'already',
    next: d.triggers[0].next,
  };
}
export async function enableGuideRoutine(visit: Visit, test: TestReview) {
  const fresh = await testGuideRoutine(visit, test);
  check(fresh.digest === test.digest && visit.current());
  const result = await visit.api.call('rules.switch', { rule: test.rule, on: true, reviewed: test.digest });
  check(
    result.rule === test.rule &&
      result.on &&
      result.accepted?.named &&
      result.accepted.review === test.digest,
  );
}
