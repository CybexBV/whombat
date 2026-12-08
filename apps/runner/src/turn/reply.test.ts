import type { TurnEvent, WhombatMcp } from '@whombat/agent-runtime';
import { describe, expect, it } from 'vitest';
import { commandsTurnContext, testContext } from '../test-context';
import { TurnReply } from './reply';

const root = 'msg_disk';
const progress: Extract<TurnEvent, { type: 'tool_call' }> = {
  type: 'tool_call',
  name: 'reply_in_thread',
  id: 'post',
  input: { messageId: root, text: 'On it. I’m checking the disk.' },
};
const worked: Extract<TurnEvent, { type: 'tool_call' }> = {
  type: 'tool_call',
  name: 'terminal',
  id: 'scan',
  input: { command: 'df -h' },
};
/** What Whombat's posting tools answer: the message (an earlier one when the post joined it) and its `asks`. */
type Answered = (args: Record<string, unknown>) => Record<string, unknown>;

function setup(
  workspace: ReturnType<typeof testContext>['workspace'] = null,
  answered: Answered = () => ({ status: 'ok' }),
) {
  const logs: { msg: string; extra: Record<string, unknown> | undefined }[] = [];
  const ctx = testContext();
  const reply = new TurnReply({
    ...ctx,
    conversation: { ...ctx.conversation, kind: 'dm' },
    dispatch: { ...ctx.dispatch, trigger: 'dm', threadRootId: root },
    workspace,
  });
  const calls: unknown[] = [];
  const mcp: WhombatMcp = {
    async call(name, args) {
      calls.push({ name, args });
      return { ok: true, isError: false, body: answered(args as Record<string, unknown>) };
    },
    async close() {},
  };
  const deps = {
    serverUrl: 'http://whombat.test',
    connectMcp: async () => mcp,
    log: (_: string, msg: string, extra?: Record<string, unknown>) => logs.push({ msg, extra }),
  };
  return { reply, calls, deps, logs };
}
function posted(
  reply: TurnReply,
  text?: string,
  extra: Record<string, unknown> = {},
  structured?: Record<string, unknown>,
) {
  reply.toolCall(text ? { ...progress, input: { messageId: root, text, ...extra } } : progress);
  reply.toolResult({
    type: 'tool_result',
    name: progress.name,
    id: progress.id,
    ok: true,
    ...(structured ? { outcome: { structured } } : {}),
  });
}

