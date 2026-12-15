/**
 * One project on the phone (docs/decisions/projects.md): each card has its one button — Pause for the assistant's own
 * work, Take back for a thread handed over, Hand to the assistant for the person's own — a thread's way row is the
 * lighter one (no Review), and a handed thread's question is answered on the page.
 */
import { SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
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

async function draw() {
  const requests: string[] = [];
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
      onRequest: (url, init) => requests.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`),
    },
  );
  await phone.settle();
  const label = (prefix: string) => phone.buttons().find((b) => b.label.startsWith(prefix));
  return { phone, label, requests };
}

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
});
