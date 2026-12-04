import type { DispatchContext } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { FINANCE_READ_REFUSED, hermesPolicy } from '../hermes/policy';
import { personal } from '../testing/contexts';
import { turnPrompt } from './prompt';

function financeReadContext(over: Partial<DispatchContext> = {}): DispatchContext {
  return {
    ...personal,
    dispatch: {
      ...personal.dispatch,
      id: 'dsp_finread00001',
      trigger: 'finance_read',
      mode: 'reply',
      messageId: null,
      threadRootId: 'msg_synth0000001',
    },
    trigger: null,
    window: [],
    thread: null,
    facts: ['People: Secret Person', 'Repositories you work in: private/secret-repo'],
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
      runId: 'fai_run000000001',
      dossierId: 'fds_dos000000001',
      documentId: 'fdc_doc000000001',
      isReceipt: true,
      fileName: 'bon-shell.jpg',
      mediaType: 'image/jpeg',
      pageCount: null,
      baseCurrency: 'EUR',
    },
    ...over,
  };
}

describe('finance_read isolated prompt and policy', () => {
  it('builds a single-document prompt that omits notes, facts and other books and instructs finance_document_report', () => {
    const prompt = turnPrompt(financeReadContext());
    expect(prompt).toContain('finance_document_report');
    expect(prompt).toContain('bon-shell.jpg');
    expect(prompt).toContain('EUR');
    expect(prompt).not.toContain('Secret personal notes');
    expect(prompt).not.toContain('Secret Person');
    expect(prompt).not.toContain('private/secret-repo');
  });

  it('allows only finance_document_report and blocks every other tool in hermesPolicy for finance_read', () => {
    const policy = hermesPolicy(financeReadContext());
    expect(policy.default).toBe('block');
    expect(policy.review).toBe(false);
    expect(policy.rules).toHaveLength(2);
    expect(policy.rules[0]?.action).toBe('allow');
    expect(policy.rules[0]?.tools.every((pattern) => pattern.includes('finance_document_report'))).toBe(true);
    expect(policy.rules[1]).toEqual({ tools: ['*'], action: 'block', message: FINANCE_READ_REFUSED });
  });
});
