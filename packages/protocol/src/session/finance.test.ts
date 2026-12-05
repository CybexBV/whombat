import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { assistantSetting } from './assistant-settings/index.js';
import { FINANCE_CHANGE_OPS, FINANCE_EXPORT_READ_OPS, financeOp } from './finance.js';
import { ADMIN_SESSION_OPS, MEMBER_SESSION_OPS } from './members.js';
import { DownloadResource, UploadTarget } from './messages.js';
import { OPERATION_SAFETY, type OperationSafety } from './operation-safety.js';
import { API_OPERATIONS, createOperationAllowlist, EXPORT_READ_OPS, SECRET_API_OPS } from './operations.js';
import {
  FINANCE_ADDRESS_MINOR,
  FINANCE_AI_READING_MINOR,
  FINANCE_AI_SHARED_MAIL_MINOR,
  FINANCE_ANSWERS_MINOR,
  FINANCE_BANK_LINK_MINOR,
  FINANCE_COST_ANSWERS_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_ECB_RATES_MINOR,
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_FILES_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_MAIL_TRIAL_MINOR,
  FINANCE_MINOR,
  FINANCE_NUMBERLESS_MINOR,
  FINANCE_PAYS_ITEM_MINOR,
  FINANCE_PERIOD_PACKAGE_MINOR,
  FINANCE_PRIVATE_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_REMATCH_MINOR,
  FINANCE_TODO_MINOR,
  FINANCE_VAT_FILED_MINOR,
  FINANCE_VAT_SCHEME_MINOR,
  FINANCE_YEAR_END_MINOR,
  SESSION_PROTOCOL,
} from './version.js';

const finance = [...API_OPERATIONS.values()].filter((spec) => financeOp(spec.op));
const safety = OPERATION_SAFETY as Record<string, OperationSafety>;

describe('Whombat Finance over the session (minor 30, its address look-up 31, its documents in Files 32, To do 33, private 34, a mailbox’s test run 35)', () => {
  it('is one op per Finance endpoint, at the current minor', () => {
    expect(finance.map((s) => s.op).sort()).toEqual(
      Object.keys(api.finance)
        .map((action) => `finance.${action}`)
        .sort(),
    );
    expect(FINANCE_MINOR).toBe(30);
    // Looking up an address came one minor later, the documents in Files one after that, To do, the figures and the
    // VAT answer one more, a private invoice one more, a mailbox's test run one more, the bank-line guards one more.
    expect(FINANCE_ADDRESS_MINOR).toBe(31);
    expect(FINANCE_FILES_MINOR).toBe(32);
    expect(FINANCE_TODO_MINOR).toBe(33);
    expect(FINANCE_PRIVATE_MINOR).toBe(34);
    expect(FINANCE_MAIL_TRIAL_MINOR).toBe(35);
    expect(FINANCE_GUARDS_MINOR).toBe(36);
    expect(FINANCE_PAYS_ITEM_MINOR).toBe(37);
    expect(FINANCE_NUMBERLESS_MINOR).toBe(38);
    expect(FINANCE_FORMS_MINOR).toBe(39);
    expect(FINANCE_ANSWERS_MINOR).toBe(40);
    expect(FINANCE_ECB_RATES_MINOR).toBe(45);
    expect(FINANCE_EENMANSZAAK_MINOR).toBe(43);
    expect(FINANCE_DEADLINES_MINOR).toBe(52);
    expect(FINANCE_PERIOD_PACKAGE_MINOR).toBe(54);
    expect(FINANCE_VAT_SCHEME_MINOR).toBe(61);
    expect(FINANCE_RECEIPTS_MINOR).toBe(62);
    expect(FINANCE_REMATCH_MINOR).toBe(67);
    expect(FINANCE_COST_ANSWERS_MINOR).toBe(68);
    // The bank link came later; its number is whatever the landing order gave it.
    expect(FINANCE_BANK_LINK_MINOR).toBeGreaterThan(FINANCE_ANSWERS_MINOR);
    expect(FINANCE_AI_READING_MINOR).toBe(71);
    // A later change's minor goes above it, so this test never needs editing when another one lands.
    expect(FINANCE_ANSWERS_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    // The year-end checklist came after the quick answers.
    expect(FINANCE_YEAR_END_MINOR).toBeGreaterThan(FINANCE_ANSWERS_MINOR);
    expect(FINANCE_YEAR_END_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_EENMANSZAAK_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_ECB_RATES_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_DEADLINES_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_PERIOD_PACKAGE_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_VAT_SCHEME_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_REMATCH_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_COST_ANSWERS_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_BANK_LINK_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_VAT_FILED_MINOR).toBe(72);
    expect(FINANCE_VAT_FILED_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_ICP_MINOR).toBe(73);
    expect(FINANCE_ICP_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
    expect(FINANCE_AI_SHARED_MAIL_MINOR).toBe(93);
    expect(FINANCE_AI_SHARED_MAIL_MINOR).toBeLessThanOrEqual(SESSION_PROTOCOL.minor);
  });

  it('keeps every change out of receipts and never resends one by itself', () => {
    const changes = finance.filter((s) => s.mutating).map((s) => s.op);
    expect(changes.sort()).toEqual([...FINANCE_CHANGE_OPS].sort());
    for (const op of changes) {
      expect(SECRET_API_OPS, op).toContain(op);
      expect(safety[op]?.retry, op).toBe('never');
    }
    for (const op of ['finance.proposalsApprove', 'finance.entriesReverse', 'finance.periodsReopen'])
      expect(safety[op]?.destructive, op).toBe(true);
    for (const spec of finance.filter((s) => !s.mutating))
      expect(safety[spec.op]?.retry, spec.op).toBe('safe');
  });

  it('reads large pages through an export stream, and never through the assistant’s settings', () => {
    for (const op of FINANCE_EXPORT_READ_OPS) {
      expect(EXPORT_READ_OPS, op).toContain(op);
      expect(API_OPERATIONS.get(op)?.mutating, op).toBe(false);
    }
    for (const spec of finance) expect(assistantSetting(spec.op).access, spec.op).toBe('none');
  });

  it('is never a member’s or an admin’s: their sessions don’t have one', () => {
    const allow = createOperationAllowlist();
    for (const op of [...MEMBER_SESSION_OPS, ...ADMIN_SESSION_OPS]) expect(financeOp(op), op).toBe(false);
    for (const spec of finance) {
      expect(allow.resolve(spec.op, { enrolled: true, member: true }), spec.op).toEqual({
        ok: false,
        code: 'unknown_op',
      });
      expect(allow.resolve(spec.op, { enrolled: true, member: true, admin: true }), spec.op).toEqual({
        ok: false,
        code: 'unknown_op',
      });
      expect(allow.resolve(spec.op, { enrolled: true }).ok, spec.op).toBe(true);
    }
  });

  it('carries a document’s bytes to and from the archive', () => {
    expect(
      UploadTarget.parse({ type: 'finance-document', burrow: 'burrow-hq', uploadId: 'fup_abc' }),
    ).toMatchObject({ type: 'finance-document' });
    expect(
      DownloadResource.parse({ type: 'finance-document', burrow: 'burrow-hq', documentId: 'fdc_abc' }),
    ).toMatchObject({ type: 'finance-document' });
    expect(
      UploadTarget.safeParse({ type: 'finance-document', burrow: 'burrow-hq', uploadId: 'att_abc' }).success,
    ).toBe(false);
  });
});
