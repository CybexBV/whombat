/**
 * Choosing instead of typing in the setup of climate (Home API 2.57) and watering (2.58): what Home found that could be
 * a valve, a sensor or a pump (`workflows.candidates`) as rows with their room, what they read now and what moves them,
 * the draft's own items by name, and what one choice fills in besides the value itself (its device, what measures it, how
 * it switches, how it closes by itself). Pure and shared by the web and the phone.
 *
 * A row whose problem can't be solved by choosing it says why and can't be chosen; one that something else moves now can
 * be, since a rehearsal runs beside it.
 */
import type { WorkflowCandidate, WorkflowIssueCode } from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { homeWorkflowReading, homeWorkflowsWords } from './workflows';
import { homeWorkflowReadyWords, homeWorkflowWritersText } from './workflowsReady';
import {
  type HomeWorkflowFormLeaf,
  type HomeWorkflowFormValue,
  type HomeWorkflowPick,
  type HomeWorkflowSetupItem,
  homeWorkflowFormGet,
  homeWorkflowFormSet,
  homeWorkflowItemId,
  homeWorkflowItemName,
  homeWorkflowTokens,
} from './workflowsSetup';

export type { WorkflowCandidate } from '@whombat/home-api/v2';

/** Issues that choosing the value can't put right: the row says so and can't be chosen. */
const NEVER: ReadonlySet<WorkflowIssueCode> = new Set([
  'device_missing',
  'value_missing',
  'not_writable',
  'wrong_reading',
  'no_profile',
  'profile_refused',
]);

export interface HomeWorkflowCandidateRow {
  value: string;
  title: string;
  /** Its room and what it reads now. */
  detail: string;
  /** What moves it now, or what is wrong with it. */
  note: string | null;
  tone: 'warn' | null;
  fits: boolean;
  candidate: WorkflowCandidate;
}

/** Found values as a list to choose from: what fits first, then as Home ranked them. */
export function homeWorkflowCandidateRows(
  candidates: readonly WorkflowCandidate[],
  o: HomeViewOptions,
): HomeWorkflowCandidateRow[] {
  const w = homeWorkflowReadyWords(o.locale).pick;
  const issues = homeWorkflowsWords(o.locale).setup.issue;
  const rows = candidates.map((c): HomeWorkflowCandidateRow => {
    const stop = c.issues.find((i) => NEVER.has(i)) ?? null;
    const other = c.issues.find((i) => i !== 'other_writer') ?? null;
    const note = stop
      ? issues[stop]
      : other
        ? issues[other]
        : c.writers.length
          ? homeWorkflowWritersText(w.movedBy, c.writers, o)
          : null;
    return {
      value: c.valueId,
      title: c.device,
      detail: [c.room ?? w.noRoom, c.reading ? homeWorkflowReading(c.reading, o) : w.noReading].join(' · '),
      note,
      tone: stop || other ? 'warn' : null,
      fits: stop === null,
      candidate: c,
    };
  });
  return [...rows.filter((r) => r.fits), ...rows.filter((r) => !r.fits)];
}

/** The draft's own items a field may name, by the names the owner gave them. */
export function homeWorkflowDraftChoices(
  pick: Extract<HomeWorkflowPick, { from: 'draft' }>,
  items: Readonly<Record<string, readonly HomeWorkflowSetupItem[]>>,
  label: (id: string) => string,
): { value: string; label: string }[] {
  return (items[pick.section] ?? []).flatMap((it) => {
    const id = homeWorkflowItemId(it.item);
    if (!id || (pick.role && (it.item as { role?: unknown }).role !== pick.role)) return [];
    return [{ value: id, label: homeWorkflowItemName(it.item) ?? label(id) }];
  });
}

const asForm = (v: HomeWorkflowFormLeaf | undefined): HomeWorkflowFormValue | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as HomeWorkflowFormValue) : null;

/** What a reading says about when an interlock acts, to start from. */
function whenFrom(reading: NonNullable<WorkflowCandidate['reading']>): HomeWorkflowFormValue | null {
  switch (reading.kind) {
    case 'open':
      return { kind: 'open', open: true };
    case 'on':
      return { kind: 'on', on: true };
    case 'number':
      return { kind: 'above', value: '', unit: reading.unit };
    case 'state':
      return { kind: 'state', states: '' };
    default:
      return null;
  }
}

/**
 * The form after a found value was chosen at `path`. Besides the value it fills what follows from it: the device, the
 * value that measures it, whether it switches or has a position, how it closes by itself, how its reading says things,
 * and a name when the item has none yet. The owner sees and may change every one of them.
 */
export function homeWorkflowPickFound(
  form: HomeWorkflowFormValue,
  path: readonly (string | number)[],
  c: WorkflowCandidate,
): HomeWorkflowFormValue {
  const up = path.slice(0, -1);
  const beside = up.length ? asForm(homeWorkflowFormGet(form, up)) : form;
  if (!beside) return form;
  const next: HomeWorkflowFormValue = { ...beside, [String(path.at(-1))]: c.valueId };
  const has = (key: string) => Object.hasOwn(beside, key);
  if (has('deviceId')) next.deviceId = c.deviceId;
  if (has('feedbackValueId')) next.feedbackValueId = c.measuredBy ?? '';
  if (has('operation') && c.op) next.operation = c.op === 'level' ? 'valve' : 'switch';
  if (has('drive') && c.op)
    next.drive = c.op === 'switch' ? { by: 'switch', travelS: '4' } : { by: 'position' };
  if (has('write') && c.op)
    next.write = c.op === 'mode' ? { as: 'heat_cool' } : { as: 'switch', coolingWhenOn: true };
  if (c.reading) {
    const r = c.reading;
    if (has('reading')) {
      if (r.kind === 'on' || r.kind === 'open') next.reading = r.kind;
      else if (r.kind === 'number' && r.unit === 'mm/h') next.reading = 'mm/h';
    }
    if (has('when')) next.when = whenFrom(r) ?? beside.when ?? null;
    if (has('says') && r.kind === 'on') next.says = { as: 'on', cooling: true };
  }
  let out = up.length ? homeWorkflowFormSet(form, up, next) : next;
  // A watering valve or pump: its own limit and what measures it belong to the item around the output.
  if (up.at(-1) === 'output') {
    const around = up.slice(0, -1);
    const holder = around.length ? asForm(homeWorkflowFormGet(out, around)) : out;
    if (holder) {
      const filled: HomeWorkflowFormValue = { ...holder };
      if (Object.hasOwn(holder, 'deviceLimit') && c.ownLimit)
        filled.deviceLimit =
          c.ownLimit === 'with_open'
            ? { how: 'with_open', slackS: '1' }
            : c.ownLimit === 'setting'
              ? { how: 'setting', seconds: '' }
              : { how: 'none' };
      if (Object.hasOwn(holder, 'feedback') && c.measuredBy)
        filled.feedback = {
          measures: 'position',
          ...(asForm(holder.feedback) ?? { reading: 'open', maxAgeS: '60' }),
          valueId: c.measuredBy,
        };
      out = around.length ? homeWorkflowFormSet(out, around, filled) : filled;
    }
  }
  if (Object.hasOwn(out, 'name') && !out.name) out = { ...out, name: c.device.slice(0, 60) };
  return out;
}

/** A list field (as text) with one value put in or taken out. */
export function homeWorkflowListToggle(raw: HomeWorkflowFormLeaf | undefined, value: string): string {
  const all = homeWorkflowTokens(typeof raw === 'string' ? raw : '');
  return (all.includes(value) ? all.filter((x) => x !== value) : [...all, value]).join(', ');
}
