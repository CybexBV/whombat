/**
 * The main parts of a demo project's repository, as T3 Code's look would find them for `/code`'s step after the
 * project (Whombat docs/decisions/prompts.md). One list for every demo project, looked at two days ago.
 */
import type { PromptPart, PromptPartsResponse } from '@whombat/core';

export const PROMPT_PARTS_FIXTURE: readonly PromptPart[] = [
  { name: 'Web app', about: 'The screens people use in the browser.', paths: ['web/src'] },
  { name: 'API', about: 'The routes the apps call and the checks on them.', paths: ['server/src/api'] },
  { name: 'Billing', about: 'Plans, invoices and the payment provider.', paths: ['server/src/billing'] },
  { name: 'Background jobs', about: 'Mail, sync and nightly clean-up.', paths: ['server/src/jobs'] },
  {
    name: 'Database',
    about: 'Tables, migrations and the seed data.',
    paths: ['server/db', 'server/migrations'],
  },
];

/** What the Whombat answers about a demo project's parts. */
export function promptPartsFixture(now: Date): PromptPartsResponse {
  return {
    parts: [...PROMPT_PARTS_FIXTURE],
    lookedAt: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
    looking: false,
    failed: false,
    t3: 'ready',
  };
}
