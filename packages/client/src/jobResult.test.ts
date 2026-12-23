import { type Attachment, JOB_REPORT_LINES, type JobResult, jobAnswersMessage } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  followsJobReport,
  JOB_RESULT_WORDS,
  jobAnswersOf,
  jobPictures,
  jobReport,
  jobResultFacts,
  jobResultView,
  jobSendBar,
  jobShown,
} from './jobResult';

const REPORT = `The cleanup is done and running on development. Nothing works differently, and all the tests passed.

There was less to remove than expected.

## What changed
- **Backend:**
  - About 15 functions only passed calls on. They’re gone.
  - Four parts each had their own decoder; they now share one.
- **Deploy scripts:** removed functions nothing calls.
- A loose change without an area.

## What I decided
- I raised the workstation version, because the device agent changed.

## What the council decided
Three reviewers looked at the 10 points. They settled 7.
- **Removed: A function kept for a future task.** Only tests called it.
- **Kept: Three long sign-in checks.** Each checks something different.
  Merging them would hide that.

## Left for you
The council thinks these are yours.
1. **Keep the unused groundwork for moving Nest boxes?** About 2,150 lines wait for the Nest side.
   - Council's advice: remove it, unless moving boxes is still planned.
   - Choices: Keep | Remove
2. **Is retiring the old desktops finished?** Two systems share copied code.
   - Advice: don’t merge them.
   - Choices: It’s finished | Not yet
3. A question without bold. And its second sentence.

That is all of them.

## Technical detail
- \`fast-test\` passed.
\`\`\`
## not a heading
\`\`\`
`;

const result = (over: Partial<JobResult> = {}): JobResult => ({
  handoffId: 'thread:1',
  outcome: 'completed',
  endedAt: '2026-11-16T22:31:32.000Z',
  tests: 'passed',
  changes: { files: 198, additions: 840, deletions: 2000 },
  pullRequest: null,
  durationMs: 54 * 60_000,
  program: 'Claude · claude-opus-5-5',
  url: 'https://t3.example.com/env/thread',
  cut: false,
  sends: [],
  ...over,
});

describe('a report and its conclusion', () => {
  const report = {
    threadRootId: 'msg_first',
    authorId: 'prn_dusty',
    createdAt: '2026-11-16T22:31:32.000Z',
    jobResult: result(),
    text: REPORT,
    card: null,
  };
  const reply = {
    ...report,
    jobResult: null,
    createdAt: '2026-11-16T22:32:32.000Z',
    text: 'The cleanup passed.',
  };
  it('joins a prompt conclusion but never a separate report or a later conversation', () => {
    expect(followsJobReport(report, reply)).toBe(true);
    expect(followsJobReport(report, report)).toBe(false);
    expect(followsJobReport(report, { ...reply, threadRootId: 'msg_elsewhere' })).toBe(false);
    expect(followsJobReport(report, { ...reply, authorId: 'prn_mara' })).toBe(false);
    expect(followsJobReport(report, { ...reply, createdAt: '2026-11-16T22:36:32.001Z' })).toBe(false);
    expect(followsJobReport({ ...report, deletedAt: reply.createdAt }, reply)).toBe(false);
    expect(followsJobReport(null, reply)).toBe(false);
  });
});

