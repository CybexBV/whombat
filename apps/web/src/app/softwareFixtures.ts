/**
 * Settings → Software development in fixture mode (Whombat software-development.md): on, with projects, a design builder
 * and its reviewer, a bug-fix builder, a reviewer T3 Code no longer runs (marked), the council and a repository's usual
 * finish line; T3 Code runs what Settings → Council's fixtures list. Kept in memory, switched and saved as the server
 * does.
 */
import type { SoftwareResponse, SoftwareSetup } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { COUNCIL_PROVIDER_OPTIONS } from './councilSetupFixtures';

const B = `/api/v1/burrows/${burrow.slug}/software`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const opus = {
  provider: 'claudeAgent',
  model: 'claude-opus-5-5',
  providerName: 'Claude',
  modelLabel: 'Claude Opus 5.5',
};
const sol = { provider: 'codex', model: 'gpt-6.2-sol', providerName: 'Codex', modelLabel: 'GPT 6.2 Sol' };

function seeded(): SoftwareSetup {
  return {
    kinds: {
      design: {
        builder: { ...opus, effort: 'xhigh' },
        reviewers: [{ ...sol, effort: 'high' }],
        mustAgree: true,
        fallback: null,
      },
      bugfix: {
        builder: { ...sol, effort: 'xhigh' },
        reviewers: [
          {
            provider: 'codex',
            model: 'gpt-5-astra',
            effort: null,
            providerName: 'Codex',
            modelLabel: 'GPT 5 Astra',
          },
        ],
        mustAgree: false,
        fallback: { ...opus, effort: 'high' },
      },
    },
    council: { seats: [], rounds: 4, target: null },
    rules: {
      pullFirst: true,
      fullAccess: true,
      finishLines: [{ repo: 'acme/website', finishLine: 'beta' }],
    },
  };
}

export function createSoftwareFixtures() {
  let on = true;
  let projects = true;
  let setup: SoftwareSetup = seeded();
  let updatedAt: string | null = '2026-09-22T09:00:00.000Z';

  const answer = (): SoftwareResponse => ({
    on,
    projects,
    projectsAllowed: true,
    setup: { ...setup, updatedAt },
    options: COUNCIL_PROVIDER_OPTIONS,
    t3: 'ready',
    missing: [{ where: 'reviewer', kind: 'bugfix', index: 0 }],
    council: [
      { provider: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh' },
      { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh' },
    ],
    repos: ['acme/api', 'acme/website'],
  });

  async function handle(req: Request): Promise<Response | null> {
    const path = new URL(req.url, 'http://fixtures.local').pathname;
    if (path === B && req.method === 'GET') return json(answer());
    if (path === B && req.method === 'PUT') {
      const body = (await req.json()) as { setup: SoftwareSetup };
      setup = body.setup;
      updatedAt = new Date().toISOString();
      return json({ setup: { ...setup, updatedAt }, eventId: null });
    }
    if (path === `${B}/on` && req.method === 'PUT') {
      const body = (await req.json()) as { on: boolean };
      on = body.on;
      projects = body.on;
      return json({ burrow: { ...burrow, software: on, projects }, eventId: null });
    }
    return null;
  }

  return { handle };
}
