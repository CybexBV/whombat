import { sha256Hex as hash } from '@whombat/core/audit';
import {
  CHARGING_SECTION_MAX,
  CLIMATE_SECTION_MAX,
  fitsHomePage,
  WATER_SECTION_MAX,
  WORKFLOW_DRAFT_DAYS,
  WORKFLOW_DRY_RUN_MAX,
  WORKFLOW_ISSUES_MAX,
  WORKFLOW_ITEMS_PAGE_MAX,
  WORKFLOW_PREVIEW_WRITES_MAX,
  WORKFLOW_SAVE_CONFIRM_SECONDS,
  WORKFLOW_SECTIONS,
  WORKFLOW_UNDO_MINUTES,
  type WorkflowIssue,
  type WorkflowKind,
  type WorkflowSetupRefusal,
  type WorkflowsSetupInput,
  type WorkflowsSetupOutput,
  workflowEnableCheck,
  workflowSaveBound,
  workflowSaveCheck,
  workflowUndoCheck,
} from '@whombat/home-api/v2';
import { type Family, type Item, iso, live, page } from './fixtures';
import { inspect } from './inspect';

const limits: Record<WorkflowKind, Readonly<Record<string, number>>> = {
  climate: CLIMATE_SECTION_MAX,
  water: WATER_SECTION_MAX,
  charging: CHARGING_SECTION_MAX,
};
export const digestOf = (kind: WorkflowKind, items: Item[]) => hash(JSON.stringify([kind, items]));
export const random = (n: number, alphabet = 'abcdefghijklmnopqrstuvwxyz234567') =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => alphabet[b % alphabet.length]).join('');
export const hex = (n: number) => random(n, '0123456789abcdef');
const key = (entry: Item) =>
  `${entry.section}:${entry.section !== 'settings' && 'id' in entry.item ? entry.item.id : ''}`;
function changes(kind: WorkflowKind, saved: Item[], items: Item[]) {
  const before = new Map(saved.map((i) => [key(i), JSON.stringify(i)]));
  const after = new Map(items.map((i) => [key(i), JSON.stringify(i)]));
  return WORKFLOW_SECTIONS[kind]
    .map((section) => {
      const keys = items.filter((i) => i.section === section).map(key);
      const added = keys.filter((k) => !before.has(k)).length;
      const changed = keys.filter((k) => before.has(k) && before.get(k) !== after.get(k)).length;
      const removed = saved.filter((i) => i.section === section && !after.has(key(i))).length;
      return { section, added, changed, removed };
    })
    .filter((row) => row.added + row.changed + row.removed > 0);
}

type Draft = {
  version: number;
  changed: number;
  items: Item[];
  base: { digest: string | null; revision: number };
};
type Saved = Extract<WorkflowsSetupOutput, { status: 'saved' }>;
type Pending = NonNullable<Parameters<typeof workflowSaveCheck>[1]['pending']>;
type Ticket = NonNullable<Parameters<typeof workflowUndoCheck>[1]['ticket']> & {
  previous: Item[];
  kind: WorkflowKind;
};
type Receipt = {
  person: string;
  bound: string;
  output: Extract<WorkflowsSetupOutput, { status: 'saved' | 'enabled' }>;
};

