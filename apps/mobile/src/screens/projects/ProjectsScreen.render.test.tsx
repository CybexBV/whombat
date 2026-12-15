/**
 * All projects on the phone (docs/decisions/projects.md): the assistant's line, today's tiles (each opening its list),
 * a card per project opening its page (a quiet one folded until Show), and the settle line with its quiet threads.
 */
import { SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { CODE_PROJECT_IDS } from '../../fixtures/codeProjects';
import { renderOnPhone } from '../../test/render';
import { ProjectsScreen } from './ProjectsScreen';

const navigate = vi.fn();
vi.mock('../../navigation/hooks', () => ({ useAppNavigation: () => ({ navigate }) }));
vi.mock('../../ui/headers', () => ({ Screen: ({ children }: { children: ReactNode }) => children }));
vi.mock('../../ui/topRow', () => ({ TabTop: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));

describe('All projects on the phone', () => {
  it('opens a tile’s list and a project’s page, folds quiet projects, and lists the quiet threads to settle', async () => {
    const phone = await renderOnPhone(
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
        <ProjectsScreen />
      </BurrowProvider>,
      { inner: createFixtureFetch() },
    );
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
});
