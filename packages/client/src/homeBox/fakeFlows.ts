/** Home API 2.36 for one made-up box. Its ordinary rules own switches, deletion and operation grants. */
import {
  FLOW_PAGE_MAX,
  FLOW_PROBLEMS_MAX,
  FLOW_SCRIPTS_MAX,
  FLOW_UNDO_MINUTES,
  FLOW_USED_BY_MAX,
  FlowBody,
  type FlowDetail,
  type FlowExpansion,
  type FlowOf,
  type FlowRefusal,
  FlowScript,
  flowDraftAnswer,
  flowExpand,
  flowSaveCheck,
  flowStepsView,
  flowUndoCheck,
  type OperationRefusal,
  type OperationReviewOf,
  RULES_MAX,
  type RuleDetail,
  type RulesFlowsInput,
  type RulesFlowsOutput,
  SCRIPT_PAGE_MAX,
  scriptRemoveCheck,
  scriptSaveCheck,
} from '@whombat/home-api/v2';
import {
  BATH_FLOW,
  EVENING_FLOW,
  FAN_SCRIPT,
  FLOW_EXAMPLES,
  WATER_SCRIPT,
} from '@whombat/home-api/v2/examples';
import { checkHome } from './fakeFlowCheck';
import { exampleReading, type FlowHome, type FlowSubject, preview } from './fakeFlowSteps';
import type { createDemoOperations } from './fakeOperations';

type Person = { person: string; name: string };
type DraftInput = Extract<RulesFlowsInput, { action: 'draft' }>;
type Draft = { input: DraftInput; subject: FlowSubject; person: string; expires: string };
type Saved = Extract<RulesFlowsOutput, { status: 'saved' }>;
type Stored = { detail: FlowDetail; subject: FlowSubject };
type Ticket = { undo: string; person: string; revision: number; until: number } & (
  | { kind: 'flow'; rule: string; before: Stored | undefined }
  | { kind: 'script'; script: string; before: FlowScript | undefined; removed: boolean; callers: Set<Stored> }
);
type Demo = FlowHome & {
  seeded: boolean;
  operations: ReturnType<typeof createDemoOperations>;
  rule(id: string): { on: boolean } | undefined;
  count(): number;
  put(rule: RuleDetail): void;
  remove(id: string): void;
  changed(): void;
};

function refused(
  why: FlowRefusal,
  revision: number | null = null,
  details: Partial<
    Pick<Extract<RulesFlowsOutput, { status: 'refused' }>, 'problems' | 'operation' | 'usedBy'>
  > = {},
): RulesFlowsOutput {
  return { status: 'refused', why, revision, problems: [], usedBy: [], operation: null, ...details };
}

