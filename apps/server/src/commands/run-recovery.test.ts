/**
 * What the runner could not do, as people read it (run-checkout.md RC-09; resourceful-agents.md RA-DS55): one period,
 * never two, and the runner's own “could not check out” not said twice.
 */
import { describe, expect, it } from 'vitest';
import { asSentence, workspaceProblemLines } from './run-recovery';

describe('workspaceProblemLines', () => {
  it('reads a checkout problem once, and keeps the reason’s own period', () => {
    const [line] = workspaceProblemLines([
      { step: 'checkout', message: 'could not check out acme/web@feat/x: Nobody has connected GitHub yet.' },
    ]);
    expect(line).toMatch(/^Whombat /);
    expect(line?.match(/check out/g)).toHaveLength(1);
    expect(line).toContain('acme/web@feat/x: Nobody has connected GitHub yet.');
    expect(asSentence(line as string)).toBe(line);
  });

  it('other steps keep their words, and get a period only when they have none', () => {
    const [push, land] = workspaceProblemLines([
      { step: 'push', message: 'GitHub refused the push' },
      { step: 'land', message: 'feat/x moved in the clone.' },
    ]);
    expect(push).toMatch(/: GitHub refused the push$/);
    expect(asSentence(push as string)).toBe(`${push}.`);
    expect(asSentence(land as string)).toBe(land);
    expect(asSentence('Is it there?')).toBe('Is it there?');
  });
});
