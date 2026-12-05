import { describe, expect, it } from 'vitest';
import type { ProviderModel } from '../domain/models.js';
import {
  agentBackgroundModelChangeText,
  agentEffortChangeText,
  agentModelChangeText,
  agentModelSummary,
  backgroundModelLabel,
  defaultModelLabel,
  effortLabel,
  MODEL_EFFORT_COPY,
  modelFallbackText,
  modelLabel,
} from './models.js';

const models: ProviderModel[] = [
  { id: 'opus', label: 'Opus', description: null, efforts: ['low', 'high'], isDefault: true },
  { id: 'sonnet', label: 'Sonnet', description: null, efforts: ['low', 'high'], isDefault: false },
];

describe('model and effort copy (CT-333)', () => {
  it('names the default model when the list says which', () => {
    expect(defaultModelLabel(models)).toBe('Default (Opus)');
    expect(defaultModelLabel(undefined)).toBe('Default');
    expect(modelLabel(models, 'sonnet')).toBe('Sonnet');
    expect(modelLabel(models, 'claude-fable-5-1[1m]')).toBe('claude-fable-5-1[1m]');
    expect(modelLabel(models, undefined)).toBe('Default (Opus)');
  });

  it('labels efforts, automatic when none', () => {
    expect(effortLabel('xhigh')).toBe('Extra high');
    expect(effortLabel(undefined)).toBe('Automatic');
  });

  it('summarises a runtime, nothing for the defaults', () => {
    expect(agentModelSummary({ model: 'sonnet', effort: 'high' }, models)).toBe('Sonnet · High effort');
    expect(agentModelSummary({ model: 'sonnet' }, models)).toBe('Sonnet');
    expect(agentModelSummary({ effort: 'max' }, models)).toBe('Default model · Max effort');
    expect(agentModelSummary({}, models)).toBeNull();
  });

  it('writes the Keys lines with the agent and the choice', () => {
    expect(agentModelChangeText('Banjo', 'Sonnet')).toMatch(/Banjo.*Sonnet/);
    expect(agentBackgroundModelChangeText('Banjo', 'Sonnet')).toMatch(/Banjo.*background.*Sonnet/);
    expect(agentEffortChangeText('Banjo', null)).toContain('Automatic');
    expect(agentEffortChangeText('Banjo', 'high')).toContain('High');
  });

  it('labels the background model: the main one’s when none, else its own name or id', () => {
    expect(backgroundModelLabel(models, null)).toBe(MODEL_EFFORT_COPY.backgroundModelSame);
    expect(backgroundModelLabel(models, 'sonnet')).toBe('Sonnet');
    expect(backgroundModelLabel(models, 'haiku')).toBe('haiku');
  });

  it('says where the model wasn’t available', () => {
    expect(modelFallbackText('Banjo', 'Fable', { kind: 'account', name: 'Sara' })).toMatch(
      /Fable.*Sara.*Banjo/,
    );
    expect(modelFallbackText('Banjo', 'Fable', { kind: 'gateway', name: 'Fusebox' })).toContain('Fusebox');
    expect(modelFallbackText('Banjo', 'Fable', { kind: 'org', name: null })).toContain('organization');
  });
});
