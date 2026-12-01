import { describe, expect, it } from 'vitest';
import {
  acceptsThinkingDisable,
  answeredModelName,
  buildRequestBody,
  CLAUDE_DEFAULT_MODEL,
  modelContextLength,
  nativeModel,
  PICKER_ROUTES,
  supportsAdaptiveThinking,
} from './index.js';

describe('Claude model catalog (ported from DirectSDK upstream tests)', () => {
  it('resolves pinned aliases, dotted names, vendor prefixes, and 1M context windows', () => {
    const cases: [string, string][] = [
      ['sonnet', 'claude-sonnet-5-5[1m]'],
      ['sonnet-5-5', 'claude-sonnet-5-5[1m]'],
      ['sonnet-5.5', 'claude-sonnet-5-5[1m]'],
      ['anthropic/claude-sonnet-5', 'claude-sonnet-5[1m]'],
      ['openrouter/sonnet-5.5', 'claude-sonnet-5-5[1m]'],
      ['opus', 'claude-opus-5-5[1m]'],
      ['opus-5-5', 'claude-opus-5-5[1m]'],
      ['opus-4.8', 'claude-opus-4-8[1m]'],
      ['haiku', 'claude-haiku-5-5[1m]'],
      ['haiku-5.5', 'claude-haiku-5-5[1m]'],
      ['claude-haiku-4-5', 'claude-haiku-4-5-20251001'],
      ['haiku-4-5', 'claude-haiku-4-5-20251001'],
      ['haiku-4.5', 'claude-haiku-4-5-20251001'],
      ['fable', 'claude-fable-5-2[1m]'],
      ['fable-5.2', 'claude-fable-5-2[1m]'],
      ['claude-fable-5-1', 'claude-fable-5-1[1m]'],
      ['claude-mythos-5-1', 'claude-mythos-5-1[1m]'],
      ['mythos-5.2', 'claude-mythos-5-2[1m]'],
      ['unqualified-future-model', 'unqualified-future-model'],
      ['custom/unknown', 'custom/unknown'],
    ];
    for (const [input, expected] of cases) {
      expect(nativeModel(input)).toBe(expected);
    }
    expect(() => nativeModel('claude-haiku-4-5[1m]')).toThrow(/1M/);
  });

  it('keeps organization-gated models out of static picker routes while tracking their context windows', () => {
    expect(PICKER_ROUTES).toContain('claude-fable-5-2[1m]');
    expect(PICKER_ROUTES).not.toContain('claude-mythos-5-1[1m]');
    expect(PICKER_ROUTES).not.toContain('claude-mythos-5-2[1m]');

    expect(modelContextLength('fable')).toBe(1_000_000);
    expect(modelContextLength('claude-mythos-5-2')).toBe(1_000_000);
    expect(modelContextLength('claude-haiku-4-5')).toBe(200_000);
    expect(modelContextLength('unqualified-future-model')).toBe(200_000);
    expect(modelContextLength('unqualified-future-model[1m]')).toBeNull();
  });

  it('maps reasoning-off to effort=low on mandatory-thinking models and thinking.disabled elsewhere', () => {
    const mandatory = [
      'haiku',
      'claude-haiku-5-5[1m]',
      'sonnet',
      'sonnet-5.5',
      'claude-sonnet-5-5',
      'opus',
      'claude-opus-5-5',
      'fable',
      'claude-fable-5-2',
      'claude-mythos-5-1',
      'claude-mythos-5-2',
    ];
    for (const route of mandatory) {
      expect(acceptsThinkingDisable(route)).toBe(false);
      for (const reasoning of [{ enabled: false }, { effort: 'none' as const }]) {
        const { body, effort } = buildRequestBody({
          model: route,
          messages: [{ role: 'user', content: 'go' }],
          reasoning,
        });
        expect(body.thinking).toBeUndefined();
        expect(body.context_management).toBeUndefined();
        expect(body.output_config).toEqual({ effort: 'low' });
        expect(effort).toBe('low');
      }
    }

    for (const route of ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-4-5']) {
      expect(acceptsThinkingDisable(route)).toBe(true);
      const { body, effort } = buildRequestBody({
        model: route,
        messages: [{ role: 'user', content: 'go' }],
        reasoning: { enabled: false },
      });
      expect(body.thinking).toEqual({ type: 'disabled' });
      expect(body.context_management).toEqual({ edits: [] });
      expect(body.output_config).toBeUndefined();
      expect(effort).toBeNull();
    }
  });

  it('requests summarized adaptive display on adaptive routes and omits it on Haiku 4.5', () => {
    expect(supportsAdaptiveThinking('claude-haiku-4-5')).toBe(false);
    expect(supportsAdaptiveThinking('haiku-4.5')).toBe(false);
    expect(supportsAdaptiveThinking('haiku')).toBe(true);
    expect(supportsAdaptiveThinking('sonnet')).toBe(true);
    expect(supportsAdaptiveThinking('fable')).toBe(true);

    const haiku45 = buildRequestBody({
      model: 'claude-haiku-4-5',
      messages: [{ role: 'user', content: 'go' }],
      reasoning: { enabled: true, effort: 'medium' },
    });
    expect(haiku45.body.thinking).toBeUndefined();
    expect(haiku45.body.output_config).toEqual({ effort: 'medium' });

    const sonnet = buildRequestBody({
      model: 'sonnet',
      messages: [{ role: 'user', content: 'go' }],
      reasoning: { enabled: true, effort: 'high' },
    });
    expect(sonnet.body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(sonnet.body.output_config).toEqual({ effort: 'high' });
  });

  it('passes the account default through as `default` and keeps everything that keys on the model safe', () => {
    expect(CLAUDE_DEFAULT_MODEL).toBe('default');
    expect(nativeModel('default')).toBe('default');
    // Unknown until it answers: a 200K window, no thinking disable, adaptive thinking allowed.
    expect(modelContextLength('default')).toBe(200_000);
    expect(acceptsThinkingDisable('default')).toBe(false);
    expect(supportsAdaptiveThinking('default')).toBe(true);
    const { body } = buildRequestBody({
      model: 'default',
      messages: [{ role: 'user', content: 'go' }],
      reasoning: { enabled: false },
    });
    expect(body.thinking).toBeUndefined();
    expect(body.output_config).toEqual({ effort: 'low' });
  });

  it('reports only real model names Claude Code says answered', () => {
    expect(answeredModelName('claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(answeredModelName(' claude-opus-5-5[1m] ')).toBe('claude-opus-5-5[1m]');
    for (const raw of ['<synthetic>', 'default', '', 42, null, 'x'.repeat(121), 'two words']) {
      expect(answeredModelName(raw)).toBeNull();
    }
  });
});
