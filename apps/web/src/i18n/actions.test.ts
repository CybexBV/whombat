import { describe, expect, it } from 'vitest';
import { runNotice } from '../features/runs/runModel';
import { EN_ACTIONS } from './en-actions';
import { webTranslator } from './provider';

describe('the hooks’ words', () => {
  it('reads them in English by default', () => {
    const names = { agent: 'Banjo', nameOf: () => 'Anna', viewerId: 'me' };
    const run = { status: 'paused', pausedById: 'me' } as never;
    expect(runNotice(run, names)?.text).toContain('You paused this run.');
  });

  it('has Dutch for each, with the same names filled in', async () => {
    const { NL } = await import('./nl');
    const nl = webTranslator('nl-NL', NL);
    const en = webTranslator('en-GB');
    expect(nl.t('actionText.clear.title', { name: 'Chat' })).toBe('Chat wissen?');
    expect(nl.tp('actionText.ai.notInstalled', 2, { names: 'Claude en Codex' })).toContain('zijn niet');
    expect(en.tp('actionText.ai.notInstalled', 1, { names: 'Claude' })).toBe('Claude isn’t installed');
    const keys = Object.keys(EN_ACTIONS) as (keyof typeof EN_ACTIONS)[];
    // “model” is the same word in Dutch.
    expect(keys.filter((key) => nl.t(key) === en.t(key))).toEqual(['actionText.agent.model']);
  });
});
