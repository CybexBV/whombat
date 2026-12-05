/** The agent's KEYS rows as Settings → Agent shows them on the web and the phone. How grants are written is core's. */
import { ALL_KEY_OPTIONS, RISK_KEY_OPTIONS } from '@whombat/core/keys';
import { describe, expect, it } from 'vitest';
import {
  allKeyOptions,
  keyPlace,
  keyRowOptions,
  liveKeyRows,
  ownKeyOptions,
  selectedKeys,
  tierKeyRows,
} from './agentKeys';

const row = (rows: ReturnType<typeof liveKeyRows>, keyId: string) =>
  rows.find((r) => r.option.keyId === keyId);

describe('All keys as the switches stand (S2, AP-253, AP-679)', () => {
  const options = ownKeyOptions(ALL_KEY_OPTIONS);

  it('shows “Browse the web” on and locked while “Use a web browser” is on, and sends only the browser key', () => {
    const on = new Set(['browser.use', 'pr.comment']);
    const rows = liveKeyRows(options, (k) => on.has(k));
    expect(row(rows, 'web.browse')).toMatchObject({
      checked: true,
      includedWith: 'browser.use',
      note: 'included with the browser',
    });
    expect(selectedKeys(rows)).toEqual(expect.arrayContaining(['pr.comment', 'browser.use']));
    expect(selectedKeys(rows)).not.toContain('web.browse');
  });

  it('makes it an ordinary row again once the browser is off', () => {
    const rows = liveKeyRows(options, (k) => k === 'web.browse');
    expect(row(rows, 'web.browse')).toMatchObject({ checked: true, includedWith: null, note: null });
    expect(row(rows, 'browser.use')?.checked).toBe(false);
    expect(selectedKeys(rows)).toEqual(['web.browse']);
  });

  it('leaves the three-state keys out of the switches: the rows and connected services’ changes (CT-246)', () => {
    const rows = liveKeyRows([...RISK_KEY_OPTIONS, ...options], () => true);
    for (const key of ['deploy', 'merge', 'refunds.issue', 'connections.write'])
      expect(row(rows, key)).toBeUndefined();
    expect(row(rows, 'pr.approve')?.checked).toBe(true);
  });

  it('lists every key; a pack’s tools are gone', () => {
    expect(allKeyOptions().map((o) => o.keyId)).not.toContain('packs.tool.write');
    expect(allKeyOptions().map((o) => o.keyId)).toContain('connections.write');
  });
});

describe('Keys by risk: six rows, Off · Ask · On (RA-01, RA-02; AP-678)', () => {
  const tiers = (deployWorkflow?: boolean) =>
    tierKeyRows(keyRowOptions(RISK_KEY_OPTIONS), (_, o) => o.defaultTier ?? 'cannot', deployWorkflow);

  it('opens all six rows at Ask', () => {
    expect(tiers().map((r) => [r.row, r.tier])).toEqual([
      ['deploy', 'ask'],
      ['merge', 'ask'],
      ['branch.main.push', 'ask'],
      ['commands.destructive', 'ask'],
      ['messages.external', 'ask'],
      ['refunds.issue', 'ask'],
    ]);
  });

  it('gives Deploy its hint only when the Whombat has no deploy workflow', () => {
    const hint = (w?: boolean) => tiers(w).map((r) => r.hint);
    const none = [null, null, null, null, null, null];
    expect(hint(false)).toEqual(['No deploy workflow is set up on this Whombat yet.', ...none.slice(1)]);
    expect(hint(true)).toEqual(none);
    expect(hint(undefined)).toEqual(none);
  });
});

describe('Keys’ `?key=` (AP-250, AP-679)', () => {
  const rows = keyRowOptions(RISK_KEY_OPTIONS);
  const all = allKeyOptions();

  it('finds a key’s row, a key under All keys, or nothing', () => {
    expect(keyPlace('deploy.staging', rows, all)).toEqual({ place: 'row', keyId: 'deploy' });
    expect(keyPlace('billing.write', rows, all)).toEqual({ place: 'row', keyId: 'refunds.issue' });
    expect(keyPlace('web.browse', rows, all)).toEqual({ place: 'all', keyId: 'web.browse' });
    // A person's own mail is a switch under All keys too, at its cap (contracts 0.123.0 `ACCOUNT_KEYS`).
    expect(keyPlace('mail.send', rows, all)).toEqual({ place: 'all', keyId: 'mail.send' });
    expect(keyPlace('agents.manage', rows, all)).toBeNull();
  });
});
