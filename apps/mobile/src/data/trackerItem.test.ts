import { ApiError, NetworkError } from '@whombat/client';
import { type TrackerItemView, TrackerUpdateBody, UNKNOWN_TRACKER_WORDS } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  environmentWords,
  initialStatus,
  replyDoneText,
  replyProblem,
  replyStatusChoices,
  screenshotOf,
  statusChoices,
  statusDoneText,
  statusProblem,
  trackerItemErrorText,
  trackerItemModel,
  trackerRequest,
  trackerSectionText,
  trackerSend,
} from './trackerItem';

const NOW = new Date('2026-10-09T10:00:00.000Z');
const TZ = 'Europe/Amsterdam';
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const ACME = { product: 'Acme Desk', team: 'Acme team' };
const BEACON = { product: 'Beacon Helpdesk', team: 'Beacon support' };

const report = (over: Partial<TrackerItemView> = {}): TrackerItemView => ({
  connectionId: 'con_tracker-dev',
  connection: 'Acme Desk dev',
  words: ACME,
  reportId: '0f9c2a4e-7b1d-4c3e-9a55-2d8e6f1b3c70',
  number: 15,
  title: 'The rollout never finishes',
  type: 'bug',
  organization: 'HollowMere College',
  environment: 'production',
  status: 'investigating',
  priority: 'high',
  assessment: 'likely_bug',
  createdAt: '2026-10-09T07:12:00.000Z',
  reporter: { name: 'Anna de Vries', email: 'anna@hollowmere.example' },
  description: 'The rollout stays at 93% on the third till.',
  expected: 'All tills updated within ten minutes.',
  screenshot: PNG,
  messages: [],
  release: null,
  fix: null,
  ...over,
});

const model = (over: Partial<TrackerItemView> = {}, update = true) =>
  trackerItemModel(report(over), { update }, NOW, TZ);

describe('a problem the tracker found, on the run page', () => {
  const finding = (over: Partial<TrackerItemView> = {}) =>
    report({
      type: 'finding',
      title: 'The hub’s root disk is almost full',
      status: 'new',
      priority: 'high',
      assessment: null,
      reporter: { name: null, email: null },
      expected: '',
      screenshot: null,
      finding: {
        severity: 'critical',
        source: 'alert',
        state: 'open',
        firstSeenAt: '2026-10-09T07:00:00.000Z',
        lastSeenAt: '2026-10-09T09:10:00.000Z',
        occurrences: 14,
        reopened: 0,
      },
      ...over,
    });

  it('reads as a finding: its kind, severity and state, where and when it was seen, nothing to answer', () => {
    const m = trackerItemModel(finding(), { update: true }, NOW, TZ);
    expect(m.tags).toEqual(['Finding', 'Critical', 'Open']);
    expect(m.tagTones).toEqual(['ink', 'bad', null]);
    expect(m.finding?.rows.map((r) => r.label)).toEqual(['SOURCE', 'FIRST SEEN', 'LAST SEEN', 'OCCURRENCES']);
    expect(m.canUpdate).toBe(false);
    expect(trackerSectionText(true)).toBe('FINDING');
    expect(trackerSectionText(false)).toBe(trackerSectionText(false, 'en'));
  });

  it('names the tracker itself when it is about no organization', () => {
    const m = trackerItemModel(finding({ organization: null }), { update: false }, NOW, TZ);
    expect(m.place.startsWith('Acme Desk dev · Acme Desk')).toBe(true);
    // A customer's report keeps its own colours: the type in ink, the rest as every tag.
    expect(model().tagTones).toEqual(['ink', null, null, null]);
    expect(model().finding).toBeNull();
  });

  it('says “finding” when one doesn’t load', () => {
    expect(trackerItemErrorText(new Error('gone'), ACME, 'en', true)).toContain('finding');
  });
});

