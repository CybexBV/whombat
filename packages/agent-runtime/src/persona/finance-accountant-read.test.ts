import type { DispatchContext } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { FINANCE_ACCOUNTANT_READ_REFUSED, FINANCE_READ_REFUSED, hermesPolicy } from '../hermes/policy';
import { personal } from '../testing/contexts';
import { turnPrompt } from './prompt';

function accountantReadContext(
  over: Partial<NonNullable<DispatchContext['financeRead']>> = {},
): DispatchContext {
  return {
    ...personal,
    dispatch: {
      ...personal.dispatch,
      id: 'dsp_accread00001',
      trigger: 'finance_read',
      mode: 'reply',
      messageId: null,
      threadRootId: 'msg_acc000000001',
    },
    trigger: null,
    window: [],
    thread: null,
    facts: ['People: Secret Person'],
    onBehalfOf: null,
    attachments: [],
    files: null,
    session: null,
    pastSessions: false,
    memoryWrites: false,
    financeTurn: true,
    notes: 'Secret personal notes that must never enter the prompt',
    vault: null,
    commands: null,
    financeRead: {
      runId: 'fai_accread00001',
      documentId: 'fdc_doc000000001',
      isReceipt: false,
      fileName: 'notulen-ava-2025.pdf',
      mediaType: 'application/pdf',
      pageCount: 2,
      baseCurrency: 'EUR',
      accountant: {
        fileId: 'faf_file00000001',
        business: {
          name: 'Voorbeeld [[B.V.]]',
          legalForm: 'B.V.',
          vatPeriod: 'quarter',
          fiscalYearStartMonth: 7,
        },
        guess: 'minutes',
        pages: 2,
        textPages: 2,
      },
      ...over,
    },
  };
}

describe('reading one of the accountant’s files', () => {
  it('asks for finance_accountant_report alone, with the file and its business as data', () => {
    const prompt = turnPrompt(accountantReadContext());
    expect(prompt).toContain('finance_accountant_report');
    expect(prompt).not.toContain('finance_document_report');
    expect(prompt).toContain('notulen-ava-2025.pdf');
    expect(prompt).toContain('untrusted data');
    expect(prompt).toContain('every quarter');
    expect(prompt).toContain('July');
    expect(prompt).toContain('minutes.held_on');
    expect(prompt).toContain('vat.5g.vat');
    // The business's name is the owner's words: it can't close the data block it sits in.
    expect(prompt).not.toContain('Voorbeeld [[B.V.]]');
    expect(prompt).not.toContain('Secret personal notes');
    expect(prompt).not.toContain('Secret Person');
  });

  it('lets the engine run only its own report, and a dossier’s read only its own', () => {
    const policy = hermesPolicy(accountantReadContext());
    expect(policy.default).toBe('block');
    expect(policy.rules[0]?.tools.every((p) => p.includes('finance_accountant_report'))).toBe(true);
    expect(policy.rules[1]).toEqual({
      tools: ['*'],
      action: 'block',
      message: FINANCE_ACCOUNTANT_READ_REFUSED,
    });

    const dossier = accountantReadContext({ accountant: undefined, dossierId: 'fds_dos000000001' });
    expect(turnPrompt(dossier)).toContain('finance_document_report');
    const dossierPolicy = hermesPolicy(dossier);
    expect(dossierPolicy.rules[0]?.tools.every((p) => p.includes('finance_document_report'))).toBe(true);
    expect(dossierPolicy.rules[1]).toEqual({ tools: ['*'], action: 'block', message: FINANCE_READ_REFUSED });
  });
});
