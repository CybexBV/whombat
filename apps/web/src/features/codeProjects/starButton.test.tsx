/** All projects' stars: each card has one when the Whombat knows stars, a press shows at once, an older Whombat none. */
import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CodeProjectRef } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { CodeProjectsScreen } from './CodeProjectsScreen';
import { usePlaceWords } from './parts';
import { StarButton } from './StarButton';

const services = () =>
  createAppServices({
    fixtures: { codeProjects: true },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  });

describe('project stars', () => {
  it('shows a star on each card and keeps a starred quiet project in view', async () => {
    const user = userEvent.setup();
    render(
      <Providers services={services()}>
        <CodeProjectsScreen burrow={burrow.slug} />
      </Providers>,
    );
    // Notes is as quiet as Shop, but starred: it isn't folded away.
    const notes = await screen.findByRole('button', { name: /Notes$/, pressed: true });
    expect(notes.closest('li')?.querySelector('[data-project-card="cdp_notes"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /Shop$/ })).toBeNull();

    const website = screen.getByRole('button', { name: /Website$/, pressed: false });
    await user.click(website);
    expect(website.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Website$/ }).getAttribute('aria-pressed')).toBe('true'),
    );
  });

  it('shows no star on an older Whombat', () => {
    const project = { id: 'cdp_old', name: 'Old', alsoIn: [] } as unknown as CodeProjectRef;
    function Star() {
      return <StarButton burrow={burrow.slug} project={project} words={usePlaceWords(burrow.slug)} />;
    }
    render(
      <Providers services={services()}>
        <Star />
      </Providers>,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});
