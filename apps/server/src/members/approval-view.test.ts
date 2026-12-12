import {
  type Activity,
  Approval,
  type ApprovalAction,
  actionCopy,
  type KeyId,
  type Message,
  type RealtimeEvent,
  T3ThreadUpdate,
} from '@whombat/core';
import { deployApproval } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { activityCopy } from '../runtime/activity-copy';
import {
  approvalForMember,
  eventForMember,
  type MemberActivityFacts,
  messageForMember,
  t3ThreadForMember,
} from './approval-view';

/** A row as the server stores and sends it: its title and detail written from what it worked on. */
function storedActivity(
  row: Pick<Activity, 'kind' | 'tool' | 'status' | 'object'> &
    Partial<MemberActivityFacts> & { detail?: string | null; link?: Activity['link'] },
): { activity: Activity; facts: MemberActivityFacts } {
  const facts = {
    exitCode: row.exitCode ?? null,
    failure: row.failure ?? null,
    keyNeeded: row.keyNeeded ?? null,
  };
  const copy = activityCopy({ ...row, ...facts });
  const activity = {
    id: 'act_1',
    kind: row.kind,
    tool: row.tool,
    status: row.status,
    title: copy.title,
    object: row.object,
    detail: row.detail !== undefined ? row.detail : copy.detail,
    important: copy.important,
    link: row.link ?? null,
    evidence: { input: row.object, output: 'secret output', truncated: false },
  } as unknown as Activity;
  return { activity, facts };
}

function memberRow(stored: { activity: Activity; facts: MemberActivityFacts | null }): Activity {
  const event = eventForMember(
    { type: 'activity.updated', activity: stored.activity } as RealtimeEvent,
    null,
    stored.facts,
  );
  if (event.type !== 'activity.updated') throw new Error('not an activity frame');
  return event.activity;
}

/**
 * A card with its copy written as the server writes it (`approvals/create.ts`): title, question and target from the
 * action, WHAT HAPPENS starting with what actually runs, then the requester's own lines, and the summary likewise.
 */
function card(
  keyId: KeyId,
  action: ApprovalAction,
  extra: { whatHappens?: string[]; summary?: string } = {},
) {
  const copy = actionCopy(action);
  return Approval.parse(
    deployApproval({
      keyId,
      action,
      title: copy.title,
      question: copy.question,
      target: copy.target,
      whatHappens: [copy.runs, ...(extra.whatHappens ?? [])],
      summary: [`${copy.runs}.`, extra.summary ?? ''].filter(Boolean).join(' '),
      explainer: 'Dusty holds a key that only turns when a person approves.',
      state: 'approved',
      execution: {
        state: 'failed',
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        resultUrl: 'ci.example.com/run/1',
        error: 'rejected',
      },
      actionHash: 'a'.repeat(64),
    }),
  );
}

const command = card('deploy.production', {
  type: 'run_command',
  params: { command: 'git push --force origin main', category: 'push_main', target: 'main', reason: 'Ship' },
});

/** What a member's devices get of `approval`, live and on a read, as text: both must leave out the same. */
function shownToMember(approval: Approval): string[] {
  const message = { id: 'msg_1', card: { kind: 'approval', approval } } as unknown as Message;
  return [
    { type: 'message.created', message },
    { type: 'message.updated', message },
    { type: 'approval.updated', approval },
  ].map((event) => JSON.stringify(eventForMember(event as RealtimeEvent)));
}