export function createDemoFlows(demo: Demo) {
  const home: FlowHome = {
    ...demo,
    reading: (id) => demo.reading(id) ?? (demo.seeded ? exampleReading(id) : undefined),
  };
  const scripts = new Map<string, FlowScript>();
  const flows = new Map<string, Stored>();
  const drafts = new Map<string, Draft>();
  const tickets = new Map<string, Ticket>();
  const requests = new Map<string, { body: string; answer: Saved }>();
  let sequence = 0;
  function nextId(prefix: string) {
    // A fixed-width base-32 counter keeps drafts distinct from ordinary rule and scene drafts.
    const suffix = (++sequence).toString(32).replace(/[0-9]/g, (d) => 'wxyz234567'.charAt(Number(d)));
    return `${prefix}_flow${suffix.padStart(12, 'w')}`;
  }
  const now = () => Date.parse(home.now());
  const stamp = (who: Person) => ({ by: who.name, at: home.now() });
  const lookup = (id: string) => scripts.get(id) ?? null;
  const on = (id: string) => demo.rule(id)?.on ?? false;
  const missing = (id: string) => refused(demo.rule(id) ? 'not_flow' : 'not_found');
  function draft(id: string) {
    const found = drafts.get(id);
    if (found && Date.parse(found.expires) <= now()) {
      drafts.delete(id);
      return undefined;
    }
    return found;
  }
  function subject(of: OperationReviewOf) {
    return of.of === 'draft'
      ? draft(of.draft)?.subject
      : of.of === 'rule'
        ? flows.get(of.rule)?.subject
        : undefined;
  }
  function callers(id: string) {
    return [...flows.values()].filter((f) => f.detail.scripts.some((s) => s.script === id));
  }
  function behind(f: Stored, id?: string) {
    return f.detail.scripts.some(
      (s) => (!id || id === s.script) && scripts.get(s.script)?.revision !== s.revision,
    );
  }
  function prepare(body: FlowBody, draft: string) {
    const checked = flowExpand(body, lookup);
    const subject = { flow: body, copies: checked.scripts.flatMap((s) => scripts.get(s.script) ?? []) };
    if (!checked.problems.length) {
      const review = demo.operations.build({ of: 'draft', draft }, subject);
      if (review) checkHome(home, subject, checked, review);
    }
    return { subject, checked };
  }
  function put(detail: FlowDetail, subject: FlowSubject, checked: FlowExpansion) {
    const { rule, name } = detail;
    const changed = detail.changed ?? { by: 'Sam', at: home.now() };
    const sets = new Set<string>(),
      rooms = new Set<string>();
    const add = ({ device, control }: { device: string; control: string }) => {
      sets.add(`${device}.${control}`);
      const room = home.room(device);
      if (room) rooms.add(room);
    };
    checked.writes.forEach(add);
    for (const id of checked.scenes) home.scene(id)?.sets.forEach(add);
    flows.set(rule, { detail, subject });
    demo.put({
      rule,
      name,
      says: name,
      kind: 'steps',
      body: flowStepsView(detail.body),
      on: detail.on,
      sets: [...sets],
      rooms: [...rooms].slice(0, 16),
      editable: false,
      takesOver: [],
      lastRun: null,
      problem: null,
      made: changed,
      changed,
      runs: [],
      settings: [],
    });
  }
  if (demo.seeded) {
    for (const source of [FAN_SCRIPT, WATER_SCRIPT]) scripts.set(source.script, FlowScript.parse(source));
    for (const [i, row] of FLOW_EXAMPLES.flows.output.flows.entries()) {
      const body = FlowBody.parse(i === 0 ? BATH_FLOW : EVENING_FLOW);
      const checked = flowExpand(body, lookup);
      const subject = { flow: body, copies: checked.scripts.flatMap((s) => scripts.get(s.script) ?? []) };
      put(
        {
          rule: row.rule,
          name: row.name,
          revision: row.revision,
          on: row.on,
          body,
          scripts: checked.scripts,
          size: checked.size,
          changed: { by: 'Sam', at: home.now() },
        },
        subject,
        checked,
      );
    }
  }
  function answer(input: RulesFlowsInput, who: Person): RulesFlowsOutput {
    const time = now();
    for (const [id, t] of tickets) if (t.until <= time) tickets.delete(id);
    for (const [id, d] of drafts) if (Date.parse(d.expires) <= time) drafts.delete(id);
    const until = time + FLOW_UNDO_MINUTES * 60_000;
    const key = 'request' in input ? JSON.stringify([who.person, input.request]) : '';
    const previous = requests.get(key);
    const body = JSON.stringify(input);
    if (previous)
      return previous.body === body ? { ...previous.answer, again: true } : refused('request_reused');
    function saved(
      value: Saved['saved'],
      change:
        | Omit<Extract<Ticket, { kind: 'flow' }>, 'person' | 'undo' | 'until'>
        | Omit<Extract<Ticket, { kind: 'script' }>, 'person' | 'undo' | 'until'>,
    ): Saved {
      const undo = `${nextId('fu')}ticket`;
      const result: Saved = {
        status: 'saved',
        saved: value,
        again: false,
        undo,
        undoUntil: new Date(until).toISOString(),
      };
      tickets.set(undo, { ...change, person: who.person, undo, until });
      requests.set(key, { body, answer: result });
      demo.changed();
      return result;
    }
    switch (input.action) {
      case 'flows':
      case 'scripts': {
        const start = input.after ? Number(input.after.slice(1)) : 0;
        if (input.after && !/^p\d+$/.test(input.after)) return refused('not_found');
        if (input.action === 'flows') {
          const list = [...flows.values()].slice(start, start + FLOW_PAGE_MAX).map((f) => {
            const { rule, name, revision, body, scripts } = f.detail;
            return {
              rule,
              name,
              on: on(rule),
              revision,
              runs: body.runs,
              calls: scripts.map((s) => s.script),
              behind: behind(f),
            };
          });
          return {
            status: 'flows',
            flows: list,
            next: start + list.length < flows.size ? `p${start + list.length}` : null,
          };
        }
        const list = [...scripts.values()]
          .slice(start, start + SCRIPT_PAGE_MAX)
          .map(({ script, name, revision, runs, params }) => ({
            script,
            name,
            revision,
            runs,
            params: params.length,
            usedBy: callers(script).length,
          }));
        return {
          status: 'scripts',
          scripts: list,
          next: start + list.length < scripts.size ? `p${start + list.length}` : null,
        };
      }
      case 'script': {
        const script = scripts.get(input.script);
        if (!script) return refused('not_found');
        const all = callers(input.script);
        const usedBy = all.slice(0, FLOW_USED_BY_MAX).map((f) => ({
          rule: f.detail.rule,
          name: f.detail.name,
          on: on(f.detail.rule),
          behind: behind(f, input.script),
        }));
        return { status: 'script', script, usedBy, usedByMore: all.length - usedBy.length };
      }
      case 'flow': {
        const f = flows.get(input.rule);
        if (!f) return missing(input.rule);
        return {
          status: 'flow',
          flow: {
            ...f.detail,
            on: on(input.rule),
            scripts: f.detail.scripts.map((s) => ({
              ...s,
              current: scripts.get(s.script)?.revision ?? null,
            })),
          },
        };
      }
      case 'draft': {
        if (input.rule) {
          const old = flows.get(input.rule);
          if (!old) return missing(input.rule);
          if (input.revision !== old.detail.revision) return refused('stale', old.detail.revision);
        }
        const id = nextId('hd');
        const { checked, subject } = prepare(input.body, id);
        const expires = new Date(now() + 900_000).toISOString();
        if (!checked.problems.length) drafts.set(id, { input, subject, person: who.person, expires });
        return flowDraftAnswer(checked, { draft: id, expires });
      }
      case 'dry_run': {
        const of = input.of;
        if (of.of === 'draft' && draft(of.draft)?.person !== who.person) return refused('not_found');
        const copy = subject(of);
        if (!copy) return of.of === 'rule' ? missing(of.rule) : refused('not_found');
        const review = demo.operations.build(of);
        if (!review) return refused('not_found');
        return { status: 'dry_run', dryRun: preview(home, of, copy, review) };
      }
      case 'save': {
        const d = draft(input.draft);
        if (!d || d.person !== who.person) return refused('not_found');
        const { rule: id, revision: seen, name, body } = d.input;
        const before = id ? flows.get(id) : undefined;
        if (id && !before) return missing(id);
        const { checked } = prepare(body, input.draft);
        const of: FlowOf = { of: 'draft', draft: input.draft };
        const review = demo.operations.build(of);
        if (!review) return refused('not_found');
        const result = flowSaveCheck(input, {
          request: null,
          draft: {
            mine: true,
            problems: checked.problems.length,
            rule: before
              ? { flow: true, revision: before.detail.revision, seen: seen ?? 0, on: on(before.detail.rule) }
              : null,
          },
          review: { digest: review.digest, accepted: review.accepts },
        });
        const approval = demo.operations.check(of, input.reviewed);
        if (result.do === 'refuse') {
          if (result.why === 'problems')
            return refused(result.why, null, { problems: checked.problems.slice(0, FLOW_PROBLEMS_MAX) });
          if (result.why === 'review_changed' || result.why === 'not_accepted') {
            const operation: OperationRefusal | null =
              'error' in approval && 'operation' in approval.error
                ? (approval.error.operation ?? null)
                : null;
            if (!operation) throw new Error('Review refusal missing');
            return refused(result.why, null, { operation });
          }
          return refused(result.why, result.why === 'stale' ? before?.detail.revision : null);
        }
        if ('error' in approval) throw new Error('Inconsistent operation review');
        if (!before && demo.count() >= RULES_MAX) return refused('full');
        const rule = id ?? nextId('hr'),
          revision = (seen ?? 0) + 1;
        put(
          {
            rule,
            name,
            on: false,
            revision,
            body,
            scripts: checked.scripts,
            size: checked.size,
            changed: stamp(who),
          },
          d.subject,
          checked,
        );
        approval.commit(rule);
        drafts.delete(input.draft);
        return saved({ kind: 'flow', rule, revision, on: false }, { kind: 'flow', rule, revision, before });
      }
      case 'script.save':
      case 'script.remove': {
        const before = input.script ? scripts.get(input.script) : undefined;
        const used = input.script ? callers(input.script) : [];
        const state = { request: null, current: before ?? null, callers: used.map((f) => f.detail.rule) };
        const result =
          input.action === 'script.save'
            ? scriptSaveCheck(input, { ...state, count: scripts.size, edit: !!input.script })
            : scriptRemoveCheck(input, state);
        if (result.do === 'refuse')
          return refused(result.why, before?.revision ?? null, {
            usedBy: result.why === 'in_use' ? state.callers.slice(0, FLOW_USED_BY_MAX) : [],
          });
        const script = input.script ?? nextId('hp');
        const change = { kind: 'script' as const, script, before, callers: new Set(used) };
        if (input.action === 'script.remove') {
          scripts.delete(script);
          return saved(
            { kind: 'script_removed', script },
            { ...change, revision: input.revision, removed: true },
          );
        }
        const { action: _action, request: _request, ...fields } = input;
        const revision = (before?.revision ?? 0) + 1;
        const stamped = FlowScript.safeParse({ ...fields, script, revision, changed: stamp(who) });
        if (!stamped.success) return refused('full');
        const next = stamped.data;
        const checked = flowExpand(next, (id) => (id === script ? next : lookup(id)));
        const problems = checked.problems.filter((p) => p.why !== 'plain_rule');
        if (problems.length)
          return refused('problems', null, { problems: problems.slice(0, FLOW_PROBLEMS_MAX) });
        scripts.set(script, next);
        return saved({ kind: 'script', script, revision }, { ...change, revision, removed: false });
      }
      case 'undo': {
        const ticket = tickets.get(input.undo);
        if (!ticket || ticket.person !== who.person) return refused('unknown_undo');
        const current =
          ticket.kind === 'flow'
            ? flows.get(ticket.rule)?.detail.revision
            : ticket.removed
              ? ticket.revision
              : scripts.get(ticket.script)?.revision;
        const newCallers =
          ticket.kind === 'script'
            ? callers(ticket.script)
                .filter((f) => !ticket.callers.has(f))
                .map((f) => f.detail.rule)
            : [];
        const result = flowUndoCheck(input, {
          person: who.person,
          now: now(),
          ticket,
          revision: current ?? null,
          on: ticket.kind === 'flow' && on(ticket.rule),
          newCallers,
        });
        if (result.do === 'refuse')
          return refused(result.why, result.why === 'stale' ? current : null, {
            usedBy: result.why === 'in_use' ? newCallers.slice(0, FLOW_USED_BY_MAX) : [],
          });
        const revision = ticket.revision + 1;
        if (ticket.kind === 'script') {
          if (ticket.removed && scripts.size >= FLOW_SCRIPTS_MAX) return refused('full');
          if (ticket.before) {
            const stamped = FlowScript.safeParse({ ...ticket.before, revision, changed: stamp(who) });
            if (!stamped.success) return refused('full');
            scripts.set(ticket.script, stamped.data);
          } else scripts.delete(ticket.script);
        } else {
          const { rule, before } = ticket;
          demo.operations.remove(rule);
          if (before) {
            const { detail, subject } = before;
            const checked = flowExpand(
              detail.body,
              (id) => subject.copies.find((s) => s.script === id) ?? null,
            );
            put({ ...detail, on: false, revision, changed: stamp(who) }, subject, checked);
          } else {
            flows.delete(rule);
            demo.remove(rule);
          }
        }
        tickets.delete(input.undo);
        demo.changed();
        const restored = ticket.before ? revision : null;
        return {
          status: 'undone',
          undone:
            ticket.kind === 'flow'
              ? { kind: 'flow', rule: ticket.rule, revision: restored }
              : { kind: 'script', script: ticket.script, revision: restored },
        };
      }
    }
  }
  return {
    answer,
    subject,
    has: (id: string) => flows.has(id),
    remove: (id: string) => flows.delete(id),
    privateDraft: (id: string, person: string | undefined) => {
      const d = draft(id);
      return !!d && d.person !== person;
    },
  };
}
