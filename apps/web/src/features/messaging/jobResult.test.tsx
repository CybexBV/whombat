/**
 * A job's result as a message (job-result mockup): folded to its facts and “Show report” until opened, then T3 Code's
 * report laid out from its parts, the points left for the person answered together, the state while T3 Code works on
 * them, the folded technical detail; and in the fixture world's Chat thread, under T3 Code's name, beside ordinary
 * messages.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { isReplyOpen, JOB_RESULT_WORDS, setReplyOpen } from '@whombat/client';
import type { JobResult, Message } from '@whombat/core';
import { JOB_RESULT_REPORT, jobResultFixture } from '@whombat/fixtures';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CODE_FIXTURE_KEY, CODE_RESULT_THREADS } from '../../app/codeFixtures';
import { ToastProvider } from '../../components/Toast';
import { fixtureServices, renderApp, testQueryClient } from '../../test/renderApp';
import { JobResultBody } from './JobResult';

const send = vi.hoisted(() => vi.fn());
vi.mock('@whombat/client/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@whombat/client/react')>()),
  useJobAnswers: () => ({ mutateAsync: send, isPending: false }),
}));

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
beforeEach(() => send.mockReset());

type ResultMessage = Pick<Message, 'id' | 'text' | 'jobResult' | 'deletedAt'> &
  Partial<Pick<Message, 'attachments' | 'conversationId'>>;

const ENDED = '2026-11-16T22:31:32.000Z';
const resultMessage = (over: Partial<JobResult> = {}, id = `msg_result-${Math.random()}`) => ({
  id,
  text: JOB_RESULT_REPORT,
  jobResult: jobResultFixture(ENDED, over),
  deletedAt: null,
});

function show(message: ResultMessage) {
  return render(
    <QueryClientProvider client={testQueryClient()}>
      <ToastProvider>
        <JobResultBody
          burrow="b"
          message={{ attachments: [], conversationId: 'cnv_1' as Message['conversationId'], ...message }}
          timeZone="Europe/Amsterdam"
        />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** With “More detail” opened. */
function showOpen(message: ResultMessage) {
  setReplyOpen(message.id, true);
  return show(message);
}

const L = JOB_RESULT_WORDS.left;
const F = JOB_RESULT_WORDS.facts;

describe('what shows without opening anything', () => {
  it('shows the outcome, the chart, the changes and the choices, and unfolds the rest', async () => {
    const user = userEvent.setup();
    const m = resultMessage();
    show(m);
    expect(screen.getByText(/The cleanup is done/)).toBeTruthy();
    const chart = document.querySelector('[data-job-chart="measured"]') as HTMLElement;
    expect(within(chart).getAllByRole('listitem')).toHaveLength(4);
    expect(within(chart).getByText(/Memory when idle: 410 MB before, 236 MB now/)).toBeTruthy();
    expect(within(chart).getByText(JOB_RESULT_WORDS.chart.worse)).toBeTruthy();
    expect(screen.getByRole('heading', { name: JOB_RESULT_WORDS.changed })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Left for you/ })).toBeTruthy();
    expect(screen.getByText(F.testsPassed)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /council/ })).toBeNull();

    const toggle = screen.getByRole('button', { name: F.detail });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toContain(F.hideDetail);
    const more = document.getElementById(toggle.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(within(more).getByRole('heading', { name: /council/ })).toBeTruthy();
    expect(within(more).getByText(/database regressions/)).toBeTruthy();
    // Opened stays opened for the session, wherever the message shows.
    expect(isReplyOpen(m.id)).toBe(true);
    await user.click(toggle);
    expect(isReplyOpen(m.id)).toBe(false);
    expect(document.querySelector('[data-job-more-detail]')).toBeNull();
  });

  it('shows a report that is only a short outcome as it is', () => {
    show({
      id: `msg_short-${Math.random()}`,
      text: 'T3 Code ran into a problem before it wrote a report.',
      jobResult: jobResultFixture(ENDED, { outcome: 'failed' }),
      deletedAt: null,
    });
    expect(screen.getByText(/before it wrote a report/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: F.detail })).toBeNull();
  });
});