describe('delivering the answer after a progress message', () => {
  it('posts the final result and its detail hint, exactly once including post-answer upkeep', async () => {
    const { reply, calls, deps } = setup();
    posted(reply);
    reply.toolCall(worked);
    reply.final({ type: 'final', text: 'Old build files are filling the disk.\nMORE: what can be removed' });
    await reply.answered(deps);
    await reply.postFinal(deps);
    expect(calls).toEqual([
      {
        name: 'reply_in_thread',
        args: {
          messageId: root,
          text: 'Old build files are filling the disk.',
          more: 'what can be removed',
        },
      },
    ]);
  });

  it('does not repeat an answer already delivered through a tool', async () => {
    const { reply, calls, deps } = setup();
    posted(reply, 'Old builds are using 78 GB.');
    reply.final({ type: 'final', text: 'Old builds are using 78 GB.' });
    await reply.postFinal(deps);
    expect(calls).toEqual([]);
    expect(reply.needsCompletion).toBe(false);
  });

  it('still answers where it was asked when the same words went somewhere else', async () => {
    const { reply, calls, deps } = setup();
    // Into another thread, and at the top of the room instead of the turn's thread.
    posted(reply, 'Old builds are using 78 GB.', { messageId: 'msg_other' });
    reply.toolCall({
      type: 'tool_call',
      name: 'post_message',
      id: 'top',
      input: { conversationId: testContext().conversation.id, text: 'Old builds are using 78 GB.' },
    });
    reply.toolResult({ type: 'tool_result', name: 'post_message', id: 'top', ok: true });
    reply.final({ type: 'final', text: 'Old builds are using 78 GB.' });
    await reply.postFinal(deps);
    expect(calls).toEqual([
      { name: 'reply_in_thread', args: { messageId: root, text: 'Old builds are using 78 GB.' } },
    ]);
  });

  it('puts the quick replies a final adds on the answer already posted, rather than losing them', async () => {
    const { reply, calls, deps } = setup();
    posted(reply, 'Shall I add it like this?');
    reply.final({ type: 'final', text: 'Shall I add it like this?\nREPLIES: Yes, add it | Another day' });
    await reply.postFinal(deps);
    expect(calls).toEqual([
      {
        name: 'reply_in_thread',
        args: {
          messageId: root,
          text: 'Shall I add it like this?',
          suggestions: ['Yes, add it', 'Another day'],
        },
      },
    ]);
  });

  it('drops a final whose words and buttons were all posted already', async () => {
    const { reply, calls, deps } = setup();
    posted(reply, 'Shall I add it like this?', {
      suggestions: ['Yes, add it', 'Another day'],
      more: 'the note',
    });
    reply.final({
      type: 'final',
      text: 'Shall I add it like this?\n**REPLIES:** Yes, add it\nMORE: the note',
    });
    await reply.postFinal(deps);
    expect(calls).toEqual([]);
  });

  it('reads NO_REPLY under its end lines as no answer', async () => {
    const { reply, calls, deps } = setup();
    posted(reply);
    reply.toolCall(worked);
    reply.final({ type: 'final', text: 'NO_REPLY\nREPLIES: Yes | No' });
    expect(reply.needsCompletion).toBe(true);
    await reply.postFinal(deps);
    expect(calls).toEqual([]);
  });

  it('logs the shape of the answer it posted, without its words', async () => {
    const { reply, deps, logs } = setup(null, () => ({ status: 'ok', messageId: 'msg_answer', asks: true }));
    posted(reply, undefined, {}, { status: 'ok', messageId: 'msg_progress' });
    reply.final({
      type: 'final',
      text: 'Old build files fill the disk. Shall I remove them?\nREPLIES: Yes | No',
    });
    await reply.postFinal(deps);
    const shapes = logs.filter((l) => l.msg === 'reply.shape');
    expect(shapes).toHaveLength(1);
    expect(shapes[0]?.extra).toMatchObject({
      via: 'final',
      question: true,
      replies: 2,
      asks: true,
      messages: 2,
    });
    expect(JSON.stringify(shapes[0]?.extra)).not.toContain('disk');
  });

  it('logs the buttons and More detail the joined message holds, not only the final’s', async () => {
    const stored = { status: 'ok', messageId: 'msg_q', asks: true };
    const { reply, deps, logs } = setup(null, () => ({
      ...stored,
      suggestions: ['Another day', 'Yes'],
      more: 'the note',
    }));
    posted(
      reply,
      'Shall I add it like this?',
      { suggestions: ['Yes'], more: 'the note' },
      { ...stored, suggestions: ['Yes'], more: 'the note' },
    );
    reply.final({ type: 'final', text: 'Shall I add it like this?\nREPLIES: Another day' });
    await reply.postFinal(deps);
    // The joined message counts once, with what Whombat stored for it.
    expect(logs.find((l) => l.msg === 'reply.shape')?.extra).toMatchObject({
      messages: 1,
      asks: true,
      replies: 2,
      more: true,
    });
  });

  it('logs an answer given only through a tool before it takes a follow-up', async () => {
    const { reply, deps, logs } = setup(null, () => ({ status: 'ok', messageId: 'msg_second' }));
    posted(reply, 'The disk is 91% full.', {}, { status: 'ok', messageId: 'msg_first' });
    await reply.steered(deps);
    reply.final({ type: 'final', text: 'Old builds use 78 GB of it.' });
    await reply.postFinal(deps);
    const shapes = logs.filter((l) => l.msg === 'reply.shape');
    expect(shapes.map((l) => [l.extra?.via, l.extra?.messages])).toEqual([
      ['tool', 1],
      ['final', 2],
    ]);
  });

  it('logs the answer to a follow-up it took, even after its first answer went out as a final', async () => {
    const { reply, deps, logs } = setup(null, () => ({ status: 'ok', messageId: 'msg_first' }));
    reply.final({ type: 'final', text: 'The disk is 91% full.' });
    await reply.steered(deps);
    posted(reply, 'Old builds use 78 GB of it.', {}, { status: 'ok', messageId: 'msg_second' });
    reply.final({ type: 'final', text: 'NO_REPLY' });
    await reply.postFinal(deps);
    const shapes = logs.filter((l) => l.msg === 'reply.shape');
    expect(shapes.map((l) => [l.extra?.via, l.extra?.messages])).toEqual([
      ['final', 1],
      ['tool', 2],
    ]);
  });

  // What each card tool answers when it went through, as Whombat's MCP server returns it (its contract).
  const cards: [string, Record<string, unknown>][] = [
    ['council_start', { status: 'started', councilId: 'cnl_1', members: [], message: 'Started.' }],
    ['council_note', { status: 'ok', message: 'Noted.' }],
    ['council_tell', { status: 'told', message: 'The lead has it.' }],
    ['council_finish', { status: 'finished', messageId: 'msg_end', message: 'Finished.' }],
    ['delegate_offer', { status: 'offered', delegationId: 'dlg_1', message: 'Offered.' }],
    ['delegate_offer', { status: 'started', delegationId: 'dlg_1', message: 'Started.' }],
    ['delegate_finish', { status: 'finished', messageId: 'msg_end', message: 'Finished.' }],
  ];

  it.each(cards)(
    'a %s card (%o) is the answer: the turn may end with NO_REPLY, and nothing goes under it',
    async (name, structured) => {
      const { reply, calls, deps } = setup();
      reply.toolCall({ type: 'tool_call', name, id: 'card', input: { intro: 'I asked the council.' } });
      reply.toolResult({ type: 'tool_result', name, id: 'card', ok: true, outcome: { structured } });
      reply.final({ type: 'final', text: 'NO_REPLY' });
      expect(reply.needsCompletion).toBe(false);
      reply.final({ type: 'final', text: 'The council is now reviewing it. None of them has answered yet.' });
      await reply.postFinal(deps);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    [
      'refused',
      { ok: true, outcome: { structured: { status: 'refused', reason: 'no_t3', message: 'No.' } } },
    ],
    ['failed', { ok: false }],
    ['without its outcome', { ok: true }],
    ['with another tool’s outcome', { ok: true, outcome: { structured: { status: 'ok' } } }],
  ])('a council card %s is no answer', async (_, result) => {
    const { reply, calls, deps } = setup();
    reply.toolCall({ type: 'tool_call', name: 'council_start', id: 'card', input: {} });
    reply.toolResult({ type: 'tool_result', name: 'council_start', id: 'card', ...result });
    reply.final({ type: 'final', text: 'T3 Code isn’t connected, so I can’t start the council.' });
    await reply.postFinal(deps);
    expect(calls).toHaveLength(1);
  });

  it.each([false, true])(
    'does not count a failed or refused post as delivery (transport ok: %s)',
    async (ok) => {
      const { reply, calls, deps } = setup();
      reply.toolCall(progress);
      reply.toolResult({
        type: 'tool_result',
        name: progress.name,
        id: progress.id,
        ok,
        outcome: { structured: { status: 'blocked' } },
      });
      expect(reply.posted).toBe(false);
      reply.final({ type: 'final', text: 'The disk check is complete.' });
      await reply.postFinal(deps);
      expect(calls).toHaveLength(1);
    },
  );

  it('counts a final that couldn’t be posted as not delivered', async () => {
    const ctx = testContext();
    const tries: unknown[] = [];
    const mcp: WhombatMcp = {
      async call(name, args) {
        tries.push({ name, args });
        return { ok: false, isError: true, body: {} };
      },
      async close() {},
    };
    const deps = { serverUrl: 'http://whombat.test', connectMcp: async () => mcp, log: () => {} };
    // A run's turn: a failed post is logged, not thrown.
    const run = new TurnReply({ ...ctx, dispatch: { ...ctx.dispatch, mode: 'run', threadRootId: root } });
    run.final({ type: 'final', text: 'The build passed.' });
    await run.answered(deps);
    expect(run.posted).toBe(false);
    // Not taken as delivered: the end of the turn tries again.
    await run.postFinal(deps);
    expect(tries).toHaveLength(2);
  });

  it.each(['', 'MORE: what can be removed', 'NO_REPLY'])('requires an answer after work, not %j', (text) => {
    const { reply } = setup();
    posted(reply);
    reply.toolCall(worked);
    reply.toolCall({ type: 'tool_call', name: 'report_done', input: { summary: 'Checked the disk' } });
    reply.final({ type: 'final', text });
    expect(reply.needsCompletion).toBe(true);
  });

  it('allows silence after a delivered answer and its bookkeeping', () => {
    const { reply } = setup();
    posted(reply, 'Old builds are using 78 GB.');
    reply.toolCall({ type: 'tool_call', name: 'report_done', input: { summary: 'Checked the disk' } });
    reply.final({ type: 'final', text: 'NO_REPLY' });
    expect(reply.needsCompletion).toBe(false);
  });

  it('lets a turn without a checkout end with NO_REPLY after it started a run', async () => {
    const { reply, calls, deps } = setup();
    reply.toolCall({ type: 'tool_call', name: 'start_run', id: 'run', input: { title: 'Prune old copies' } });
    reply.toolResult({ type: 'tool_result', name: 'start_run', id: 'run', ok: true });
    reply.final({ type: 'final', text: 'NO_REPLY' });
    expect(reply.needsCompletion).toBe(false);
    await reply.postFinal(deps);
    expect(calls).toEqual([]);
  });

  it('takes a schedule it made as the answer, and still posts a final reply when there is one', async () => {
    const made = (reply: TurnReply, status = 'active') => {
      reply.toolCall({ type: 'tool_call', name: 'schedule', id: 'sch', input: { action: 'create' } });
      reply.toolResult({
        type: 'tool_result',
        name: 'schedule',
        id: 'sch',
        ok: true,
        outcome: {
          structured: { status: 'ok', schedule: { id: 'sch_1', status }, schedules: [], others: 0 },
        },
      });
    };
    const quiet = setup();
    made(quiet.reply);
    quiet.reply.final({ type: 'final', text: 'NO_REPLY' });
    expect(quiet.reply.needsCompletion).toBe(false);
    await quiet.reply.postFinal(quiet.deps);
    expect(quiet.calls).toEqual([]);

    const said = setup();
    made(said.reply);
    said.reply.final({ type: 'final', text: 'I’ll check the deploy every hour.' });
    expect(said.reply.needsCompletion).toBe(false);
    await said.reply.postFinal(said.deps);
    expect(said.calls).toHaveLength(1);

    // Work after it, a refusal or a cancel answers nothing.
    const after = setup();
    made(after.reply);
    after.reply.toolCall(worked);
    after.reply.final({ type: 'final', text: 'NO_REPLY' });
    expect(after.reply.needsCompletion).toBe(true);
    const refused = setup();
    refused.reply.toolCall({ type: 'tool_call', name: 'schedule', id: 'sch', input: {} });
    refused.reply.toolResult({
      type: 'tool_result',
      name: 'schedule',
      id: 'sch',
      ok: true,
      outcome: { structured: { status: 'invalid', problems: ['Say when.'] } },
    });
    refused.reply.final({ type: 'final', text: 'NO_REPLY' });
    expect(refused.reply.needsCompletion).toBe(true);
    const cancelled = setup();
    made(cancelled.reply, 'ended');
    cancelled.reply.final({ type: 'final', text: 'NO_REPLY' });
    expect(cancelled.reply.needsCompletion).toBe(true);
  });

  it('still wants an answer when the run did not start, or the turn reports on it itself', () => {
    const refused = setup().reply;
    refused.toolCall({ type: 'tool_call', name: 'start_run', id: 'run', input: {} });
    refused.toolResult({
      type: 'tool_result',
      name: 'start_run',
      id: 'run',
      ok: true,
      outcome: { structured: { status: 'blocked' } },
    });
    refused.final({ type: 'final', text: 'NO_REPLY' });
    expect(refused.needsCompletion).toBe(true);

    const own = setup(commandsTurnContext().workspace).reply;
    own.toolCall({ type: 'tool_call', name: 'start_run', id: 'run', input: {} });
    own.toolResult({ type: 'tool_result', name: 'start_run', id: 'run', ok: true });
    own.final({ type: 'final', text: 'NO_REPLY' });
    expect(own.needsCompletion).toBe(true);
  });
});

