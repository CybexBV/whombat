import {
  kindSetupOf,
  type ProjectSoftwareOverrides,
  projectOverridesProblem,
  repoFinishLine,
  SoftwareCouncil,
  SoftwareFinishLine,
  SoftwareKindSetup,
  type SoftwareModel,
  SoftwareSetup,
  type SoftwareSetupInput,
  type SoftwareSetupSaved,
  softwareSetupProblem,
  WORK_KINDS,
  type WorkKind,
} from '@whombat/core';
import { tServer } from '../i18n/catalog';
import { setupHash } from '../software/setup';
import { LINE_MAX, PREVIEW_LINES } from './command';

type Choice = SoftwareModel | null | undefined;

/** The card's `label · was → next` lines for a change of software choices, in the person's language. */
function cardLines(locale?: string | null) {
  const lines: string[] = [];
  let ambiguous = false;
  const t = (key: Parameters<typeof tServer>[1], vars?: Parameters<typeof tServer>[2]) =>
    tServer(locale, key, vars);
  const yesNo = (value: boolean) => t(value ? 'settings.software.yes' : 'settings.software.no');
  const standard = t('settings.software.default');
  const none = t('settings.permission.none');
  function change<T>(label: string, from: T, to: T, show: (value: T) => string) {
    if (from === to) return;
    const was = show(from);
    const next = show(to);
    if (was === next) ambiguous = true;
    lines.push(`${label} · ${was} → ${next}`);
  }
  const model = (label: string, from: Choice, to: Choice, empty = none) => {
    if (from?.provider === to?.provider && from?.model === to?.model && from?.effort === to?.effort) return;
    change(label, from, to, (m) => (m ? `${m.provider} / ${m.model} · ${m.effort ?? standard}` : empty));
  };
  const members = (label: string, old: SoftwareModel[], next: SoftwareModel[]) => {
    for (let i = 0; i < Math.max(old.length, next.length); i++) model(`${label} ${i + 1}`, old[i], next[i]);
  };
  /** One kind of work: its builder, fallback, reviewers and whether they must agree. */
  const kind = (kind: WorkKind, old: SoftwareKindSetup, next: SoftwareKindSetup) => {
    const name = t(`settings.software.${kind}`);
    const role = (part: 'builder' | 'fallback' | 'reviewer' | 'mustAgree') =>
      `${name} · ${t(`settings.software.${part}`)}`;
    model(role('builder'), old.builder, next.builder, standard);
    model(role('fallback'), old.fallback, next.fallback);
    members(role('reviewer'), old.reviewers, next.reviewers);
    change(role('mustAgree'), old.mustAgree, next.mustAgree, yesNo);
  };
  /** The council: its members, rounds and score. */
  const council = (old: SoftwareCouncil, next: SoftwareCouncil) => {
    members(t('settings.software.seat'), old.seats, next.seats);
    for (const part of ['rounds', 'target'] as const)
      change(t(`settings.software.${part}`), old[part], next[part], (value) => String(value ?? standard));
  };
  /** What the card can show, or why it can't be asked: the same both ways, nothing, or more than fits. */
  const done = (what: string): { refused: string } | { lines: string[] } => {
    if (ambiguous)
      return { refused: `These choices look the same on the card. Open ${what} to review them.` };
    if (!lines.length) return { refused: 'Those settings are already in place. Nothing changed.' };
    if (lines.length > PREVIEW_LINES || lines.some((line) => line.length > LINE_MAX || /[\r\n]/.test(line)))
      return { refused: 'The changes won’t fit on one card. Ask about fewer choices at a time.' };
    return { lines };
  };
  return { t, yesNo, none, change, kind, council, done };
}

/**
 * The page saves the whole form. The assistant gives only the choices to change. Read those from
 * the validated raw input, before the page schema fills omitted choices with its defaults.
 */
export function softwareChange(
  before: SoftwareSetupSaved,
  input: Record<string, unknown>,
  locale?: string | null,
):
  | { refused: string }
  | { input: { body: { setup: SoftwareSetup; expectedSetupHash: string } }; lines: string[] } {
  const patch = (input.body as { setup: SoftwareSetupInput }).setup;
  const kinds = { ...before.kinds };
  for (const kind of WORK_KINDS) {
    const changes = patch.kinds?.[kind];
    if (changes) kinds[kind] = SoftwareKindSetup.parse({ ...kindSetupOf(before, kind), ...changes });
  }
  const setup = SoftwareSetup.parse({
    kinds,
    council: { ...before.council, ...patch.council },
    rules: { ...before.rules, ...patch.rules },
  });
  const problem = softwareSetupProblem(setup);
  if (problem) return { refused: problem };

  const card = cardLines(locale);
  for (const kind of WORK_KINDS) card.kind(kind, kindSetupOf(before, kind), kindSetupOf(setup, kind));
  card.council(before.council, setup.council);
  for (const part of ['pullFirst', 'fullAccess'] as const)
    card.change(card.t(`settings.software.${part}`), before.rules[part], setup.rules[part], card.yesNo);
  const finish = (value: SoftwareFinishLine | null) =>
    value ? card.t(`settings.software.${value}`) : card.none;
  const repos = [...before.rules.finishLines, ...setup.rules.finishLines].map((r) => r.repo.toLowerCase());
  for (const repo of new Set(repos))
    card.change(repo, repoFinishLine(before, repo), repoFinishLine(setup, repo), finish);
  const shown = card.done('the software settings');
  if ('refused' in shown) return shown;
  return { input: { ...input, body: { setup, expectedSetupHash: setupHash(before) } }, lines: shown.lines };
}

