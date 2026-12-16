import { describe, expect, it } from 'vitest';
import {
  askerRefusal,
  HOME_RULE_REUSE_MINOR,
  RuleReuseInput,
  RuleReuseOutput,
  readCall,
} from '../src/v2/index.js';

describe('Room copies in Home API 2.20', () => {
  it('needs support at both ends and a person who administers the home', () => {
    const call = 'rules.reuse';
    const ask = (a: number, b: number) => readCall('home_box', call, { action: 'list' }, a, b).ok;
    expect(HOME_RULE_REUSE_MINOR).toBe(20);
    expect(ask(19, 20)).toBe(false);
    expect(ask(20, 19)).toBe(false);
    expect(ask(20, 20)).toBe(true);
    for (const role of ['owner', 'admin'] as const)
      expect(askerRefusal(call, { who: 'person', role })).toBeNull();
    expect(askerRefusal(call, { who: 'person', role: 'member' })).toBeTruthy();
    expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] })).toBeTruthy();
    expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] })).toBeTruthy();
  });
  it('only accepts a complete mapping proposal or one ticket for a write', () => {
    const edit = {
      kind: 'reuse',
      name: 'Morning',
      rule: 'hr_aaaaaaaaaaaaaaaa',
      room: 'hall',
      mapping: [{ from: 'lamp.on', to: 'hall-lamp.on' }],
    };
    const preview = { action: 'preview', edit };
    expect(RuleReuseInput.parse(preview)).toEqual(preview);
    for (const patch of [
      { mapping: [] },
      { mapping: Array(65).fill(edit.mapping[0]) },
      { name: '' },
      { kind: 'routine' },
      { actions: [] },
      { on: true },
    ]) {
      expect(RuleReuseInput.safeParse({ ...preview, edit: { ...edit, ...patch } }).success).toBe(false);
    }
    expect(RuleReuseInput.safeParse({ action: 'save', review: 'abcdefgh', edit }).success).toBe(false);
    expect(
      RuleReuseOutput.safeParse({ status: 'saved', created: edit.rule, undo: 'abcdefgh', on: true }).success,
    ).toBe(false);
  });
});