describe('a job’s result', () => {
  it('lays out the report’s parts', () => {
    showOpen(resultMessage());
    expect(screen.getByText(/The cleanup is done/)).toBeTruthy();
    // Each part is a heading.
    for (const title of ['What changed', 'What I decided', 'What the council decided', 'Left for you'])
      expect(screen.getAllByRole('heading', { name: new RegExp(title) })[0]).toBeTruthy();
    expect(screen.getAllByText('Backend')[0]).toBeTruthy();
    expect(screen.getAllByText('Removed').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Kept').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: /Is retiring the old desktops finished/ })).toBeTruthy();
    // Three points, each with its choices and words.
    expect(screen.getAllByRole('button', { name: L.reply })).toHaveLength(3);
    expect(screen.getByText(JOB_RESULT_WORDS.facts.testsPassed)).toBeTruthy();
    expect(screen.getByRole('link', { name: JOB_RESULT_WORDS.facts.open })).toBeTruthy();
  });

  it('sends the marked choices together', async () => {
    const user = userEvent.setup();
    const m = resultMessage();
    send.mockResolvedValue({ status: 'ok', data: { message: m }, httpStatus: 200 });
    showOpen(m);
    const bar = screen.getByRole('button', { name: L.send(0) });
    expect((bar as HTMLButtonElement).disabled).toBe(true);
    const first = screen.getByRole('group', { name: /moving boxes/ });
    const remove = within(first).getByRole('button', { name: 'Remove' });
    await user.click(remove);
    expect(remove.getAttribute('aria-pressed')).toBe('true');
    // Pressed again, it is taken back; then marked once more.
    await user.click(remove);
    expect(remove.getAttribute('aria-pressed')).toBe('false');
    await user.click(remove);
    const second = screen.getByRole('group', { name: /release details/ });
    await user.click(within(second).getByRole('button', { name: 'Keep it for later' }));
    const sendTwo = screen.getByRole('button', { name: 'Send 2 answers' });
    expect(screen.getByText(/1 still open/)).toBeTruthy();
    await user.click(sendTwo);
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0]?.[0] as {
      messageId: string;
      answers: { point: number; choice: string }[];
    };
    expect(sent.messageId).toBe(m.id);
    expect(sent.answers.map((a) => [a.point, a.choice])).toEqual([
      [1, 'Remove'],
      [2, 'Keep it for later'],
    ]);
    // Sent: the marks are cleared.
    await waitFor(() => expect(screen.getByRole('button', { name: L.send(0) })).toBeTruthy());
  });

  it('counts words as a point’s answer', async () => {
    const user = userEvent.setup();
    showOpen(resultMessage());
    const third = screen.getByRole('group', { name: /old desktops/ });
    await user.click(within(third).getByRole('button', { name: L.reply }));
    await user.type(
      screen.getByRole('textbox', { name: L.replyLabel('Is retiring the old desktops finished?') }),
      'Almost',
    );
    expect(screen.getByRole('button', { name: 'Send 1 answer' })).toBeTruthy();
  });

  it('keeps the marks when a send fails', async () => {
    const user = userEvent.setup();
    send.mockRejectedValueOnce(new Error('offline'));
    showOpen(resultMessage());
    const first = screen.getByRole('group', { name: /moving boxes/ });
    await user.click(within(first).getByRole('button', { name: 'Keep' }));
    await user.click(screen.getByRole('button', { name: 'Send 1 answer' }));
    expect(await screen.findByText(L.failed)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send 1 answer' })).toBeTruthy();
  });

  it('says what was chosen while T3 Code is on it, and takes no more answers', () => {
    showOpen(
      resultMessage({
        sends: [
          {
            at: new Date(Date.now() - 2 * 60_000).toISOString(),
            answers: [
              {
                point: 1,
                title: 'Keep the unused groundwork for moving boxes?',
                choice: 'Remove',
                words: null,
              },
              { point: 2, title: 'An unused screen', choice: 'Keep it for later', words: null },
            ],
            doneAt: null,
            outcome: null,
          },
        ],
      }),
    );
    expect(screen.getByText('Remove').closest('span')?.textContent).toMatch(/^You chose Remove/);
    expect(screen.getByText('Keep it for later')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
    expect(screen.getByText(/2 answers sent to T3 Code/)).toBeTruthy();
    // The open point waits until T3 Code is done.
    const third = screen.getByRole('group', { name: /old desktops/ });
    expect((within(third).getByRole('button', { name: 'Not yet' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the before and after of a screen side by side, by its name', () => {
    const file = (id: string): Message['attachments'][number] => ({
      id: id as Message['attachments'][number]['id'],
      name: `${id}.png`,
      contentType: 'image/png',
      size: 1000,
      url: `/api/v1/burrows/b/attachments/${id}`,
      kind: 'image',
      width: 390,
      height: 844,
    });
    show({
      ...resultMessage({
        pictures: [
          { name: 'Cockpit on a phone', beforeId: 'att_b', afterId: 'att_a' },
        ] as JobResult['pictures'],
      }),
      attachments: [file('att_b'), file('att_a')],
    });
    const shown = screen.getByRole('region', { name: 'Cockpit on a phone' });
    expect(
      within(shown)
        .getAllByRole('figure')
        .map((f) => f.querySelector('figcaption')?.textContent),
    ).toEqual([JOB_RESULT_WORDS.chart.before, JOB_RESULT_WORDS.chart.now]);
  });

  it('draws nothing for an ordinary message', () => {
    const { container } = show({ id: 'msg_plain', text: 'Hello', jobResult: null, deletedAt: null });
    expect(container.querySelector('[data-job-result]')).toBeNull();
  });
});

describe('in a Chat thread', () => {
  beforeEach(() => localStorage.setItem(CODE_FIXTURE_KEY, 'jobs'));

  it('shows Dusty’s words over the job’s chart and choices, as one message', async () => {
    renderApp(`/chat?thread=${CODE_RESULT_THREADS.result}`, fixtureServices({ code: true }));
    const report = await waitFor(() => {
      const el = document.querySelector('[data-job-result]');
      if (!el) throw new Error('no report yet');
      return el as HTMLElement;
    });
    const pair = document.querySelectorAll('[data-job-group]');
    expect([...pair].map((el) => el.getAttribute('data-job-group'))).toEqual(['words', 'report']);
    expect(pair[0]?.textContent).toContain('three choices');
    expect(pair[1]?.contains(report)).toBe(true);
    // Dusty said it: T3 Code's name and its own first words aren't repeated.
    expect(report.closest('[data-message-row]')?.querySelector('[data-message-meta]')).toBeNull();
    expect(within(report).queryByText(/The cleanup is done/)).toBeNull();
    expect(report.querySelector('[data-job-chart]')).toBeTruthy();
    expect(document.querySelectorAll('[data-job-result]')).toHaveLength(1);
    // The ended job draws no receipt or line of its own.
    expect(document.querySelector('[data-job-details]')).toBeNull();
    expect(document.querySelector('[data-handoff]')).toBeNull();
  });
});
