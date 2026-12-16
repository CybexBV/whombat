/**
 * What T3 Code runs in fixture mode (Codex, Claude, Muse and Antigravity with their models and efforts), for the AI
 * menus of `/code`, a prompt and a job's follow-up (`delegations.models`).
 */
import type { CouncilProviderOption } from '@whombat/core';

/** What T3 Code runs, as its providers list them: the strongest model first. */
export const T3_MODEL_OPTIONS: CouncilProviderOption[] = [
  {
    id: 'codex',
    name: 'Codex',
    models: [
      {
        id: 'gpt-6.2-sol',
        label: 'GPT 6.2 Sol',
        efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
        fast: true,
      },
      {
        id: 'gpt-6.1-sol',
        label: 'GPT 6.1 Sol',
        efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
        fast: true,
      },
      { id: 'gpt-6.1', label: 'GPT 6.1', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      { id: 'gpt-6.1-mini', label: 'GPT 6.1 Mini', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
    ],
  },
  {
    id: 'claudeAgent',
    name: 'Claude',
    models: [
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink'],
        defaultEffort: 'high',
        fast: false,
      },
      {
        id: 'claude-fable-5-1',
        label: 'Claude Fable 5.1',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'high',
      },
      {
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        efforts: ['low', 'medium', 'high', 'max'],
        defaultEffort: 'medium',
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
      { id: 'muse-wonder', label: 'Muse Wonder', efforts: ['low', 'high'], defaultEffort: 'low' },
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
