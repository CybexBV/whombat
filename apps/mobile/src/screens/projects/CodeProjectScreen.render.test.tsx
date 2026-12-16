/**
 * One project on the phone (docs/decisions/projects.md): each card has its one button — Pause for the assistant's own
 * work, Take back for a thread handed over, Hand to the assistant for the person's own — a thread's way row is the
 * lighter one (no Review), and a handed thread's question is answered on the page. From a Whombat that keeps the
 * project's board: the roadmap's lanes with Approve and queue and moves, the queue, what the assistant noticed, what
 * shipped, and what it keeps in mind, edited without losing words to a change made elsewhere.
 */
import type { CodeProjectId, CodeProjectResponse, ManageProjectBody } from '@whombat/core';
import { at, SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { demoClient } from '../../demo/session';
import { CODE_PROJECT_IDS, JOB_ROOT } from '../../fixtures/codeProjects';
import { renderOnPhone } from '../../test/render';
import { CodeProjectScreen } from './CodeProjectScreen';

const navigate = vi.fn();
vi.mock('../../navigation/hooks', () => ({
  useAppNavigation: () => ({ navigate }),
  useOpenUrl: () => vi.fn(),
}));
vi.mock('../../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../NeedsYouSheet', () => ({ NeedsYouSheet: () => null }));
vi.mock('./StartSomethingSheet', () => ({ StartSomethingSheet: () => null }));

/** Changes what the box says of the Whombat project's page, as an older or a differently set up Whombat would. */
type PageChange = (page: CodeProjectResponse) => void;

async function draw(change?: PageChange) {
  const requests: string[] = [];
  const manage: ManageProjectBody[] = [];
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate,
    getState: () => ({ routes: [] }),
  } as unknown as ComponentProps<typeof CodeProjectScreen>['navigation'];
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
      <CodeProjectScreen
        route={{
          key: 'project',
          name: 'CodeProject',
          params: { codeProjectId: CODE_PROJECT_IDS.whombat, back: 'Projects' },
        }}
        navigation={navigation}
      />
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      onRequest: (url, init) => {
        const path = new URL(url).pathname;
        requests.push(`${init?.method ?? 'GET'} ${path}`);
        if (path.endsWith('/manage')) manage.push(JSON.parse(String(init?.body)) as ManageProjectBody);
      },
      reply: async (url, answer, init) => {
        const path = new URL(url).pathname;
        if (
          !change ||
          (init?.method ?? 'GET') !== 'GET' ||
          !path.endsWith(`/code-projects/${CODE_PROJECT_IDS.whombat}`)
        )
          return answer;
        const page = (await answer.json()) as CodeProjectResponse;
        change(page);
        return new Response(JSON.stringify(page), { headers: { 'content-type': 'application/json' } });
      },
    },
  );
  await phone.settle();
  const label = (prefix: string) => phone.buttons().find((b) => b.label.startsWith(prefix));
  const exactly = (text: string) => phone.buttons().find((b) => b.label === text);
  return { phone, label, exactly, requests, manage };
}

const whombat = { burrow: FIXTURE_BURROW, codeProjectId: CODE_PROJECT_IDS.whombat as CodeProjectId };
const MORNING = 'prj_fixture-idea-morning';
const ideaOrder = (phone: Awaited<ReturnType<typeof draw>>['phone']) =>
  phone
    .all('View')
    .map((n) => String(n.props.testID ?? ''))
    .filter((id) => id.startsWith('code-idea-'));