describe('jobReport', () => {
  const report = jobReport(REPORT);

  it('reads the outcome before the first heading, the sections in order, and folds the technical detail away', () => {
    expect(report.outcome).toMatch(/^The cleanup is done/);
    expect(report.outcome).toContain('less to remove');
    expect(report.outcome).not.toContain('What changed');
    expect(report.sections.map((s) => s.kind)).toEqual(['changed', 'decided', 'council', 'left']);
    expect(report.detail).toContain('fast-test');
    expect(report.detail).toContain('## not a heading');
  });

  it('groups what changed by area', () => {
    const changed = report.sections[0];
    if (changed?.kind !== 'changed') throw new Error('no changes');
    expect(changed.groups?.[1]?.items[0]).toMatch(/^Removed functions/);
    expect(changed.groups?.map((g) => [g.label, g.items.length])).toEqual([
      ['Backend', 2],
      ['Deploy scripts', 1],
      [null, 1],
    ]);
  });

  it('reads each council decision with its word and reason', () => {
    const council = report.sections[2];
    if (council?.kind !== 'council') throw new Error('no council');
    expect(council.intro).toContain('Three reviewers');
    expect(council.decisions?.map((d) => [d.status, d.tone])).toEqual([
      ['Removed', 'ok'],
      ['Kept', 'quiet'],
    ]);
    expect(council.decisions?.[0]?.title).toBe('A function kept for a future task');
    expect(council.decisions?.[1]?.reason).toContain('Merging them would hide that');
  });

  it('reads the points left for the person with their advice and choices', () => {
    expect(report.points.map((p) => p.n)).toEqual([1, 2, 3]);
    const [first, second, third] = report.points;
    expect(first?.title).toBe('Keep the unused groundwork for moving Nest boxes?');
    expect(first?.text).toContain('2,150 lines');
    expect(first?.council).toBe(true);
    expect(first?.advice).toMatch(/^remove it/);
    expect(first?.choices).toEqual(['Keep', 'Remove']);
    expect(second?.council).toBe(false);
    expect(second?.advice).toBe('don’t merge them.');
    expect(second?.choices).toEqual(['It’s finished', 'Not yet']);
    expect(third?.title).toBe('A question without bold.');
    const left = report.sections[3];
    expect(left?.intro).toContain('yours');
    expect(left?.outro).toBe('That is all of them.');
  });

  it('reads advice and choices written without a bullet', () => {
    const plain = jobReport(
      [
        '## Left for you',
        '1. **Android app release.** The fixes reach phones only through a new app version.',
        '   Advice: release one version with all the fixes after you merge.',
        '   Choices: release now | wait for more changes',
        '2. **Merge and deploy.** I didn’t push or deploy.',
        '   **Advice:** merge and deploy.',
        '   **Choices**: merge and deploy | review first',
        '   Advice is something I always give, but this line is text.',
      ].join('\n'),
    );
    const [first, second] = plain.points;
    expect(first?.advice).toBe('release one version with all the fixes after you merge.');
    expect(first?.choices).toEqual(['release now', 'wait for more changes']);
    expect(first?.text).not.toContain('Choices');
    expect(second?.advice).toBe('merge and deploy.');
    expect(second?.choices).toEqual(['merge and deploy', 'review first']);
    expect(second?.text).toContain('Advice is something');
  });

  it('keeps the buttons of a choice that takes a dozen words', () => {
    const choices =
      'Keep it as landed | Restore the original 5.6 s dive and 3.4 s exit before the next release';
    const { points } = jobReport(
      `Done.\n\n## Left for you\n1. **Keep it?** Shorter now.\n   - Choices: ${choices}`,
    );
    expect(points[0]?.choices).toEqual(choices.split(' | '));
  });

  it('takes a report without headings as its outcome, and bold lines as headings', () => {
    expect(jobReport('It works again.').sections).toEqual([]);
    const old = jobReport(
      'Merged.\n\n**What changed**\n- one\n\n**Not sure — for you to review**\n1. Keep it?',
    );
    expect(old.sections.map((s) => s.kind)).toEqual(['changed', 'left']);
    expect(old.points).toHaveLength(1);
  });

  it('reads the shape T3 Code is asked for', () => {
    const asked = jobReport(JOB_REPORT_LINES.join('\n'));
    expect(asked.sections.map((s) => s.kind)).toEqual(['other', 'changed', 'left']);
    expect(asked.points[0]?.choices).toHaveLength(2);
    expect(asked.detail).not.toBeNull();
  });
});

describe('jobResultView', () => {
  it('is null for an ordinary message, and gives a result’s facts in one line’s order', () => {
    expect(jobResultView({ text: REPORT, jobResult: null })).toBeNull();
    expect(jobResultFacts(result()).map((f) => f.key)).toEqual(['tests', 'files', 'lines', 'time']);
    expect(jobResultFacts(result()).find((f) => f.key === 'lines')?.text).toBe('1,160 lines fewer');
    expect(jobResultFacts(result({ outcome: 'failed', tests: null, changes: null }))[0]).toMatchObject({
      key: 'problem',
      tone: 'bad',
    });
  });

  it('marks the points T3 Code works on and holds further answers until it is done', () => {
    const answers = [{ point: 1, title: 'Keep?', choice: 'Remove', words: null }];
    const view = jobResultView({
      text: REPORT,
      jobResult: result({
        sends: [{ at: '2026-11-16T22:40:00.000Z', answers, doneAt: null, outcome: null }],
      }),
    });
    expect(view?.points[0]?.answer).toEqual({ choice: 'Remove', words: null });
    expect(view?.open).toBe(2);
    expect(view?.pending?.answers).toBe(1);
    expect(view && jobSendBar(view, 0)).toBeNull();
    const done = jobResultView({
      text: REPORT,
      jobResult: result({
        sends: [
          {
            at: '2026-11-16T22:40:00.000Z',
            answers,
            doneAt: '2026-11-16T22:44:00.000Z',
            outcome: 'completed',
          },
        ],
      }),
    });
    expect(done?.pending).toBeNull();
    expect(done?.done?.outcome).toBe('completed');
    expect(done?.open).toBe(3);
  });
});

