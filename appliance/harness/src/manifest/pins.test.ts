import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Component, rootIn, treeIn } from './pins.ts';

describe('a component that is a folder of its repository (control and the relay in whombat-cloud)', () => {
  const commit = 'c'.repeat(40);

  it('has its root in its folder when the checkout holds it there, else the whole checkout', () => {
    const checkout = mkdtempSync(join(tmpdir(), 'pins-dir-'));
    mkdirSync(join(checkout, 'control'));
    expect(rootIn(checkout, { dir: 'control' })).toBe(join(checkout, 'control'));
    expect(treeIn(checkout, { dir: 'control', commit })).toBe(`${commit}:control`);
    // The whole checkout at a commit from before it moved there, and without a folder.
    const before = mkdtempSync(join(tmpdir(), 'pins-dir-'));
    expect(rootIn(before, { dir: 'control' })).toBe(before);
    expect(treeIn(before, { dir: 'control', commit })).toBe(commit);
    expect(rootIn(before, {})).toBe(before);
  });

  it('takes a folder name, never a path out of the repository', () => {
    const base = {
      id: 'whombat-api',
      repository: 'whombat-api',
      source: '~/Code/whombat-cloud',
      ref: 'main',
      commit,
      version: '0.1.0',
    };
    expect(Component.parse({ ...base, dir: 'control' }).dir).toBe('control');
    expect(Component.parse(base).dir).toBeUndefined();
    expect(() => Component.parse({ ...base, dir: '../x' })).toThrow();
    expect(() => Component.parse({ ...base, dir: 'a/b' })).toThrow();
  });
});