describe('the report on the run page (TA-14)', () => {
  it('heads it with its number and title, then where it came from, leaving out what it doesn’t know', () => {
    const m = model();
    expect(m.heading).toBe('#15 · The rollout never finishes');
    expect(m.place).toBe('Acme Desk dev · HollowMere College · Production');
    expect(m.canUpdate).toBe(true);
    expect(model({}, false).canUpdate).toBe(false);
    expect(model({ organization: null }).place).toBe('Acme Desk dev · Production');
    expect(model({ organization: null, environment: null }).place).toBe('Acme Desk dev');
    expect(environmentWords('on_premises')).toBe('On premises');
    expect(environmentWords('  ')).toBeNull();
  });

  it('tags the type first, the status, the priority and the assessment, leaving out what is missing', () => {
    expect(model().tags).toEqual(['Bug report', 'Investigating', 'High priority', 'Likely bug']);
    expect(
      model({ type: 'feature', priority: null, assessment: null, status: 'awaiting_release' }).tags,
    ).toHaveLength(2);
  });

  it('shows who wrote it and what they wrote as they wrote it, and what’s missing in words', () => {
    expect(model().reporter).toBe('Anna de Vries · anna@hollowmere.example');
    expect(model({ reporter: { name: null, email: 'anna@hollowmere.example' } }).reporter).toBe(
      'anna@hollowmere.example',
    );
    expect(model({ reporter: { name: ' ', email: null } }).reporter).toBe('Not given');
    const m = model();
    expect(m.filed).toBe('09:12');
    expect(m.expected).toBe('All tills updated within ten minutes.');
    const empty = model({ description: ' ', expected: '' });
    expect(empty.description).toBe('Nothing written.');
    expect(empty.expected).toBeNull();
    // Markdown and links stay text: nothing is parsed.
    expect(model({ description: '**Broken** — see [this](https://evil.example)' }).description).toBe(
      '**Broken** — see [this](https://evil.example)',
    );
  });

  it('shows a raster screenshot, and leaves out none or anything else', () => {
    expect(model().screenshot).toBe(PNG);
    expect(model({ screenshot: null }).screenshot).toBeNull();
    expect(screenshotOf('data:image/svg+xml;base64,PHN2Zy8+')).toBeNull();
    expect(screenshotOf('https://tracker.example/shot.png')).toBeNull();
    expect(screenshotOf('data:image/jpeg;base64,/9j/4AAQ')).toBe('data:image/jpeg;base64,/9j/4AAQ');
  });

  it('shows the conversation oldest first, by who wrote it', () => {
    const m = model({
      messages: [
        { author: 'team', body: 'We’re looking into it.', at: '2026-10-09T08:40:00.000Z' },
        { author: 'reporter', body: 'It happened again on till 4.', at: '2026-10-09T08:05:00.000Z' },
      ],
    });
    expect(m.messages.map((x) => [x.author, x.time, x.body])).toEqual([
      ['The reporter', '10:05', 'It happened again on till 4.'],
      ['Acme team', '10:40', 'We’re looking into it.'],
    ]);
    expect(model().messages).toEqual([]);
  });

  it('names the tracker and its team in the words it is given', () => {
    const m = model({
      messages: [{ author: 'team', body: 'Thanks.', at: '2026-10-09T08:40:00.000Z' }],
    });
    expect(m.messages[0]?.author).toBe('Acme team');
    expect(m.emails).toMatch(/^Acme Desk emails/);
    const beacon = model({
      words: BEACON,
      messages: [{ author: 'team', body: 'Thanks.', at: '2026-10-09T08:40:00.000Z' }],
    });
    expect(beacon.messages[0]?.author).toBe('Beacon support');
    expect([beacon.emails, beacon.replyNote, beacon.statusNote].join(' ')).not.toContain('Acme');
    // A tracker whose driver isn't known reads plainly.
    const plain = model({ words: UNKNOWN_TRACKER_WORDS });
    expect(plain.emails).toMatch(/^The tracker emails/);
    expect(plain.replyNote).not.toMatch(/the the/i);
  });

  it('says why it didn’t load in the server’s words when there are some', () => {
    const refused = new ApiError(
      502,
      'unknown',
      'Acme Desk didn’t answer.',
      { error: { code: 'tracker_unavailable', message: 'Acme Desk didn’t answer.' } },
      'tracker.item',
    );
    expect(trackerItemErrorText(refused, ACME)).toContain('Acme Desk didn’t answer.');
    // The client's own words for a body without the server's are no message to show.
    const bare = new ApiError(502, 'unknown', 'Request failed with status 502', '<html>', 'tracker.item');
    const bareText = trackerItemErrorText(bare, BEACON);
    expect(bareText).toContain('Beacon Helpdesk');
    expect(bareText).not.toContain('502');
    expect(trackerItemErrorText(new NetworkError('tracker.item', new Error('offline')))).toContain(
      'the tracker',
    );
  });
});

