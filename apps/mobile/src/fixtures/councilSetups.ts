/**
 * Settings → Neo → Council in the demo world (Whombat docs/decisions/council.md; app council-phone.md), to read: T3
 * Code's own council (GPT 6.2 Sol, Claude Opus 5.5, Muse Wonder Full 1.0 and Gemini 4 Neon, all thinking extra hard),
 * with a council row an older app saved or none, and what T3 Code runs (Codex, Claude, Muse, Antigravity). Pure
 * TypeScript over `Response`.
 */
import type {
  CouncilProviderOption,
  CouncilSeatSetup,
  CouncilSetup,
  CouncilSetupResponse,
} from '@whombat/core';

/** What T3 Code runs on Mara's computer. */
export const COUNCIL_PROVIDER_OPTIONS: CouncilProviderOption[] = [
  {
    id: 'codex',
    name: 'Codex',
    models: [
      {
        id: 'gpt-6.2-sol',
        label: 'GPT 6.2 Sol',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
      },
      {
        id: 'gpt-6.1-sol',
        label: 'GPT 6.1 Sol',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
      },
      {
        id: 'gpt-6.1-mini',
        label: 'GPT 6.1 Mini',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium',
      },
    ],
  },
  {
    id: 'claudeAgent',
    name: 'Claude',
    models: [
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'high',
      },
      {
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'high',
      },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', efforts: [], defaultEffort: null },
    ],
  },
  {
    id: 'muse',
    name: 'Muse',
    models: [
      {
        id: 'muse-wonder-full-1.0',
        label: 'Muse Wonder Full 1.0',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high',
      },
      {
        id: 'muse-wonder-full',
        label: 'Muse Wonder Full',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high',
      },
    ],
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    models: [
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high',
      },
    ],
  },
];

/** Who T3 Code's council sits: the AIs its council skill names, each thinking hardest. */
export const COUNCIL_AUTOMATIC: CouncilSeatSetup[] = [
  { provider: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh' },
  { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh' },
  { provider: 'muse', model: 'muse-wonder-full-1.0', effort: 'xhigh' },
  { provider: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' },
];

/** Mara's saved council: T3 Code's seats as an older app saved them. */
function seededSetup(updatedAt: string): CouncilSetup {
  return { seats: COUNCIL_AUTOMATIC, builder: 0, rounds: 3, target: 9, updatedAt };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export interface CouncilSetupFixtures {
  handle(id: string | undefined): Response | null;
}

export interface CouncilSetupFixtureOptions {
  now: () => Date;
  /** How T3 Code is: `ready` with its choices, else none to choose from. */
  t3?: CouncilSetupResponse['t3'];
  /** Start with no council saved. */
  empty?: boolean;
}

export function createCouncilSetupFixtures(options: CouncilSetupFixtureOptions): CouncilSetupFixtures {
  const { now } = options;
  const t3 = options.t3 ?? 'ready';
  const setup: CouncilSetup | null = options.empty
    ? null
    : seededSetup(new Date(now().getTime() - 3 * 86_400_000).toISOString());
  return {
    handle(id) {
      if (id !== 'councils.setup') return null;
      // As the server: T3 Code's council sits on the saved one too.
      return json({
        setup: setup ? { ...setup, seats: COUNCIL_AUTOMATIC, builder: 0 } : null,
        automatic: COUNCIL_AUTOMATIC,
        options: t3 === 'ready' ? COUNCIL_PROVIDER_OPTIONS : null,
        t3,
      } satisfies CouncilSetupResponse);
    },
  };
}
