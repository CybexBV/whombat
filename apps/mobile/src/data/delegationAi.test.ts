import { delegationAiDraft, delegationAiMenu } from '@whombat/client';
import type { CouncilProviderOption, DelegationAi } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { delegationAiModelRows } from './delegationAi';

const OPTIONS: CouncilProviderOption[] = [
  {
    id: 'codex',
    name: 'Codex',
    models: [
      { id: 'gpt-6.1-sol', label: 'GPT 6.1 Sol', efforts: ['high'], defaultEffort: 'high', fast: true },
    ],
  },
  {
    id: 'claudeAgent',
    name: 'Claude',
    models: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['high', 'xhigh'], defaultEffort: 'high' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: ['high'], defaultEffort: 'high' },
    ],
  },
];
const OPUS: DelegationAi = {
  provider: 'claudeAgent',
  model: 'claude-opus-5-5',
  label: 'Claude Opus 5.5',
  effort: 'xhigh',
  fast: null,
};

describe('the AI menu’s model rows', () => {
  it('lists the default first, then each model with its company, the chosen one picked', () => {
    const rows = delegationAiModelRows(
      delegationAiMenu(OPTIONS, delegationAiDraft(OPUS), OPUS),
      'Same as the others',
    );
    expect(rows[0]).toMatchObject({ id: null, label: 'Same as the others', picked: false });
    expect(rows.map((r) => r.label)).toContain('Claude Sonnet 5.5');
    expect(rows.find((r) => r.label === 'GPT 6.1 Sol')?.description).toBe('Codex');
    expect(rows.filter((r) => r.picked).map((r) => r.id)).toEqual(['claudeAgent/claude-opus-5-5']);
    const none = delegationAiMenu(OPTIONS, delegationAiDraft(null), null);
    expect(delegationAiModelRows(none, 'T3 Code’s own')[0]?.picked).toBe(true);
  });
});
