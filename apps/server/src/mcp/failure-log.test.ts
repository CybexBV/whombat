import { describe, expect, it } from 'vitest';
import { toolFailureLog } from './failure-log';

describe('a tool’s unexpected failure in the log', () => {
  const err = new TypeError('Acme Supplies B.V. owes €121,00 on 2027-001');

  it('keeps only the kind for a Finance or Vault tool', () => {
    for (const tool of ['finance_document_text', 'finance_post', 'vault_save'])
      expect(toolFailureLog(tool, err)).toEqual({ err: 'TypeError', tool });
    expect(toolFailureLog('finance_overview', 'not an error')).toEqual({
      err: 'error',
      tool: 'finance_overview',
    });
  });

  it('keeps the whole error for any other tool', () => {
    expect(toolFailureLog('post_message', err)).toEqual({ err, tool: 'post_message' });
  });
});