describe('Reply to the reporter and Set the status (TA-15)', () => {
  it('offers to leave the status first, then the seven a person sets in the contract’s order', () => {
    const reply = replyStatusChoices('investigating');
    expect(reply[0]?.value).toBeNull();
    expect(reply[0]?.label).toContain('Investigating');
    expect(reply.slice(1).map((c) => c.value)).toEqual(statusChoices().map((c) => c.value));
    expect(statusChoices().map((c) => c.value)).toEqual([
      'investigating',
      'needs_information',
      'planned',
      'in_progress',
      'awaiting_release',
      'closed',
      'not_planned',
    ]);
    expect(initialStatus('in_progress')).toBe('in_progress');
    expect(initialStatus('new')).toBeNull();
  });

  it('needs a reply, or a status, a change or a reply, and a reason when it isn’t planned', () => {
    expect(replyProblem('  ')?.field).toBe('message');
    expect(replyProblem('We found it.')).toBeNull();
    expect(statusProblem('new', null, '')?.field).toBe('status');
    expect(statusProblem('investigating', 'investigating', ' ')?.field).toBe('status');
    expect(statusProblem('investigating', 'investigating', 'Still on it.')).toBeNull();
    expect(statusProblem('investigating', 'not_planned', '')?.field).toBe('message');
    expect(statusProblem('investigating', 'not_planned', 'It works as designed.')).toBeNull();
    expect(statusProblem('new', 'planned', '')).toBeNull();
  });

  it('sends the reply trimmed, the status only when one is chosen, in the contract’s shape, and says what went', () => {
    expect(trackerSend('  We found it.\n', null)).toEqual({ message: 'We found it.' });
    expect(trackerSend('We found it.', 'in_progress')).toEqual({
      message: 'We found it.',
      status: 'in_progress',
    });
    const send = trackerSend('', 'closed');
    expect(send).toEqual({ status: 'closed' });
    const body = { requestId: '6f1d5a0e-2b7c-4e3a-8d91-0c4b5e6f7a81', ...send };
    expect(TrackerUpdateBody.safeParse(body).success).toBe(true);
    expect(replyDoneText({ message: 'We found it.', status: 'awaiting_release' })).toContain(
      'Fixed, waiting for a release',
    );
    expect(statusDoneText(trackerSend('', 'in_progress'))).not.toContain('reply');
    expect(statusDoneText(trackerSend('We’re on it.', 'in_progress'))).toContain('reply');
  });
});

describe('a send’s request id (TA-15)', () => {
  const ids = () => {
    let n = 0;
    return () => `00000000-0000-4000-8000-00000000000${++n}`;
  };

  it('is new for each send, the same for a retry of the same words and status', () => {
    const next = ids();
    const first = trackerRequest(null, { message: 'We found it.' }, next);
    expect(first.id).toBe('00000000-0000-4000-8000-000000000001');
    // A lost answer or a refusal: the same send again is replayed by the tracker, not emailed twice.
    expect(trackerRequest(first, { message: 'We found it.' }, next)).toBe(first);
    // Changed words, or a status with them: a new request.
    const changed = trackerRequest(first, { message: 'We found it!' }, next);
    expect(changed.id).toBe('00000000-0000-4000-8000-000000000002');
    expect(trackerRequest(changed, { message: 'We found it!', status: 'in_progress' }, next).id).toBe(
      '00000000-0000-4000-8000-000000000003',
    );
    // Success: the run page forgets it, so the same status again is a new request.
    expect(trackerRequest(null, { message: 'We found it.' }, next).id).not.toBe(first.id);
    // A reply and a status with the same words are told apart.
    const reply = trackerRequest(null, { message: 'closed' }, next);
    expect(trackerRequest(reply, { status: 'closed' }, next).id).not.toBe(reply.id);
  });
});

describe('where the report’s fix is (0.75, AP-1114)', () => {
  const fix: NonNullable<TrackerItemView['fix']> = {
    state: 'development',
    repo: 'whombat/web',
    prNumber: 52,
    prUrl: 'https://github.com/whombat/web/pull/52',
    mergedAt: '2026-10-11T09:00:00.000Z',
    development: { host: 'dev.desk.acme.example', version: '0.1.176', at: '2026-10-12T09:00:00.000Z' },
    production: null,
    note: null,
  };
  const prod = { host: 'desk.acme.example', version: '0.1.180', at: '2026-10-20T09:00:00.000Z' };

  it('says where the fix is live, a line for what the customer said and Whombat’s note, and which release fixed it', () => {
    expect(model().fix).toBeNull();
    expect(model({ fix }).fix).toContain('dev.desk.acme.example (Acme Desk 0.1.176)');
    const confirmed = model({ fix: { ...fix, state: 'confirmed', production: prod } }).fix ?? '';
    expect(confirmed).toContain('desk.acme.example (Acme Desk 0.1.180)');
    expect(confirmed.split('\n')).toHaveLength(2);
    const note = 'PR #52 changes the device agent, which reaches computers with its own release.';
    const stopped = model({ fix: { ...fix, state: 'stopped' as const, note } }).fix ?? '';
    expect(stopped.split('\n')[1]).toBe(note);
    expect(model().release).toBeNull();
    expect(
      model({ release: { component: 'Acme Agent', version: '4.2.1', evidence: 'Fixed in #212' } }).release,
    ).toContain('Acme Agent 4.2.1');
  });
});