// Draft items are immutable. Replacing a draft or an item never edits the saved document or an undo snapshot.
export function createSetup(
  replace: (state: Family, items: Item[], now: number) => void,
  found: (kind: WorkflowKind) => Item[] = () => [],
) {
  let version = 0;
  const drafts = new Map<string, Draft>();
  const pending = new Map<string, Pending>();
  const tickets = new Map<string, Ticket>();
  const receipts = new Map<string, Receipt>();
  /** The items of a person's open draft of a family, or null when none is open or it ran out. */
  const draftOf = (person: string, kind: WorkflowKind, now: number): readonly Item[] | null => {
    const draft = drafts.get(`${person}/${kind}`);
    return draft && now < draft.changed + WORKFLOW_DRAFT_DAYS * 86400000 ? draft.items : null;
  };
  // Only a valid undo may reveal anything about a previous setup to the version check.
  const undoItems = (
    state: Family,
    input: Extract<WorkflowsSetupInput, { action: 'undo' }>,
    person: string,
    now: number,
  ): readonly Item[] => {
    const ticket = tickets.get(input.undo);
    if (!ticket || ticket.kind !== state.kind) return [];
    const check = workflowUndoCheck(input, {
      now,
      person,
      revision: state.revision,
      ticket,
      enabled: state.enabled,
    });
    return check.do === 'undo' ? ticket.previous : [];
  };
  const answer = (
    state: Family,
    input: WorkflowsSetupInput,
    person: string,
    now: number,
    local: boolean,
  ): WorkflowsSetupOutput => {
    const { kind, revision } = state;
    const refuse = (why: WorkflowSetupRefusal, issues: WorkflowIssue[] = []) =>
      ({ status: 'refused', why, revision, issues: issues.slice(0, WORKFLOW_ISSUES_MAX) }) as const;
    if (!local) return refuse('route');
    const owner = `${person}/${kind}`;
    const existing = drafts.get(owner);
    if (existing && now >= existing.changed + WORKFLOW_DRAFT_DAYS * 86400000) drafts.delete(owner);
    const draft = drafts.get(owner);
    const edit = (items: Item[], base: Draft['base'], replaced = false): WorkflowsSetupOutput => {
      const draft = ++version;
      drafts.set(owner, { version: draft, items, changed: now, base });
      const counts = WORKFLOW_SECTIONS[kind].map((section) => ({
        section,
        items: items.filter((i) => i.section === section).length,
      }));
      return { status: 'draft', kind, draft, base, counts, replaced, changed: iso(now) };
    };
    if (input.action === 'open') {
      const saved = input.from === 'saved';
      return edit(
        saved ? state.items : input.from === 'found' ? found(kind) : [],
        { revision, digest: saved ? state.digest : null },
        !!draft,
      );
    }
    if (input.action === 'undo') {
      const ticket = tickets.get(input.undo) ?? null;
      if (!ticket || ticket.kind !== kind) return refuse('unknown_undo');
      const check = workflowUndoCheck(input, { now, person, revision, ticket, enabled: state.enabled });
      if (check.do === 'refuse') return refuse(check.why);
      tickets.delete(input.undo);
      replace(state, ticket.previous, now);
      return { status: 'undone', kind, revision: state.revision, restored: 'previous', enabled: false };
    }
    if (input.action === 'enable' || input.action === 'save') {
      const previous = receipts.get(input.request);
      const bound = JSON.stringify(input);
      if (previous) {
        if (previous.person !== person || previous.bound !== bound) return refuse('request_reused');
        return { ...previous.output, again: true };
      }
      if (input.action === 'enable') {
        const { issues } = inspect(state, state.items, now, true);
        const check = workflowEnableCheck(input, { revision, saved: state, blockingIssues: issues.length });
        if (check.do === 'refuse') return refuse(check.why, check.why === 'invalid' ? issues : []);
        if (check.do === 'enable') {
          state.enabled = true;
          state.started = now;
          state.revision++;
          state.records = inspect(state, state.items, now).dryRun.map((command) => ({
            ...command,
            at: iso(now),
            simulated: true,
            outcome: 'recorded',
            refusal: null,
          }));
        }
        const output = {
          status: 'enabled',
          kind,
          revision: state.revision,
          enabled: true,
          digest: state.digest,
          again: check.do === 'again',
          live,
        } as const;
        receipts.set(input.request, { person, bound, output });
        return output;
      }
      const check = workflowSaveCheck(input, {
        now,
        revision,
        person,
        pending: pending.get(input.confirm) ?? null,
        earlier: null,
        bound: draft ? workflowSaveBound(kind, draft.version, digestOf(kind, draft.items)) : null,
      });
      if (check.do === 'refuse') return refuse(check.why);
      if (!draft) return refuse('no_draft');
      const { issues } = inspect(state, draft.items, now, true);
      if (issues.length) return refuse('blocking', issues);
      const undo = `wu_${random(22)}`,
        until = now + WORKFLOW_UNDO_MINUTES * 60000;
      const snapshot = state.items;
      replace(state, draft.items, now);
      tickets.set(undo, { kind, undo, person, revision: state.revision, until, previous: snapshot });
      drafts.delete(owner);
      pending.delete(input.confirm);
      const output: Saved = {
        status: 'saved',
        kind,
        revision: state.revision,
        digest: state.digest,
        enabled: false,
        again: false,
        undo,
        undoUntil: iso(until),
      };
      receipts.set(input.request, { person, bound, output });
      return output;
    }
    if (!draft) return refuse('no_draft');
    const { items, base } = draft;
    if (input.action === 'read') {
      const { rows, next } = page(
        items.filter((i) => i.section === input.section),
        input.after,
        WORKFLOW_ITEMS_PAGE_MAX,
      );
      // The request and inserted items were parsed with the same family's schema.
      return { status: 'items', kind, draft: draft.version, items: rows, next } as WorkflowsSetupOutput;
    }
    if (input.draft !== draft.version) return refuse('stale');
    if (input.action === 'discard') {
      drafts.delete(owner);
      return { status: 'discarded', kind };
    }
    if (base.revision !== revision) return refuse('stale');
    if (input.action === 'put') {
      const replacement = items.findIndex((i) => key(i) === key(input.put));
      const section = input.put.section;
      if (
        replacement < 0 &&
        items.filter((i) => i.section === section).length >= (limits[kind][section] ?? 1)
      )
        return refuse('full');
      const next = items.slice();
      next[replacement < 0 ? items.length : replacement] = input.put;
      return edit(next, base);
    }
    if (input.action === 'remove') {
      const { remove } = input;
      const next = items.filter((i) => key(i) !== `${remove.section}:${'id' in remove ? remove.id : ''}`);
      return next.length === items.length ? refuse('unknown_item') : edit(next, base);
    }
    const digest = digestOf(kind, items);
    const { issues, writes, dryRun } = inspect(state, items, now, true);
    const confirm = issues.length ? null : hex(64);
    const expires = now + WORKFLOW_SAVE_CONFIRM_SECONDS * 1000;
    if (confirm)
      pending.set(confirm, {
        confirm,
        person,
        revision,
        expires,
        bound: workflowSaveBound(kind, draft.version, digest),
      });
    const result = {
      status: 'preview' as const,
      kind,
      revision,
      draft: draft.version,
      digest,
      live,
      confirm,
      expires: confirm ? iso(expires) : null,
      issues: issues.slice(0, WORKFLOW_ISSUES_MAX),
      issuesMore: Math.max(0, issues.length - WORKFLOW_ISSUES_MAX),
      changes: changes(kind, state.items, items),
      writes: writes.slice(0, WORKFLOW_PREVIEW_WRITES_MAX),
      writesMore: Math.max(0, writes.length - WORKFLOW_PREVIEW_WRITES_MAX),
      dryRun: dryRun.slice(0, WORKFLOW_DRY_RUN_MAX),
      dryRunMore: Math.max(0, dryRun.length - WORKFLOW_DRY_RUN_MAX),
    };
    while (!fitsHomePage(result) && result.dryRun.length) {
      result.dryRun.pop();
      result.dryRunMore++;
    }
    while (!fitsHomePage(result) && result.writes.length) {
      result.writes.pop();
      result.writesMore++;
    }
    return result;
  };
  return Object.assign(answer, { draftOf, undoItems });
}