/** A code project's own settings as they are now, and Settings', which whatever it leaves out follows. */
export interface CodeProjectSettingsNow {
  name: string;
  ownThreads: boolean;
  overrides: ProjectSoftwareOverrides;
  setup: SoftwareSetup;
  /** `codeProjectSettingsHash` of the project as read: the yes saves only while it still matches. */
  hash: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const firstIssue = (error: { issues: { message: string }[] }) =>
  error.issues[0]?.message ?? 'Not a valid choice.';

/**
 * A project's page saves its whole form; the assistant gives only what changes, and the rest stays. A kind of work or
 * the council it gives starts from what the project has for it now, else from Settings' (as the page's “Own” does);
 * null for one makes it follow Settings again. Becomes the whole body the save takes, bound to the settings as read,
 * with a line per choice that changes as the person sees it: where it comes from, then what it is.
 */
export function codeProjectSettingsChange(
  now: CodeProjectSettingsNow,
  input: Record<string, unknown>,
  words: { assistant: string; locale?: string | null },
): { refused: string } | { input: Record<string, unknown>; lines: string[] } {
  const body = isObject(input.body) ? input.body : {};
  const unknown = Object.keys(body).filter((k) => k !== 'ownThreads' && k !== 'overrides');
  if (unknown.length) return { refused: `A project’s settings have no ${unknown.join(', ')}.` };
  if ('ownThreads' in body && typeof body.ownThreads !== 'boolean')
    return { refused: 'ownThreads is true or false.' };
  const given = 'overrides' in body;
  // Null for all of them: everything follows Settings again.
  const patch =
    body.overrides === null
      ? { kinds: Object.fromEntries(WORK_KINDS.map((k) => [k, null])), council: null, finishLine: null }
      : body.overrides;
  if (given && !isObject(patch)) return { refused: 'overrides is an object of the choices to change.' };
  const parts: Record<string, unknown> = isObject(patch) ? patch : {};
  const odd = Object.keys(parts).filter((k) => !['kinds', 'council', 'finishLine'].includes(k));
  if (odd.length) return { refused: `A project’s settings have no ${odd.join(', ')}.` };

  const kinds: ProjectSoftwareOverrides['kinds'] = { ...now.overrides.kinds };
  if ('kinds' in parts) {
    if (!isObject(parts.kinds)) return { refused: 'kinds is an object, by kind of work.' };
    for (const [key, value] of Object.entries(parts.kinds)) {
      const kind = WORK_KINDS.find((k) => k === key);
      if (!kind) return { refused: `“${key}” isn’t a kind of work. The kinds: ${WORK_KINDS.join(', ')}.` };
      if (value === null) {
        delete kinds[kind];
        continue;
      }
      if (!isObject(value)) return { refused: `${kind} is an object of its choices, or null.` };
      const k = SoftwareKindSetup.safeParse({ ...(kinds[kind] ?? kindSetupOf(now.setup, kind)), ...value });
      if (!k.success) return { refused: `${kind}: ${firstIssue(k.error)}` };
      kinds[kind] = k.data;
    }
  }
  let council = now.overrides.council;
  if ('council' in parts) {
    if (parts.council === null) council = null;
    else if (!isObject(parts.council)) return { refused: 'council is an object of its choices, or null.' };
    else {
      const c = SoftwareCouncil.safeParse({ ...(council ?? now.setup.council), ...parts.council });
      if (!c.success) return { refused: `council: ${firstIssue(c.error)}` };
      council = c.data;
    }
  }
  let finishLine = now.overrides.finishLine;
  if ('finishLine' in parts) {
    const f = SoftwareFinishLine.nullable().safeParse(parts.finishLine);
    if (!f.success) return { refused: 'finishLine is pr, landed, beta, or null for Settings’.' };
    finishLine = f.data;
  }
  const next: ProjectSoftwareOverrides = { kinds, council, finishLine };
  const problem = projectOverridesProblem(next);
  if (problem) return { refused: problem };
  const ownThreads = typeof body.ownThreads === 'boolean' ? body.ownThreads : now.ownThreads;

  const card = cardLines(words.locale);
  const source = (label: string, was: unknown, is: unknown) =>
    card.change(label, !!was, !!is, (own) =>
      own ? card.t('settings.codeProject.own', { name: now.name }) : card.t('settings.codeProject.same'),
    );
  card.change(
    card.t('settings.codeProject.ownThreads', { assistant: words.assistant }),
    now.ownThreads,
    ownThreads,
    card.yesNo,
  );
  for (const kind of WORK_KINDS) {
    const was = now.overrides.kinds[kind];
    const is = next.kinds[kind];
    source(card.t(`settings.software.${kind}`), was, is);
    card.kind(kind, was ?? kindSetupOf(now.setup, kind), is ?? kindSetupOf(now.setup, kind));
  }
  source(card.t('settings.codeProject.council'), now.overrides.council, next.council);
  card.council(now.overrides.council ?? now.setup.council, next.council ?? now.setup.council);
  card.change(card.t('settings.codeProject.finishLine'), now.overrides.finishLine, next.finishLine, (line) =>
    line ? card.t(`settings.software.${line}`) : card.t('settings.codeProject.same'),
  );
  const shown = card.done('the project’s settings');
  if ('refused' in shown) return shown;
  return {
    input: {
      ...input,
      body: {
        ...('ownThreads' in body ? { ownThreads } : {}),
        ...(given ? { overrides: next } : {}),
        expectedHash: now.hash,
      },
    },
    lines: shown.lines,
  };
}
