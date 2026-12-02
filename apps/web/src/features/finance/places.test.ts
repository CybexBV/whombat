/**
 * Where Finance shows and how its addresses read (Whombat finance.md): the sidebar's place only for the owner of a box
 * that speaks Finance once it is on, its row after Automations, the addresses of its tabs, a business's form in
 * Settings, and the business form's changes.
 */
import {
  financeAddressLookup,
  financeAvailable,
  financeSettingsShown,
  financeShown,
} from '@whombat/client/finance';
import type { FinanceAdministration } from '@whombat/core';
import { FINANCE_ADDRESS_MINOR, FINANCE_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { validateSettingsSearch } from '../../app/routing/search';
import { buildAssistantSidebarModel } from '../../app/shell/assistantSidebarModel';
import { parseShellLocation } from '../../app/shell/location';
import { changedFields, changeFieldKeys, draftOf, newBusinessDraft } from './BusinessForm';
import { financeAlias, isFinanceTabParam, validateFinanceSearch } from './search';

const speaks = { major: SESSION_PROTOCOL.major, minor: FINANCE_MINOR };
const older = { major: SESSION_PROTOCOL.major, minor: FINANCE_MINOR - 1 };

const navIds = (finance: boolean | undefined) =>
  buildAssistantSidebarModel(
    {
      burrow: { name: 'Burrow HQ', slug: 'burrow-hq' } as never,
      me: { id: 'prn_mara', name: 'Mara' } as never,
    },
    { location: { kind: 'finance' }, things: [], chats: [], needsYou: null, finance },
  ).nav.map((r) => [r.id, r.selected] as const);

describe('Finance’s place', () => {
  it('shows only for the owner, on a box that speaks Finance, once it is on', () => {
    expect(financeShown({ protocol: speaks, owner: true, enabled: true })).toBe(true);
    expect(financeShown({ protocol: speaks, owner: true, enabled: false })).toBe(false);
    // Unknown yet: it doesn't flash in.
    expect(financeShown({ protocol: speaks, owner: true, enabled: undefined })).toBe(false);
    expect(financeShown({ protocol: speaks, owner: false, enabled: true })).toBe(false);
    expect(financeShown({ protocol: older, owner: true, enabled: true })).toBe(false);
    expect(financeShown({ protocol: null, owner: true, enabled: true })).toBe(false);
  });

  it('asks a business’s address as its postcode and number only of a box that looks it up', () => {
    expect(financeAddressLookup({ major: SESSION_PROTOCOL.major, minor: FINANCE_ADDRESS_MINOR })).toBe(true);
    expect(financeAddressLookup(speaks)).toBe(false);
    expect(financeAddressLookup(null)).toBe(false);
  });

  it('keeps Settings → Finance for the owner, on or off, where it is turned on', () => {
    expect(financeSettingsShown({ protocol: speaks, owner: true })).toBe(true);
    expect(financeSettingsShown({ protocol: speaks, owner: false })).toBe(false);
    expect(financeSettingsShown({ protocol: older, owner: true })).toBe(false);
    expect(financeAvailable({ protocol: speaks, owner: true })).toBe(true);
  });

  it('sits after Automations in the sidebar, selected on its pages, and is absent otherwise', () => {
    const ids = navIds(true).map(([id]) => id);
    expect(ids.indexOf('finance')).toBe(ids.indexOf('automations') + 1);
    expect(navIds(true).find(([id]) => id === 'finance')?.[1]).toBe(true);
    expect(navIds(false).map(([id]) => id)).not.toContain('finance');
    expect(navIds(undefined).map(([id]) => id)).not.toContain('finance');
  });

  it('is the place of its tabs and of a document’s dossier', () => {
    expect(parseShellLocation('/finance')).toEqual({ kind: 'finance' });
    expect(parseShellLocation('/finance/bank')).toEqual({ kind: 'finance' });
    expect(parseShellLocation('/finance/documents/fds_abc')).toEqual({ kind: 'finance' });
  });
});

describe('Finance’s addresses', () => {
  it('keeps the business, the Inbox’s group and each tab’s own choices', () => {
    expect(
      validateFinanceSearch({
        admin: 'staging',
        reason: 'choose_administration',
        filter: 'todo',
        q: ' acme ',
      }),
    ).toEqual({ admin: 'staging', reason: 'choose_administration', filter: 'todo', q: ' acme ' });
    expect(
      validateFinanceSearch({ admin: 'fad_hold', report: 'vat', period: '2027-Q1', account: '1100' }),
    ).toEqual({
      admin: 'fad_hold',
      report: 'vat',
      period: '2027-Q1',
      account: '1100',
    });
    expect(validateFinanceSearch({ kind: 'camt053' })).toEqual({ kind: 'camt053' });
    // Every report has its own name, the trial balance too; a document's page knows it was opened from To do.
    for (const report of ['profit_loss', 'vat', 'open', 'trial', 'bookings', 'compare'])
      expect(validateFinanceSearch({ report }).report).toBe(report);
    expect(validateFinanceSearch({ from: 'todo' })).toEqual({ from: 'todo' });
  });

  it('drops what isn’t one of its values, so a stale link still opens the page', () => {
    expect(
      validateFinanceSearch({
        admin: 'someone',
        reason: 'why',
        filter: 'x',
        report: 'journal',
        period: 'Q5',
        kind: 'pdf',
        from: 'inbox',
      }),
    ).toEqual({});
  });

  it('has an address of its own for each page but the overview, Import among them', () => {
    expect(isFinanceTabParam('todo')).toBe(true);
    expect(isFinanceTabParam('reports')).toBe(true);
    expect(isFinanceTabParam('import')).toBe(true);
    expect(isFinanceTabParam('overview')).toBe(false);
    expect(isFinanceTabParam('questions')).toBe(false);
    expect(isFinanceTabParam('settings')).toBe(false);
  });

  it('sends the old tabs’ addresses to what took their place, with what they carried', () => {
    expect(financeAlias('questions', { admin: 'staging', reason: 'choose_administration' })).toEqual({
      tab: 'todo',
      search: { admin: 'staging', reason: 'choose_administration' },
    });
    expect(financeAlias('journal', { admin: 'fad_hold', period: '2027-04' })).toEqual({
      tab: 'reports',
      search: { admin: 'fad_hold', period: '2027-04', report: 'bookings' },
    });
    expect(financeAlias('bank', {})).toBeNull();
  });

  it('opens a business’s form in Settings → Finance, and only there', () => {
    expect(validateSettingsSearch({ tab: 'finance', admin: 'fad_hold' })).toMatchObject({
      tab: 'finance',
      admin: 'fad_hold',
    });
    expect(validateSettingsSearch({ tab: 'finance', admin: 'new' })).toMatchObject({ admin: 'new' });
    expect(validateSettingsSearch({ tab: 'finance', admin: 'x y' }).admin).toBeUndefined();
    expect(validateSettingsSearch({ tab: 'profile', admin: 'fad_hold' }).admin).toBeUndefined();
  });
});

describe('the business form', () => {
  const admin: FinanceAdministration = {
    ...newBusinessDraft('2027-04-14'),
    id: 'fad_hold',
    name: 'Voorbeeld Holding',
    legalName: 'Voorbeeld Holding B.V.',
    vatId: 'NL000099998B57',
    ledgerOfRecord: { kind: 'whombat' },
    version: 3,
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
  };

  it('starts a new business on the first of this year, its VAT per quarter, filed by the accountant', () => {
    expect(newBusinessDraft('2027-04-14')).toMatchObject({
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      baseCurrency: 'EUR',
    });
  });

  it('sends only what changed', () => {
    const before = draftOf(admin);
    expect(before).not.toHaveProperty('id');
    expect(before).not.toHaveProperty('version');
    const after = {
      ...before,
      vatPeriod: 'month' as const,
      formerNames: [{ name: 'Voorbeeld Beheer B.V.', until: '2025-12-31' }],
    };
    expect(changedFields(before, after)).toEqual({
      vatPeriod: 'month',
      formerNames: [{ name: 'Voorbeeld Beheer B.V.', until: '2025-12-31' }],
    });
    expect(changedFields(before, before)).toEqual({});
  });

  it('names a change’s fields as the form does, an account’s as Accounts, each once', () => {
    expect(
      changeFieldKeys({ vatPeriod: {}, 'accounts.4100': {}, 'accounts.4200': {}, officialFilerNote: {} }),
    ).toEqual(['fin.biz.vatEvery', 'fin.set.accounts', 'fin.biz.filer']);
  });
});
