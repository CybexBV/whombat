import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../../../test/renderApp';

describe('a House room screen on a tablet', () => {
  it('shows its room’s lights, blinds, scenes and camera still, and a tap changes them', async () => {
    const user = userEvent.setup();
    renderApp('/use-as-screen?as=room');
    await screen.findByRole('heading', { name: 'Kitchen', level: 1 });

    const lights = screen.getByRole('region', { name: 'Lights' });
    const off = within(lights)
      .getAllByRole('button')
      .find((b) => b.getAttribute('aria-pressed') === 'false') as HTMLElement;
    expect(off).toBeTruthy();
    const name = off.querySelector('.tileNm')?.textContent ?? '';
    await user.click(off);
    await waitFor(() =>
      expect(
        within(lights)
          .getAllByRole('button')
          .find((b) => b.querySelector('.tileNm')?.textContent === name)
          ?.getAttribute('aria-pressed'),
      ).toBe('true'),
    );

    const blinds = screen.getByRole('region', { name: 'Blinds and windows' });
    const close = within(blinds).getAllByRole('button', { name: /^Close / })[0] as HTMLElement;
    await user.click(close);
    await waitFor(() => expect(within(blinds).getAllByText('Closed').length).toBeGreaterThan(0));

    const scenes = screen.getByRole('region', { name: 'Scenes' });
    expect(within(scenes).getAllByRole('button', { name: /^Run / }).length).toBeGreaterThan(0);
    expect(await screen.findByRole('img')).toBeTruthy();

    // Never doors, people or a PIN.
    expect(screen.queryByRole('button', { name: /Unlock|Locked/ })).toBeNull();
  });

  it('says when its room is gone and the owner picks one', async () => {
    renderApp('/use-as-screen?as=noroom');
    expect(await screen.findByText(/no room yet/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Lights' })).toBeNull();
  });
});
