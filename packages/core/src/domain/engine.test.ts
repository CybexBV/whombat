import { describe, expect, it } from 'vitest';
import { engineOfSessionId, isDiggerSessionId } from './engine';

describe('engine session ids', () => {
  it('tells a Digger session from a Hermes one by its prefix', () => {
    expect(isDiggerSessionId('digger:abc')).toBe(true);
    expect(isDiggerSessionId('digger:')).toBe(false);
    expect(isDiggerSessionId('hermes:abc')).toBe(false);
    expect(isDiggerSessionId(null)).toBe(false);
    expect(engineOfSessionId('digger:abc')).toBe('digger');
    expect(engineOfSessionId('hermes:abc')).toBe('hermes');
    expect(engineOfSessionId(null)).toBeNull();
  });
});
