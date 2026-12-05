import type { JsonValue } from '@whombat/core';
import {
  FINANCE_AI_READING_MINOR,
  FINANCE_AI_SHARED_MAIL_MINOR,
  FINANCE_BUSINESS_STOP_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_REMATCH_MINOR,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { detailsForMinor } from './minor-details';

const stale = (origin: JsonValue): JsonValue => ({
  code: 'stale',
  current: { line: { id: 'fbl_1', holder: { dossierId: 'fdo_1' } }, proposal: { id: 'fpr_1', origin } },
});

describe('a refusal’s details as an older app reads them', () => {
  const cost = { kind: 'answer', answer: 'receipt_lost' };
  const own = { kind: 'item_answer', answer: 'own_money' };
  const suspense = { kind: 'answer', answer: 'for_accountant' };

  it('leaves everything for an app at the current minor, and for an internal call', () => {
    const details = stale(cost);
    expect(detailsForMinor(details, FINANCE_AI_SHARED_MAIL_MINOR)).toBe(details);
    expect(detailsForMinor(details, undefined)).toBe(details);
    expect(detailsForMinor(details, FINANCE_RATES_BEFORE_START_MINOR)).toEqual(details);
    expect(detailsForMinor(details, FINANCE_AI_READING_MINOR)).toEqual(details);
    expect(detailsForMinor(details, FINANCE_REMATCH_MINOR)).toEqual(details);
  });

  it('drops beforeStart and suggestedRate below minor 93, keeping the rest', () => {
    const details: JsonValue = {
      code: 'stale',
      current: {
        id: 'fds_1',
        beforeStart: true,
        suggestedRate: { source: 'ecb', currency: 'USD', rate: '0.87', date: '2026-11-02' },
        aiRead: { state: 'reading' },
      },
    };
    expect(detailsForMinor(details, FINANCE_RATES_BEFORE_START_MINOR - 1)).toEqual({
      code: 'stale',
      current: { id: 'fds_1', aiRead: { state: 'reading' } },
    });
  });

  it('drops whether the owner asked for a read below minor 94, keeping the read', () => {
    const details: JsonValue = {
      code: 'stale',
      current: { id: 'fds_1', aiRead: { status: 'reading', askedByOwner: true }, beforeStart: true },
    };
    expect(detailsForMinor(details, FINANCE_AI_SHARED_MAIL_MINOR - 1)).toEqual({
      code: 'stale',
      current: { id: 'fds_1', aiRead: { status: 'reading' }, beforeStart: true },
    });
    expect(detailsForMinor(details, FINANCE_AI_SHARED_MAIL_MINOR)).toEqual(details);
  });

  it('reads a draft stopped with its business as one that no longer fits below minor 91, once', () => {
    const another = {
      code: 'another_draft_first',
      itemRef: 'fcp_1:INV-1',
      side: 'payable',
      byProposalId: 'fpr_2',
      byEntryDate: '2025-10-10',
    };
    const details = (lookReasons: JsonValue[]): JsonValue => ({
      code: 'stale',
      current: { id: 'fpr_1', status: 'draft', lookReasons },
    });
    const codes = (out: JsonValue) =>
      ((out as { current: { lookReasons: { code: string }[] } }).current.lookReasons ?? []).map(
        (r) => r.code,
      );
    const below = FINANCE_BUSINESS_STOP_MINOR - 1;
    expect(codes(detailsForMinor(details([{ code: 'business_stopped' }, another]), below))).toEqual([
      'draft_outdated',
      'another_draft_first',
    ]);
    expect(
      codes(detailsForMinor(details([{ code: 'draft_outdated' }, { code: 'business_stopped' }]), below)),
    ).toEqual(['draft_outdated']);
    expect(codes(detailsForMinor(details([another]), below))).toEqual(['another_draft_first']);
    const kept = details([{ code: 'business_stopped' }, another]);
    expect(detailsForMinor(kept, FINANCE_BUSINESS_STOP_MINOR)).toEqual(kept);
  });

  it('drops a business’s stop day below minor 91, keeping the day KOR ended in a reason', () => {
    const details: JsonValue = {
      code: 'stale',
      current: { id: 'fad_1', legalName: 'Voorbeeld B.V.', startDate: '2025-01-01', endedOn: '2025-09-30' },
      reason: { code: 'kor_ended_no_vat', endedOn: '2026-03-01' },
    };
    expect(detailsForMinor(details, FINANCE_BUSINESS_STOP_MINOR - 1)).toEqual({
      code: 'stale',
      current: { id: 'fad_1', legalName: 'Voorbeeld B.V.', startDate: '2025-01-01' },
      reason: { code: 'kor_ended_no_vat', endedOn: '2026-03-01' },
    });
    expect(detailsForMinor(details, FINANCE_BUSINESS_STOP_MINOR)).toEqual(details);
  });

  it('drops what AI read below AI reading, keeping the rest', () => {
    const details: JsonValue = {
      code: 'stale',
      current: { aiRead: { state: 'reading' }, receipt: { total: 1210, aiPrefilled: true } },
    };
    expect(detailsForMinor(details, FINANCE_AI_READING_MINOR - 1)).toEqual({
      code: 'stale',
      current: { receipt: { total: 1210 } },
    });
  });

  it('drops a cost answer’s origin below the double check, keeping what receipts brought', () => {
    const out = detailsForMinor(stale(cost), FINANCE_REMATCH_MINOR - 1) as {
      current: { line: JsonValue; proposal: { origin: JsonValue } };
    };
    expect(out.current.proposal.origin).toBeNull();
    expect(out.current.line).toEqual({ id: 'fbl_1', holder: { dossierId: 'fdo_1' } });
    const kept = detailsForMinor(stale(own), FINANCE_REMATCH_MINOR - 1) as {
      current: { proposal: JsonValue };
    };
    expect(kept.current.proposal).toEqual({ id: 'fpr_1', origin: own });
  });

  it('drops receipts’ keys and both origins below receipts, and keeps any other answer', () => {
    const below = FINANCE_RECEIPTS_MINOR - 1;
    for (const origin of [cost, own]) {
      const out = detailsForMinor(stale(origin), below) as {
        current: { line: JsonValue; proposal: { origin: JsonValue } };
      };
      expect(out.current.proposal.origin).toBeNull();
      expect(out.current.line).toEqual({ id: 'fbl_1' });
    }
    const out = detailsForMinor(stale(suspense), below) as { current: { proposal: { origin: JsonValue } } };
    expect(out.current.proposal.origin).toEqual(suspense);
  });
});
