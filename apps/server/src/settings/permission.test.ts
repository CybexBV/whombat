import { describe, expect, it } from 'vitest';
import { scopeWords } from './permission';

describe('where a key holds, on its card', () => {
  it('names each part for what it is, every connection by its name, and an empty list as none', () => {
    const labels = new Map([['con_1', 'Gmail']]);
    const repo = scopeWords({ repos: ['team/billing'] }, labels);
    const branch = scopeWords({ branches: ['team/billing'] }, labels);
    expect(repo).not.toBe(branch);
    expect(scopeWords({ repos: ['a', 'b', 'c', 'd'], connections: ['con_1'] }, labels)).toContain('d');
    expect(scopeWords({ connections: ['con_1'] }, labels)).toContain('Gmail');
    expect(scopeWords({ repos: [] }, labels)).toContain('none');
    expect(scopeWords({}, labels)).toBe('');
    expect(scopeWords(undefined, labels)).toBe('');
  });
});