describe('what shows directly', () => {
  const view = (text: string, over: Partial<JobResult> = {}) =>
    jobResultView({ text, jobResult: result(over) }) as NonNullable<ReturnType<typeof jobResultView>>;

  it('shows changes and choices, and keeps what others decided and the technical detail under More detail', () => {
    const shown = jobShown(view(REPORT), true);
    expect(shown.outcome).toBeNull();
    expect(shown.changes.length).toBeGreaterThan(0);
    expect(shown.changes.length).toBeLessThanOrEqual(5);
    expect(shown.left.flatMap((s) => s.points)).toHaveLength(3);
    expect(shown.more?.outcome).toBeTruthy();
    expect(shown.more?.sections.map((s) => s.kind)).toContain('council');
    expect(shown.more?.detail).toBeTruthy();
  });

  it('says T3 Code’s own first words while nobody else tells it, and a short outcome has nothing more', () => {
    const words = 'T3 Code ran into a problem before it wrote a report.';
    expect(jobShown(view(words), false)).toMatchObject({ outcome: words, more: null });
    expect(jobShown(view(REPORT), false).outcome).toBeTruthy();
  });

  it('cuts long changes to one short line each and at most five, whole under More detail', () => {
    const line = (n: number) =>
      `- **Area ${n}:** The first sentence ${n}. The second one goes on about how it was done.`;
    const shown = jobShown(
      view(`Done.\n\n## What changed\n${[1, 2, 3, 4, 5, 6].map(line).join('\n')}`),
      true,
    );
    expect(shown.changes).toHaveLength(5);
    expect(shown.changes[0]).toEqual({ label: 'Area 1', text: 'The first sentence 1.' });
    expect(shown.more?.sections[0]?.body).toContain('second one');
    const long = jobShown(view(`Done.\n\n## What changed\n- **A:** ${'word '.repeat(80)}`), true);
    expect(long.changes[0]?.text.length).toBeLessThanOrEqual(181);
    expect(long.changes[0]?.text.endsWith('…')).toBe(true);
  });

  it('draws the report’s numbers and keeps numbers in another shape as text', () => {
    const shown = jobShown(
      view('Faster.\n\n## Before and after: how long you wait\n- Search: 1.3 s -> 0.2 s\n'),
      true,
    );
    expect(shown.charts[0]).toMatchObject({ kind: 'measured', caption: 'How long you wait' });
    const other = jobShown(view('Faster.\n\n## Before and after\nIt is a lot faster.'), true);
    expect(other.charts).toEqual([]);
    expect(other.more?.sections[0]?.body).toBe('It is a lot faster.');
  });

  it('says where the work is live once it is', () => {
    const live = (environment: string) =>
      jobResultFacts(result({ live: { environment, url: null, at: '2026-12-23T06:00:00.000Z' } }))[0];
    expect(live('production')).toMatchObject({ key: 'live', text: JOB_RESULT_WORDS.facts.live, tone: 'ok' });
    expect(live('staging')?.text).toContain('staging');
  });
});

describe('the pictures of a result', () => {
  it('pairs before and after, and leaves other files and a gone one out', () => {
    const file = (id: string) => ({ id, name: `${id}.png`, kind: 'image' }) as unknown as Attachment;
    const { pictures, others } = jobPictures({
      deletedAt: null,
      attachments: ['att_b', 'att_a', 'att_new', 'att_log'].map(file),
      jobResult: result({
        pictures: [
          { name: 'Map', beforeId: 'att_b', afterId: 'att_a' },
          { name: 'Alerts', beforeId: null, afterId: 'att_new' },
          { name: 'Gone', beforeId: null, afterId: 'att_gone' },
        ] as JobResult['pictures'],
      }),
    });
    expect(pictures.map((p) => [p.name, p.before?.id ?? null, p.after.id])).toEqual([
      ['Map', 'att_b', 'att_a'],
      ['Alerts', null, 'att_new'],
    ]);
    expect(others.map((a) => a.id)).toEqual(['att_log']);
  });
});

describe('answering', () => {
  const view = jobResultView({ text: REPORT, jobResult: result() });
  if (!view) throw new Error('no view');

  it('sends only the points that were marked, with a choice, words or both', () => {
    const answers = jobAnswersOf(view.points, {
      1: { choice: 'Remove' },
      2: { words: '  Yes, it is finished. ' },
      3: { choice: null, words: ' ' },
    });
    expect(answers).toEqual([
      { point: 1, title: 'Keep the unused groundwork for moving Nest boxes?', choice: 'Remove', words: null },
      {
        point: 2,
        title: 'Is retiring the old desktops finished?',
        choice: null,
        words: 'Yes, it is finished.',
      },
    ]);
    const message = jobAnswersMessage(answers);
    expect(message).toContain('1. Keep the unused groundwork for moving Nest boxes?: Remove');
    expect(message).toContain('2. Is retiring the old desktops finished?: Yes, it is finished.');
  });

  it('names the send button after what is marked', () => {
    expect(jobSendBar(view, 0)).toMatchObject({ enabled: false, hint: JOB_RESULT_WORDS.left.hintNone });
    expect(jobSendBar(view, 2)).toMatchObject({ button: 'Send 2 answers', enabled: true });
    expect(jobSendBar(view, 2)?.hint).toContain('1 still open');
    expect(jobSendBar(view, 3)?.hint).toBe(JOB_RESULT_WORDS.left.hintAll);
  });
});