describe('one project on the phone', () => {
  it('gives each card its one button and a thread the lighter way row', async () => {
    const { phone, label } = await draw();
    try {
      await vi.waitFor(() => expect(phone.texts()).toContain('Whombat'));
      expect(label('Pause')).toBeTruthy();
      expect(label('Take back')).toBeTruthy();
      expect(label('Hand to Neo')).toBeTruthy();
      expect(label('Open in Chat')).toBeTruthy();
      // A job started in the project's own chat is Neo's work here and opens its thread there.
      await label('Open thread')?.press();
      expect(navigate).toHaveBeenCalledWith('Thread', expect.objectContaining({ messageId: JOB_ROOT }));
      const ways = phone
        .all('View')
        .filter((n) => n.props.testID === 'project-way')
        .map((n) => String(n.props.accessibilityLabel));
      // The assistant's own step has Review; the threads that aren't its projects don't.
      const light = ways.filter((w) => w.includes('Checks'));
      expect(light.length).toBeGreaterThanOrEqual(2);
      for (const w of light) expect(w).not.toContain('Review');
      expect(light.some((w) => w.includes('Beta'))).toBe(true);
      // Another agent's thread hangs under Mara's card, not as a card of its own.
      const cards = phone.all('View').map((n) => n.props.testID);
      expect(cards).toContain('code-work-thread:thr-android-double-push');
      expect(cards).not.toContain('code-work-thread:thr-android-push-review');
      expect(phone.texts()).toContain('Review · Android double push');
      // While the assistant only lists quiet threads, it doesn't say it couldn't prove them finished.
      const words = phone.texts().join(' ');
      expect(words).toContain('to look at');
      expect(words).not.toContain('can’t prove');
    } finally {
      await phone.unmount();
    }
  });

  it('answers a handed thread’s question on the page and hands the person’s own thread over', async () => {
    const { phone, label, requests } = await draw();
    try {
      await vi.waitFor(() => expect(label('Keep it a week')).toBeTruthy());
      await label('Keep it a week')?.press();
      await phone.settle();
      expect(requests.some((r) => r.startsWith('POST') && r.endsWith('/answer'))).toBe(true);
      await vi.waitFor(() => expect(label('Keep it a week')).toBeUndefined());

      await label('Hand to Neo')?.press();
      await phone.settle();
      expect(requests.some((r) => r.startsWith('POST') && r.endsWith('/hand'))).toBe(true);
      await vi.waitFor(() => expect(phone.buttons().filter((b) => b.label === 'Take back')).toHaveLength(2));
    } finally {
      await phone.unmount();
    }
  });

  it('lines a drafted idea up in Next, moves it, and takes another out of the queue', async () => {
    const { phone, exactly, manage } = await draw();
    try {
      await vi.waitFor(() => expect(exactly('Approve and queue')).toBeTruthy());
      const words = phone.texts();
      // The work at hand is Now; the ideas sit in Next and Later, the one put aside folded.
      expect(words).toContain('Now · 5');
      expect(words).toContain('Next · 2');
      expect(words).toContain('Later · 1');
      expect(words).not.toContain('Save a chat as a PDF');
      expect(words.join(' ')).not.toContain('Ideas ·');
      expect(ideaOrder(phone).slice(0, 2)).toEqual([
        'code-idea-prj_fixture-idea-dark-icons',
        `code-idea-${MORNING}`,
      ]);

      await exactly('Approve and queue')?.press();
      await phone.settle();
      expect(manage.at(-1)).toMatchObject({ action: 'enqueue', projectId: MORNING, expectedAt: at('09:12') });
      await vi.waitFor(() =>
        expect(phone.buttons().filter((b) => b.label === 'Take out of queue')).toHaveLength(2),
      );

      await exactly('Move: Show the week’s numbers in the morning')?.press();
      // Leaving Next takes the approval back, and the row says so before.
      expect(phone.texts()).toContain('Moving it out of Next takes back your approval.');
      await exactly('Move “Show the week’s numbers in the morning” up')?.press();
      await phone.settle();
      expect(manage.at(-1)).toMatchObject({ action: 'move', projectId: MORNING, lane: 'next', index: 0 });
      await vi.waitFor(() => expect(ideaOrder(phone)[0]).toBe(`code-idea-${MORNING}`));

      await phone
        .buttons()
        .filter((b) => b.label === 'Take out of queue')[1]
        ?.press();
      await phone.settle();
      expect(manage.at(-1)).toMatchObject({ action: 'remove', projectId: 'prj_fixture-idea-dark-icons' });
      // Every change names the board as the page last read it.
      expect(manage.map((m) => m.revision)).toEqual([4, 5, 6]);
    } finally {
      await phone.unmount();
    }
  });

  it('keeps the person’s words when what the assistant keeps in mind changed elsewhere meanwhile', async () => {
    const { phone, exactly, manage } = await draw();
    try {
      await vi.waitFor(() => expect(exactly('Edit: What Neo keeps in mind')).toBeTruthy());
      expect(phone.texts()).toContain('One chat per project. An idea waits until Mara says go.');
      await exactly('Edit: What Neo keeps in mind')?.press();
      const field = (l: string) => phone.all('TextInput').find((n) => n.props.accessibilityLabel === l);
      await act(async () => field('What matters most')?.props.onChangeText('Mine: the phone first.'));

      // Meanwhile the web changes who it's for and what matters most.
      const web = demoClient(phone.fetch);
      const page = await web.codeProjects.get({ params: whombat });
      if (!page.board) throw new Error('no board');
      const memory = { ...page.board.memory, audience: 'Theirs: everyone.', priorities: 'Theirs: speed.' };
      await web.codeProjects.manage({
        params: whombat,
        body: { revision: page.board.revision, action: 'memory', memory },
      });

      await exactly('Save')?.press();
      await phone.settle();
      await vi.waitFor(() => expect(phone.texts()).toContain('Changed meanwhile to: “Theirs: speed.”'));
      expect(field('What matters most')?.props.value).toBe('Mine: the phone first.');
      expect(field('Who it’s for')?.props.value).toBe('Theirs: everyone.');

      await exactly('Save')?.press();
      await phone.settle();
      expect(manage.at(-1)).toMatchObject({
        action: 'memory',
        memory: { priorities: 'Mine: the phone first.', audience: 'Theirs: everyone.' },
      });
      await vi.waitFor(() => expect(phone.texts()).toContain('Mine: the phone first.'));
      expect(
        phone.all('TextInput').filter((n) => n.props.accessibilityLabel === 'What matters most'),
      ).toEqual([]);
    } finally {
      await phone.unmount();
    }
  });

  it('shows a one-off end and refuses to overwrite a schedule changed while editing', async () => {
    let expired = false;
    const { phone, exactly, manage } = await draw((page) => {
      if (!page.board) throw new Error('Missing board');
      if (expired) page.board.queue.enabled = false;
      else page.board.queue.expiresAt = at('07:00', 1);
    });
    try {
      await vi.waitFor(() => expect(phone.texts().join(' ')).toContain('tomorrow at 07:00'));
      await exactly('Change: Queue')?.press();
      expect(phone.texts().join(' ')).toContain('repeat every day');
      expired = true;
      await act(async () => {
        await phone
          .all('ScrollView')
          .find((n) => n.props.refreshControl)
          ?.props.refreshControl.props.onRefresh();
      });
      await phone.settle();
      await vi.waitFor(() => expect(exactly('Save')?.disabled).toBe(true));
      await exactly('Save')?.press();
      expect(manage).toEqual([]);
    } finally {
      await phone.unmount();
    }
  });

  it('changes the queue’s hours, limit and whether it waits for decisions', async () => {
    const { phone, exactly, manage } = await draw();
    try {
      await vi.waitFor(() =>
        expect(phone.texts()).toContain('One project at a time, from 22:00 to 07:00, overnight'),
      );
      expect(phone.texts()).toContain('Waits while a decision is open.');
      await exactly('Change: Queue')?.press();
      await act(async () =>
        phone
          .all('Pressable')
          .find((n) => n.props.accessibilityRole === 'radio' && n.props.accessibilityLabel === 'Two projects')
          ?.props.onPress?.({}),
      );
      await exactly('From an hour later')?.press();
      await act(async () =>
        phone
          .all('Switch')
          .find((n) => n.props.accessibilityLabel === 'Wait while a decision is open')
          ?.props.onValueChange(false),
      );
      await exactly('Save')?.press();
      await phone.settle();
      const sent = manage.at(-1);
      expect(sent).toEqual({
        revision: 4,
        action: 'queue',
        queue: { enabled: true, limit: 2, startHour: 23, endHour: 7, stopOnDecision: false },
      });
      await vi.waitFor(() =>
        expect(phone.texts()).toContain('Up to two projects at once, from 23:00 to 07:00, overnight'),
      );
    } finally {
      await phone.unmount();
    }
  });

  it('talks about what the assistant noticed and reports a problem with what shipped in the project chat', async () => {
    navigate.mockClear();
    const { phone, exactly } = await draw();
    try {
      await vi.waitFor(() => expect(phone.texts()).toContain('Worth a look · 2'));
      await exactly(
        'Talk about it: “Make chat open faster” and “Tidy the empty states” may overlap.',
      )?.press();
      expect(navigate).toHaveBeenCalledWith(
        'CodeProjectChat',
        expect.objectContaining({ fill: 'About “Make chat open faster” and “Tidy the empty states”: ' }),
      );
      // A settled thread stays visible, but a shipment appears only in history.
      expect(phone.texts()).toContain('Done today');
      expect(phone.texts()).toContain('Look at the Tailscale page');
      expect(phone.texts().filter((text) => text === 'Projects place, step one')).toHaveLength(1);
      expect(phone.texts()).toContain('Landed 10:52, on its way to Beta');
      expect(exactly('Try it: Projects place, step one')).toBeDefined();
      expect(exactly('View changes: Backup page copy')).toBeUndefined();
      await exactly('Report a problem: Projects place, step one')?.press();
      expect(navigate).toHaveBeenCalledWith(
        'CodeProjectChat',
        expect.objectContaining({ fill: 'Problem with “Projects place, step one”: ' }),
      );
    } finally {
      await phone.unmount();
    }
  });

  it('shows ideas and Done today as before from a Whombat without the board', async () => {
    const { phone, exactly, requests } = await draw((page) => {
      delete page.board;
    });
    try {
      await vi.waitFor(() => expect(phone.texts()).toContain('Ideas · 4'));
      expect(phone.texts()).toContain('At work · 5');
      expect(phone.texts()).toContain('Done today');
      expect(exactly('Approve and queue')).toBeUndefined();
      expect(phone.texts()).not.toContain('Worth a look · 2');
      expect(requests.some((r) => r.endsWith('/manage'))).toBe(false);
    } finally {
      await phone.unmount();
    }
  });
});
