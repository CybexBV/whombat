/**
 * Asking the assistant from To do with a business or VAT period picked: the selection travels as data with its words
 * for the pill, and a question asked in that thread reads To do, and goes back to it, with the same selection.
 */
import { describe, expect, it } from 'vitest';
import { todoSelection } from './AskAssistantTodo';
import { questionSearch } from './ChatQuestionCard';

const fmt = { period: (key: string) => (key === '2026-Q1' ? 'Q1 2026' : key) };
const BIZ = { id: 'fad_acme', name: 'Acme' };

describe('the To do selection the assistant keeps to', () => {
  it('carries the business and the period as data, with their words', () => {
    expect(todoSelection(BIZ, '2026-Q1', fmt)).toEqual({
      start: { scope: { administrationId: 'fad_acme', period: '2026-Q1' }, label: 'Acme · Q1 2026' },
      words: 'Acme, Q1 2026',
    });
    expect(todoSelection(null, '2026-Q1', fmt)?.start).toEqual({
      scope: { period: '2026-Q1' },
      label: 'Q1 2026',
    });
    expect(todoSelection(BIZ, undefined, fmt)?.start.scope).toEqual({ administrationId: 'fad_acme' });
    expect(todoSelection(null, undefined, fmt)).toBeNull();
  });

  it('reads and returns to To do with the thread’s selection', () => {
    expect(questionSearch({ administrationId: 'fad_acme', period: '2026-Q1' })).toEqual({
      admin: 'fad_acme',
      needs: '2026-Q1',
    });
    expect(questionSearch({ period: '2026-Q1' })).toEqual({ needs: '2026-Q1' });
    expect(questionSearch(undefined)).toEqual({});
  });
});
