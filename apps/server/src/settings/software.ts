import {
  kindSetupOf,
  repoFinishLine,
  type SoftwareFinishLine,
  SoftwareKindSetup,
  type SoftwareModel,
  SoftwareSetup,
  type SoftwareSetupInput,
  type SoftwareSetupSaved,
  softwareSetupProblem,
  WORK_KINDS,
} from '@whombat/core';
import { tServer } from '../i18n/catalog';
import { setupHash } from '../software/setup';
import { LINE_MAX, PREVIEW_LINES } from './command';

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

  const lines: string[] = [];
  let ambiguous = false;
  function change<T>(label: string, from: T, to: T, show: (value: T) => string) {
    if (from === to) return;
    const was = show(from);
    const next = show(to);
    if (was === next) ambiguous = true;
    lines.push(`${label} · ${was} → ${next}`);
  }
  const yesNo = (value: boolean) => tServer(locale, value ? 'settings.software.yes' : 'settings.software.no');
  const standard = tServer(locale, 'settings.software.default');
  const none = tServer(locale, 'settings.permission.none');
  type Choice = SoftwareModel | null | undefined;
  const model = (label: string, from: Choice, to: Choice, empty = none) => {
    if (from?.provider === to?.provider && from?.model === to?.model && from?.effort === to?.effort) return;
    change(label, from, to, (m) => (m ? `${m.provider} / ${m.model} · ${m.effort ?? standard}` : empty));
  };
  const members = (label: string, old: SoftwareModel[], next: SoftwareModel[]) => {
    for (let i = 0; i < Math.max(old.length, next.length); i++) model(`${label} ${i + 1}`, old[i], next[i]);
  };
  for (const kind of WORK_KINDS) {
    const old = kindSetupOf(before, kind);
    const next = kindSetupOf(setup, kind);
    const name = tServer(locale, `settings.software.${kind}`);
    const role = (part: 'builder' | 'fallback' | 'reviewer' | 'mustAgree') =>
      `${name} · ${tServer(locale, `settings.software.${part}`)}`;
    model(role('builder'), old.builder, next.builder, standard);
    model(role('fallback'), old.fallback, next.fallback);
    members(role('reviewer'), old.reviewers, next.reviewers);
    change(role('mustAgree'), old.mustAgree, next.mustAgree, yesNo);
  }
  members(tServer(locale, 'settings.software.seat'), before.council.seats, setup.council.seats);
  for (const part of ['rounds', 'target'] as const)
    change(tServer(locale, `settings.software.${part}`), before.council[part], setup.council[part], (value) =>
      String(value ?? standard),
    );
  for (const part of ['pullFirst', 'fullAccess'] as const)
    change(tServer(locale, `settings.software.${part}`), before.rules[part], setup.rules[part], yesNo);
  const finish = (value: SoftwareFinishLine | null) =>
    value ? tServer(locale, `settings.software.${value}`) : none;
  const repos = [...before.rules.finishLines, ...setup.rules.finishLines].map((r) => r.repo.toLowerCase());
  for (const repo of new Set(repos))
    change(repo, repoFinishLine(before, repo), repoFinishLine(setup, repo), finish);
  if (ambiguous)
    return { refused: 'These choices look the same on the card. Open the software settings to review them.' };

  if (!lines.length) return { refused: 'Those settings are already in place. Nothing changed.' };
  if (lines.length > PREVIEW_LINES || lines.some((line) => line.length > LINE_MAX || /[\r\n]/.test(line)))
    return { refused: 'The changes won’t fit on one card. Ask about fewer choices at a time.' };
  return { input: { ...input, body: { setup, expectedSetupHash: setupHash(before) } }, lines };
}
