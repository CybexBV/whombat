/**
 * All projects on the phone (docs/decisions/projects.md): what changed since the last visit and where to start, the
 * decisions waiting across projects, the assistant's line, a card per project opening its page (a quiet one folded
 * until Show) with its star, how it is going and why and its goal, today's tiles (each opening its list), the morning
 * briefing's setting, and the settle line with its quiet threads. An older Whombat's list shows none of what it can't
 * send.
 */
import { SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { demoClient } from '../../demo/session';
import { CODE_PROJECT_IDS } from '../../fixtures/codeProjects';
import { renderOnPhone } from '../../test/render';
import { ProjectsScreen } from './ProjectsScreen';

const navigate = vi.fn();
vi.mock('../../navigation/hooks', () => ({
  useAppNavigation: () => ({ navigate }),
  useOpenUrl: () => vi.fn(),
}));
vi.mock('../../ui/headers', () => ({ Screen: ({ children }: { children: ReactNode }) => children }));
vi.mock('../../ui/topRow', () => ({ TabTop: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../NeedsYouSheet', () => ({ NeedsYouSheet: () => null }));

function draw(options: Parameters<typeof renderOnPhone>[1] = {}) {
  return renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
      <ProjectsScreen />
    </BurrowProvider>,
    { inner: createFixtureFetch(), ...options },
  );
}

describe('All projects on the phone', () => {
  it('opens a tile’s list and a project’s page, folds quiet projects, and lists the quiet threads to settle', async () => {
    const phone = await draw();
    try {
      await phone.settle();
      await vi.waitFor(() => expect(phone.texts()).toContain('Garden planner'));
      // A project with no work for two days folds away until Show opens it.
      expect(phone.texts()).not.toContain('Shop');
      await phone
        .buttons()
        .find((b) => b.label === 'Show')
        ?.press();
      expect(phone.texts()).toContain('Shop');
      const press = (testID: string) =>
        phone
          .all('Pressable')
          .find((n) => n.props.testID === testID)
          ?.props.onPress?.({});
      press('code-tile-fixes');
      expect(navigate).toHaveBeenCalledWith('CodeProjectTile', expect.objectContaining({ tile: 'fixes' }));
      press(`code-project-${CODE_PROJECT_IDS.whombat}`);
      expect(navigate).toHaveBeenCalledWith(
        'CodeProject',
        expect.objectContaining({ codeProjectId: CODE_PROJECT_IDS.whombat }),
      );
      // Settle quiet threads opens the two Neo can't prove finished, each with its own Settle.
      await phone
        .buttons()
        .find((b) => b.label === 'Settle quiet threads')
        ?.press();
      expect(phone.buttons().filter((b) => b.label.startsWith('Settle:'))).toHaveLength(2);
    } finally {
      await phone.unmount();
    }
  });

  it('stars a project from its card at once, without opening it', async () => {
    navigate.mockClear();
    const requests: string[] = [];
    const phone = await draw({
      onRequest: (url, init) => requests.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`),
    });
    try {
      await phone.settle();
      const star = (label: string) => phone.buttons().find((b) => b.label === label);
      await vi.waitFor(() => expect(star('Remove star from Garden planner')).toBeDefined());
      await star('Star Fusebox')?.press();
      expect(star('Remove star from Fusebox')).toBeDefined();
      expect(navigate).not.toHaveBeenCalled();
      expect(requests).toContainEqual(
        expect.stringMatching(new RegExp(`^PUT .*/code-projects/${CODE_PROJECT_IDS.fusebox}/favorite$`)),
      );
    } finally {
      await phone.unmount();
    }
  });

  it('shows no star from a Whombat that can’t star projects', async () => {
    const phone = await draw({
      reply: async (url, answer) => {
        if (!new URL(url).pathname.endsWith('/code-projects')) return answer;
        const body = (await answer.json()) as { projects: { project: { favorite?: boolean } }[] };
        for (const p of body.projects) delete p.project.favorite;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      },
    });
    try {
      await phone.settle();
      await vi.waitFor(() => expect(phone.texts()).toContain('Garden planner'));
      expect(phone.buttons().filter((b) => b.label.includes('star') || b.label.startsWith('Star '))).toEqual(
        [],
      );
    } finally {
      await phone.unmount();
    }
  });

  it('tells what changed since the last visit, where to start, and answers a decision in place', async () => {
    navigate.mockClear();
    const requests: string[] = [];
    const phone = await draw({
      onRequest: (url, init) => requests.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`),
    });
    try {
      await phone.settle();
      await vi.waitFor(() => expect(phone.texts()).toContain('Since your last visit'));
      const words = phone.texts();
      expect(words).toContain('Whombat · 3 landed, 2 reached Beta and 1 finished');
      expect(words).toContain('Fusebox · 1 landed and 1 failed');
      expect(words.join(' ')).not.toContain('Garden planner ·');
      expect(words).toContain('Start with Whombat: 2 decisions wait for you there.');
      // Opening the tab is the visit, once.
      expect(requests.filter((r) => r.endsWith('/code-projects/visit'))).toHaveLength(1);

      // Whombat's decisions open by themselves, read from its own page, with what each holds up.
      await vi.waitFor(() =>
        expect(phone.texts()).toContain('“Make chat open faster” is paused until you answer.'),
      );
      expect(requests).toContainEqual(
        expect.stringMatching(new RegExp(`^GET .*/code-projects/${CODE_PROJECT_IDS.whombat}$`)),
      );
      const label = (l: string) => phone.buttons().find((b) => b.label === l);
      // Mara's own thread is still answered in T3 Code or handed over: its options aren't buttons here.
      expect(label('Answer in T3 Code')).toBeDefined();
      expect(label('Hand to Neo')).toBeDefined();
      expect(label('Yes')).toBeUndefined();
      await label('Keep it a week')?.press();
      await phone.settle();
      expect(requests.some((r) => r.startsWith('POST') && r.endsWith('/answer'))).toBe(true);

      await phone
        .buttons()
        .find((b) => b.label === 'Open Whombat')
        ?.press();
      expect(navigate).toHaveBeenCalledWith(
        'CodeProject',
        expect.objectContaining({ codeProjectId: CODE_PROJECT_IDS.whombat }),
      );
    } finally {
      await phone.unmount();
    }
  });

  it('asks for no briefing from a Whombat that doesn’t keep visits', async () => {
    const requests: string[] = [];
    const phone = await draw({
      onRequest: (url, init) => requests.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`),
      reply: async (url, answer) => {
        if (!new URL(url).pathname.endsWith('/code-projects')) return answer;
        const body = (await answer.json()) as { briefingAvailable?: boolean };
        delete body.briefingAvailable;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      },
    });
    try {
      await phone.settle();
      await vi.waitFor(() => expect(phone.texts()).toContain('Garden planner'));
      expect(phone.texts()).not.toContain('Since your last visit');
      expect(requests.some((r) => r.endsWith('/visit'))).toBe(false);
      // The decisions across projects need nothing new from the box.
      expect(phone.texts()).toContain('Waiting for you · 2');
    } finally {
      await phone.unmount();
    }
  });

  it('says how each project is going and why, with its goal, and leaves out what an older Whombat doesn’t send', async () => {
    const card = (phone: Awaited<ReturnType<typeof draw>>, id: string) =>
      String(
        phone.all('Pressable').find((n) => n.props.testID === `code-project-${id}`)?.props.accessibilityLabel,
      );
    const phone = await draw();
    try {
      await phone.settle();
      await vi.waitFor(() => expect(phone.texts()).toContain('Garden planner'));
      expect(card(phone, CODE_PROJECT_IDS.whombat)).toContain('Blocked. A decision waits for you.');
      expect(phone.texts()).toContain('Goal: Run every project from the phone · by 9 Oct');
      // Garden planner's goal day has passed: it is behind, and its card says when it was due.
      expect(card(phone, CODE_PROJECT_IDS.garden)).toContain('Behind. The goal’s date has passed.');
      expect(phone.texts()).toContain('Goal: Plan the spring beds · was due 18 Sep');
      expect(card(phone, CODE_PROJECT_IDS.fusebox)).toContain('On track. Work is moving.');
      expect(card(phone, CODE_PROJECT_IDS.fusebox)).not.toContain('Goal');
      // With the health on top, the counts close the card.
      expect(phone.texts()).toContain('5 at work · 2 need you');
      expect(phone.texts()).toContain('Morning briefing');
    } finally {
      await phone.unmount();
    }

    const old = await draw({
      reply: async (url, answer) => {
        if (!new URL(url).pathname.endsWith('/code-projects')) return answer;
        const body = (await answer.json()) as {
          morning?: unknown;
          projects: { goal?: unknown; health?: unknown }[];
        };
        delete body.morning;
        for (const p of body.projects) {
          delete p.goal;
          delete p.health;
        }
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      },
    });
    try {
      await old.settle();
      await vi.waitFor(() => expect(old.texts()).toContain('Garden planner'));
      expect(old.all('View').some((n) => String(n.props.testID).startsWith('code-health-'))).toBe(false);
      expect(old.texts().join(' ')).not.toContain('Goal');
      expect(old.texts()).not.toContain('Morning briefing');
      // As before: how busy it is leads the card.
      expect(card(old, CODE_PROJECT_IDS.whombat)).toContain('5 at work · 2 need you');
    } finally {
      await old.unmount();
    }
  });

  it('turns the morning briefing on at another hour, and saves again after a change made elsewhere', async () => {
    const sent: unknown[] = [];
    const phone = await draw({
      onRequest: (url, init) => {
        if (new URL(url).pathname.endsWith('/code-projects/morning'))
          sent.push(JSON.parse(String(init?.body)));
      },
    });
    const exactly = (l: string) => phone.buttons().find((b) => b.label === l);
    try {
      await phone.settle();
      await vi.waitFor(() => expect(phone.texts()).toContain('Morning briefing'));
      expect(phone.texts()).toContain('Off');
      await exactly('Change: Morning briefing')?.press();
      // The hour shows once it is on.
      expect(exactly('At an hour later')).toBeUndefined();
      await act(async () =>
        phone
          .all('Switch')
          .find((n) => n.props.accessibilityLabel === 'Send a morning briefing')
          ?.props.onValueChange(true),
      );
      await exactly('At an hour later')?.press();

      // Meanwhile another device turns it on at seven.
      const web = demoClient(phone.fetch);
      await web.codeProjects.morning({
        params: { burrow: FIXTURE_BURROW },
        body: { revision: 0, enabled: true, hour: 7 },
      });
      await exactly('Save')?.press();
      await phone.settle();
      expect(sent.at(-1)).toEqual({ revision: 0, enabled: true, hour: 9 });
      await vi.waitFor(() =>
        expect(phone.texts()).toContain(
          'This changed elsewhere meanwhile. Your choice is still here: save again to keep it.',
        ),
      );
      await vi.waitFor(() => expect(phone.texts()).toContain('Every morning at 07:00'));
      await exactly('Save')?.press();
      await phone.settle();
      expect(sent.at(-1)).toEqual({ revision: 1, enabled: true, hour: 9 });
      await vi.waitFor(() => expect(phone.texts()).toContain('Every morning at 09:00'));
      expect(exactly('Save')).toBeUndefined();
    } finally {
      await phone.unmount();
    }
  });
});