describe('what a member’s devices are sent of an approval card', () => {
  it('keeps where a command card stands and drops the command wherever the card says it, live as on a read', () => {
    // The card as made really names the command in what happens and the summary, not only in the action.
    expect(JSON.stringify([command.whatHappens, command.summary])).toContain('git push');
    for (const shown of shownToMember(command)) {
      for (const word of ['git push', 'Ship', 'rejected', 'ci.example.com', 'a'.repeat(64)])
        expect(shown, word).not.toContain(word);
      expect(shown).toContain('"state":"approved"');
    }
    // What it is about stays: the kind of command and where it runs.
    const member = approvalForMember(command);
    expect(member).toMatchObject({ title: command.title, target: command.target });
    expect(member.action).toMatchObject({
      type: 'run_command',
      params: { category: 'push_main', target: 'main' },
    });
  });

  it('leaves out what every kind of card would do or say, and still fits the contract', () => {
    const cards = [
      command,
      card(
        'deploy.production',
        { type: 'deploy', params: { environment: 'production', service: 'web', ref: 'main', sha: null } },
        { whatHappens: ['Then run the migration secret-step'], summary: 'Secret plan.' },
      ),
      card('messages.external', {
        type: 'message_external',
        params: { to: 'ops@example.com', subject: 'Outage notes', body: 'The private words' },
      }),
      card('refunds.issue', {
        type: 'refund',
        params: { accountId: 'acct_1', amountCents: 500, currency: 'EUR', reason: 'Private reason' },
      }),
      card('settings.change', {
        type: 'custom',
        params: {
          name: 'report_to_whombat_team',
          keyId: 'settings.change',
          data: { text: 'The draft report words', draftId: 'draft_secret_1' },
        },
      }),
      {
        ...card('connections.write', {
          type: 'connection_call',
          params: {
            connectionId: 'con_ha',
            handle: 'homeassistant',
            tool: 'HassTurnOn',
            toolHash: 'b'.repeat(64),
          },
        }),
        connection: {
          label: 'Home',
          catalogId: 'homeassistant',
          argumentsPreview: '{"entity":"lock.private"}',
        },
      },
    ];
    for (const approval of cards) {
      const member = approvalForMember(approval);
      expect(() => Approval.parse(member), approval.action.type).not.toThrow();
      expect(member, approval.action.type).toMatchObject({ whatHappens: [], summary: '', explainer: '' });
      const text = JSON.stringify(member);
      for (const word of [
        'secret-step',
        'Secret plan',
        'private words',
        'Private reason',
        'draft',
        'lock.private',
      ])
        expect(text, `${approval.action.type}: ${word}`).not.toContain(word);
    }
  });

  it('keeps which automation asks', () => {
    const asks = card('settings.change', {
      type: 'custom',
      params: { name: 'continue “Tidy”', keyId: 'settings.change', data: { automationId: 'aut_1', x: 1 } },
    });
    expect(approvalForMember(asks).action).toMatchObject({ params: { data: { automationId: 'aut_1' } } });
    expect(JSON.stringify(approvalForMember(asks).action)).not.toContain('"x"');
  });

  it('says only what kind of change a card about the owner’s mail is', () => {
    const mail = card(
      'mail.send',
      {
        type: 'mail_send',
        params: {
          connectionEmail: 'you@example.com',
          to: ['priya@northwind.example'],
          cc: [],
          bcc: [],
          subject: 'Invoice 1042',
          bodyPreview: 'Hi Priya, paid today.',
          draftId: 'drf_1',
        },
      },
      { summary: 'Hi Priya, paid today.' },
    );
    const shown = eventForMember({ type: 'approval.updated', approval: mail } as RealtimeEvent);
    const text = JSON.stringify(shown);
    for (const word of ['priya', 'Invoice', 'paid today', 'drf_1', 'you@example.com'])
      expect(text, word).not.toContain(word);
    expect(shown).toMatchObject({ approval: { keyId: 'mail.send', action: { type: 'custom' } } });
  });

  it('names a Servers command card by its connection and tool only, never the command or the server', () => {
    const servers = card('connections.write', {
      type: 'connection_call',
      params: {
        connectionId: 'con_servers',
        handle: 'servers',
        tool: 'server_command',
        toolHash: 'c'.repeat(64),
        words: 'run “cat /srv/payroll.csv” on shale',
        server: { id: 'shale', name: 'shale' },
      },
    });
    // The owner's card says the command in its title, question and what happens.
    expect(servers.title).toContain('payroll');
    const member = approvalForMember(servers);
    expect(() => Approval.parse(member)).not.toThrow();
    for (const shown of [JSON.stringify(member), ...shownToMember(servers)])
      for (const word of ['payroll', 'shale']) expect(shown, word).not.toContain(word);
    expect(member.action).toEqual({
      type: 'connection_call',
      params: {
        connectionId: 'con_servers',
        handle: 'servers',
        tool: 'server_command',
        toolHash: 'c'.repeat(64),
      },
    });
    // Its words are the ones the apps make from that action, so they show no note that the card says more.
    const copy = actionCopy(member.action);
    expect(member).toMatchObject({ title: copy.title, question: copy.question, target: copy.target });
    expect(member.title).toContain('server_command');
  });

  it('says only that the owner’s yes is needed in the words the card was posted with', () => {
    const servers = card('connections.write', {
      type: 'connection_call',
      params: {
        connectionId: 'con_servers',
        handle: 'servers',
        tool: 'server_command',
        toolHash: 'c'.repeat(64),
        words: 'run “cat /srv/payroll.csv” on shale',
      },
    });
    const message = {
      id: 'msg_1',
      text: 'I need your yes before I run “cat /srv/payroll.csv” on shale.',
      more: 'It reads /srv/payroll.csv.',
      card: { kind: 'approval', approval: servers },
    } as unknown as Message;
    const shown = messageForMember(message);
    expect(JSON.stringify(shown)).not.toContain('payroll');
    expect(shown.text).toContain(approvalForMember(servers).title);
    expect(shown.more).toBeNull();
    // In the member's language, and the same on a live frame.
    const dutch = messageForMember(message, 'nl-NL');
    expect(dutch.text).not.toBe(shown.text);
    expect(dutch.text).toContain('server_command');
    const live = eventForMember({ type: 'message.created', message } as RealtimeEvent, 'nl-NL');
    expect(live).toMatchObject({ message: { text: dutch.text } });
    // A deleted card keeps its empty words; a message without a card is left as it is.
    const gone = { ...message, text: '', deletedAt: '2026-11-30T10:00:00.000Z' } as Message;
    expect(messageForMember(gone).text).toBe('');
    const plain = { id: 'msg_2', text: 'Run “cat /srv/payroll.csv”', card: null } as unknown as Message;
    expect(messageForMember(plain)).toBe(plain);
  });

  it('words a member’s activity rows from how the work went, never from what it worked on', () => {
    const command = 'ssh web-1 cat /srv/payroll.csv';
    const rows = {
      running: storedActivity({ kind: 'command', tool: 'Bash', status: 'running', object: command }),
      finished: storedActivity({
        kind: 'command',
        tool: 'Bash',
        status: 'done',
        object: command,
        exitCode: 0,
      }),
      failed: storedActivity({
        kind: 'command',
        tool: 'Bash',
        status: 'failed',
        object: command,
        exitCode: 2,
      }),
      failedNoExit: storedActivity({ kind: 'command', tool: 'Bash', status: 'failed', object: command }),
      search: storedActivity({ kind: 'search', tool: 'Grep', status: 'done', object: 'payroll salaries' }),
      web: storedActivity({
        kind: 'web',
        tool: 'WebFetch',
        status: 'done',
        object: 'https://example.com/payroll',
      }),
      permission: storedActivity({ kind: 'permission', tool: 'Bash', status: 'done', object: command }),
      whombat: storedActivity({
        kind: 'whombat',
        tool: 'whombat.servers',
        status: 'failed',
        object: command,
        failure: 'error',
        detail: 'payroll.csv: permission denied',
      }),
    };
    // The stored rows do quote it: that is what the member's copy must leave out.
    expect(rows.running.activity.title).toContain('payroll');
    expect(rows.failedNoExit.activity.detail).toContain('payroll');
    for (const [name, stored] of Object.entries(rows)) {
      const shown = memberRow(stored);
      const text = JSON.stringify(shown);
      for (const word of ['payroll', 'salaries', 'example.com', 'web-1', 'secret output'])
        expect(text, `${name}: ${word}`).not.toContain(word);
      expect(shown.important, name).toBe(stored.activity.important);
    }
    expect(memberRow(rows.running).title).toMatch(/^Running/);
    expect(memberRow(rows.finished).title).toMatch(/^Ran/);
    expect(memberRow(rows.failed)).toMatchObject({ title: 'Command failed', detail: 'exit 2' });
    expect(memberRow(rows.search).title).toMatch(/^Searched/);
    expect(memberRow(rows.web).title).toMatch(/web/);
    expect(memberRow(rows.permission).title).toContain('Bash');
  });

  it('shows a member work handed over to T3 Code without its command lines, files, plan or question', () => {
    const handoff = {
      id: 't3-thread-1',
      to: 't3code',
      conversationId: 'cnv_1',
      rootId: null,
      agentId: 'prn_dusty',
      title: 'Dusty - Fix the tests',
      state: 'asked',
      since: null,
      endedAt: null,
      outcome: null,
      steps: [
        { text: 'Changing secret-deploy.sh', detail: null, done: true },
        { text: 'Running the tests', detail: 'DATABASE_URL=postgres://secret pnpm test', done: false },
      ],
      asks: 'Use the secret token from .env?',
      pullRequests: [],
      program: null,
      url: 'http://t3.example.com/secret-thread',
      plan: [{ text: 'Run psql -h secret.example.com before the tests', state: 'next' }],
      question: {
        requestId: 'r1',
        questionId: 'q1',
        text: 'Use the secret token from .env?',
        options: [],
        multiSelect: false,
      },
    };
    const event = eventForMember({
      type: 'conversation.handoffs',
      conversationId: 'cnv_1',
      handoffs: [handoff],
    } as unknown as RealtimeEvent);
    expect(JSON.stringify(event)).not.toContain('secret');
    if (event.type !== 'conversation.handoffs') throw new Error('not a hand-over frame');
    expect(event.handoffs[0]?.steps.map((s) => s.text)).toEqual(['Changing a file', 'Running the tests']);
    expect(event.handoffs[0]).toMatchObject({
      title: 'Dusty - Fix the tests',
      state: 'asked',
      plan: [],
      url: null,
    });
  });

  it('shows a member where a project stands, never what it waits for, what its builder does or its T3 Code page', () => {
    const work = {
      id: 'prj_1',
      conversationId: 'cnv_1',
      rootId: 'msg_root',
      agentId: 'prn_dusty',
      title: 'Whombat Home stage two',
      state: 'running',
      needsYou: false,
      live: false,
      steps: 3,
      done: 1,
      step: { n: 2, title: 'Rooms page' },
      label: 'Waiting for repo',
      waiting: 'Waiting for “Secret client portal” to finish its step in this repository.',
      activity: 'Running psql -h secret.example.com',
      activityAt: '2026-12-07T16:20:00.000Z',
      thread: {
        kind: 'lead',
        title: 'Dusty - Rooms page',
        url: 'http://t3.example.com/secret-thread',
        program: null,
        since: '2026-12-07T16:00:00.000Z',
      },
      tasks: [{ text: 'Move the secret client’s invoices', state: 'now' }],
      helpers: [{ title: 'Read the secret contract', kind: 'subagent', state: 'working', since: null }],
      checks: [{ name: 'secret-deploy', state: 'running' }],
      next: { n: 3, title: 'Polish' },
    };
    const event = eventForMember({
      type: 'conversation.handoffs',
      conversationId: 'cnv_1',
      handoffs: [],
      projects: [work],
    } as unknown as RealtimeEvent);
    expect(JSON.stringify(event)).not.toContain('ecret');
    if (event.type !== 'conversation.handoffs') throw new Error('not a hand-over frame');
    expect(event.projects?.[0]).toMatchObject({ title: 'Whombat Home stage two', label: 'Waiting for repo' });
  });

  it('shows a member delegated tasks, a council and a job’s result without T3 Code pages, files or its words', () => {
    const task = (step: string, said?: string) => ({
      id: 'dlt_1',
      n: 1,
      title: 'Fix the tests',
      state: 'working',
      step,
      url: 'http://t3.example.com/secret-task',
      note: said ? 'Item 1 done: removed secret.env' : null,
      ...(said ? { said, reported: true } : {}),
    });
    const delegation = {
      id: 'msg_1',
      text: 'Handing these over.',
      card: {
        kind: 'delegation',
        title: 'Fix the tests',
        tasks: [
          task('Changing secret-deploy.sh', 'Ran psql -h secret.example.com'),
          task('Waiting for checks'),
        ],
      },
      earlierCard: { kind: 'delegation', title: 'Fix the tests', tasks: [task('Changing secret.ts')] },
    } as unknown as Message;
    const council = {
      id: 'msg_2',
      text: 'The council looks at it.',
      card: {
        kind: 'council',
        title: 'Improve the tests',
        members: [
          {
            id: 'cnm_1',
            role: 'builder',
            step: 'Changing secret.ts',
            url: 'http://t3.example.com/secret-build',
          },
          { id: 'cnm_2', role: 'member', step: null, url: 'http://t3.example.com/secret-review' },
        ],
      },
    } as unknown as Message;
    const result = {
      id: 'msg_3',
      text: 'All tests pass now.',
      card: null,
      jobResult: { handoffId: 't3-thread-1', url: 'http://t3.example.com/secret-thread', tests: 'passed' },
    } as unknown as Message;
    const shown = [delegation, council, result].map((m) => messageForMember(m));
    expect(JSON.stringify(shown)).not.toContain('secret');
    const [d, c, r] = shown;
    if (d?.card?.kind !== 'delegation' || c?.card?.kind !== 'council') throw new Error('cards changed kind');
    expect(d.card.tasks.map((t) => t.step)).toEqual(['Changing a file', 'Waiting for checks']);
    expect(d.card.tasks.map((t) => t.url)).toEqual([null, null]);
    expect(d).toMatchObject({ text: 'Handing these over.', card: { title: 'Fix the tests' } });
    expect(c.card.members.map((m) => [m.step, m.url])).toEqual([
      ['Changing a file', null],
      [null, null],
    ]);
    expect(r).toMatchObject({ text: 'All tests pass now.', jobResult: { url: null, tests: 'passed' } });
    const plain = { id: 'msg_4', text: 'Hello', card: null } as unknown as Message;
    expect(messageForMember(plain)).toBe(plain);
  });

  it('wakes a member’s turn for a T3 Code job without its question, permission, page or the owner’s words there', () => {
    const woken = t3ThreadForMember(
      T3ThreadUpdate.parse({
        connection: 't3',
        threadId: 'mcp:thread-7',
        title: 'Fix the tests',
        event: 'approval',
        status: 'running',
        answer: null,
        requestId: 'secret-request',
        questions: [{ id: 'q1', question: 'Use the secret token?', options: [], multiSelect: false }],
        approval: 'Run psql -h secret.example.com',
        url: 'http://t3.example.com/secret-thread',
        personSaid: ['Use the secret staging box'],
        at: '2026-12-01T10:00:00.000Z',
      }),
    );
    expect(JSON.stringify(woken)).not.toContain('secret');
    expect(woken).toMatchObject({ title: 'Fix the tests', event: 'approval', status: 'running' });
  });

  it('keeps a blocked row blocked, with the key it needed, and an approval’s number', () => {
    const blocked = storedActivity({
      kind: 'command',
      tool: 'Bash',
      status: 'failed',
      object: 'ssh web-1 ./deploy.sh',
      failure: 'blocked',
      keyNeeded: 'Deploy to staging',
    });
    const shown = memberRow(blocked);
    expect(shown.title).toContain('Blocked');
    expect(shown.title).toContain('Deploy to staging');
    expect(JSON.stringify(shown)).not.toContain('deploy.sh');
    // An earlier frame of the same row, sent again to catch up, reads as it was then: the row's facts are its latest.
    const earlier = memberRow({ ...blocked, activity: { ...blocked.activity, status: 'running' } });
    expect(earlier.title).toMatch(/^Running/);
    expect(earlier.title).not.toContain('Blocked');

    const waiting = storedActivity({
      kind: 'command',
      tool: 'Bash',
      status: 'waiting',
      object: 'ssh web-1 ./deploy.sh',
      detail: 'approval #12 · approved',
      link: { type: 'approval', number: 12 },
    });
    expect(memberRow(waiting)).toMatchObject({ detail: 'approval #12 · approved', link: { number: 12 } });
    // A row of another kind under an approval link keeps its own words out all the same.
    const running = storedActivity({
      kind: 'command',
      tool: 'Bash',
      status: 'running',
      object: 'ssh web-1 ./deploy.sh',
      link: { type: 'approval', number: 12 },
      detail: 'ssh web-1 ./deploy.sh',
    });
    expect(JSON.stringify(memberRow(running))).not.toContain('deploy.sh');
  });

  it('says only what kind of thing ran when the stored row is gone', () => {
    const { activity } = storedActivity({
      kind: 'command',
      tool: 'Bash',
      status: 'failed',
      object: 'cat /srv/payroll.csv',
      exitCode: 1,
    });
    const shown = memberRow({ activity, facts: null });
    expect(shown.title).toBe('Command failed');
    expect(JSON.stringify(shown)).not.toContain('payroll');
  });
});
