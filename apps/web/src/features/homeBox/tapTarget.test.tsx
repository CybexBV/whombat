/** A tapped message of the alarm or a detector brings its card into view, also when the card comes later. */
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TapTarget } from './householdParts';

const scrolled = vi.fn();
let show: (on: boolean) => void = () => undefined;
function Page() {
  const [on, set] = useState(false);
  show = set;
  return (
    <TapTarget id="home-alarm">
      {on ? (
        <section>
          <h2>Alarm</h2>
        </section>
      ) : null}
    </TapTarget>
  );
}
async function open(address: string) {
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory({ initialEntries: [address] }),
  });
  render(<RouterProvider router={router as never} />);
  await waitFor(() => expect(router.state.status).toBe('idle'));
  await act(async () => show(true));
}

beforeEach(() => {
  scrolled.mockClear();
  Element.prototype.scrollIntoView = scrolled;
});
afterEach(cleanup);

describe('the card a tapped message opens', () => {
  it('comes into view with the focus on its title, once Home answered', async () => {
    await open('/#home-alarm');
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Alarm' }));
  });

  it('leaves the page alone for any other address', async () => {
    for (const address of ['/', '/#home-safety']) {
      await open(address);
      expect(screen.getByRole('heading', { name: 'Alarm' })).toBeTruthy();
      cleanup();
    }
    expect(scrolled).not.toHaveBeenCalled();
  });
});
