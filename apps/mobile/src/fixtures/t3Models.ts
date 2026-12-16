/**
 * What T3 Code runs on Mara's computer in the demo world, for the AI menus of `/code`, a prompt and the checklists
 * (`delegations.models`). Pure TypeScript.
 */
import type { CouncilProviderOption } from '@whombat/core';

export const T3_MODEL_OPTIONS: CouncilProviderOption[] = [
  {
    id: 'codex',
    name: 'Codex',
    models: [
      {
        id: 'gpt-6.1-sol',
        label: 'GPT 6.1 Sol',
        efforts: ['low', 'medium', 'high', 'xhigh', 'ultra'],
        defaultEffort: 'medium',
        fast: true,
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
        fast: false,
      },
      {
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'high',
      },
    ],
  },
];