describe('a Looks ahead check (Whombat looks-ahead.md)', () => {
  it('shows no thinking and never posts its final text: only ahead_report tells the person', async () => {
    const ctx = testContext();
    const reply = new TurnReply({
      ...ctx,
      conversation: { ...ctx.conversation, kind: 'dm' },
      dispatch: { ...ctx.dispatch, trigger: 'ahead', threadRootId: root },
    });
    expect(reply.thinking).toBe(false);
    expect(reply.toolCall(worked)).toBe(false);
    expect(reply.thinking).toBe(false);
    const calls: unknown[] = [];
    const mcp: WhombatMcp = {
      async call(name, args) {
        calls.push({ name, args });
        return { ok: true, isError: false, body: { status: 'ok' } };
      },
      async close() {},
    };
    const deps = { serverUrl: 'http://whombat.test', connectMcp: async () => mcp, log: () => {} };
    reply.final({ type: 'final', text: 'Nothing to tell: the times match.' });
    await reply.answered(deps);
    await reply.postFinal(deps);
    expect(calls).toEqual([]);
    expect(reply.needsCompletion).toBe(false);
  });
});

describe('a T3 Code plan waiting for go-ahead', () => {
  it('marks the final reply as asking even when the text has no trailing question mark', async () => {
    const ctx = testContext();
    const calls: unknown[] = [];
    const mcp: WhombatMcp = {
      async call(name, args) {
        calls.push({ name, args });
        return { ok: true, isError: false, body: { status: 'ok', asks: true } };
      },
      async close() {},
    };
    const deps = { serverUrl: 'http://whombat.test', connectMcp: async () => mcp, log: () => {} };
    const reply = new TurnReply({
      ...ctx,
      conversation: { ...ctx.conversation, kind: 'dm' },
      dispatch: { ...ctx.dispatch, trigger: 't3_thread', threadRootId: root },
      t3Threads: [
        {
          connection: 't3',
          threadId: 'mcp:plan-1',
          title: 'Find what’s broken',
          event: 'finished',
          status: 'completed',
          answer: 'The plan.',
          requestId: null,
          questions: [],
          approval: null,
          url: null,
          watching: [],
          reported: true,
          personSaid: [],
          card: false,
          plan: true,
          finish: null,
          at: '2026-12-08T17:21:28.000Z',
        },
      ],
    });
    reply.final({
      type: 'final',
      text: 'It recommends fixing the bugs and skipping the cleanups.\nREPLIES: Implement everything, use your suggestions | Confirmed bugs only',
    });
    await reply.postFinal(deps);
    expect(calls).toEqual([
      {
        name: 'reply_in_thread',
        args: {
          messageId: root,
          text: 'It recommends fixing the bugs and skipping the cleanups.',
          suggestions: ['Implement everything, use your suggestions', 'Confirmed bugs only'],
          asks: true,
        },
      },
    ]);
  });
});
