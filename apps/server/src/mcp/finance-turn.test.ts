import { FINANCE_TOOL_NAMES, FINANCE_TURN_REFUSED, MCP_TOOL_NAMES } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { failureCodeOf } from '../runtime/activity-mcp';
import { keptError, logFailedTurn } from '../runtime/kept-failure';
import { toolFailureLog } from './failure-log';
import { financeTurnToolRefusal } from './finance-turn';

describe('a Finance turn’s short list', () => {
  it('holds Finance’s tools, posting and reading its conversation, search, and the three that record nothing', () => {
    const allowed = MCP_TOOL_NAMES.filter((name) => financeTurnToolRefusal(name) === null);
    expect(allowed).toEqual(
      expect.arrayContaining([
        ...FINANCE_TOOL_NAMES,
        'post_message',
        'reply_in_thread',
        'post_card',
        'read_conversation',
        'search',
        'report_done',
        'report_change',
        'set_chat_title',
      ]),
    );
    expect(allowed).toHaveLength(FINANCE_TOOL_NAMES.length + 8);
    for (const name of [
      'set_status',
      'pin_widget',
      'plan_create',
      'mail_send',
      'connection_call',
      'share_link',
    ] as const)
      expect(financeTurnToolRefusal(name)).toBe(FINANCE_TURN_REFUSED);
  });

  it('keeps a call’s error code, never its words', () => {
    expect(failureCodeOf({ structuredContent: { error: { code: 'forbidden', message: 'Acme €12' } } })).toBe(
      'forbidden',
    );
    expect(failureCodeOf({ structuredContent: { status: 'refused', reason: 'Acme €12' } })).toBe('refused');
    expect(failureCodeOf({ structuredContent: { error: { code: 'Acme €12' } } })).toBeNull();
  });

  it('logs and keeps only the kind of a Finance turn’s failure', () => {
    const err = new TypeError('Acme Supplies B.V. owes €121,00');
    expect(toolFailureLog('post_message', err, true)).toEqual({ err: 'TypeError', tool: 'post_message' });
    expect(toolFailureLog('post_message', err, false)).toEqual({ err, tool: 'post_message' });
    const said = { error: 'tool output: Acme Supplies B.V. owes €121,00' };
    expect(keptError({ finance: true }, said)).toBe('internal');
    expect(keptError({ finance: false }, said)).toBe(said.error);
    expect(keptError({ finance: true }, {})).toBeUndefined();
  });

  it('logs a failed Finance turn’s end without the runner’s words', () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const said = { error: 'Acme Supplies B.V. owes €121,00', refusal: 'cannot read /books/acme.pdf' };
    logFailedTurn(log, { id: 'd1', finance: true, waitsOn: null }, said);
    logFailedTurn(log, { id: 'd2', finance: true, waitsOn: null }, { error: said.error });
    logFailedTurn(log, { id: 'd3', finance: true, waitsOn: { threadId: 't' } }, said);
    const logged = JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls]);
    expect(logged).not.toContain('Acme');
    expect(logged).not.toContain('/books');
    expect(log.warn).toHaveBeenCalledWith(
      { dispatchId: 'd1', error: keptError({ finance: true }, said), refusal: 'refusal' },
      expect.any(String),
    );
    expect(log.error).toHaveBeenCalledWith({ dispatchId: 'd2', error: 'internal' }, expect.any(String));
    expect(log.info).toHaveBeenCalledTimes(1);
    logFailedTurn(log, { id: 'd4', finance: false, waitsOn: null }, said);
    expect(log.warn).toHaveBeenLastCalledWith({ dispatchId: 'd4', ...said }, expect.any(String));
  });
});
