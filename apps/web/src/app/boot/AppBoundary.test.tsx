import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppBoundary, showBootFailure } from './AppBoundary';

function Crash(): never {
  throw new Error('drawing failed');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.lang = '';
});

describe('the app’s last error page', () => {
  it('shows the error page in place of an app that crashed, and its button reloads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onReload = vi.fn();
    render(
      <AppBoundary onReload={onReload}>
        <Crash />
      </AppBoundary>,
    );
    expect(await screen.findByRole('heading', { name: 'Can’t reach your Whombat' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('draws the app as it is while nothing fails', () => {
    render(
      <AppBoundary>
        <p>the app</p>
      </AppBoundary>,
    );
    expect(screen.getByText('the app')).toBeTruthy();
  });

  it('shows the error page for an app that couldn’t start, in the browser’s language, and reloads the page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['nl-NL']);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const target = document.createElement('div');
    document.body.append(target);
    const shown = await showBootFailure(target, new Error('no environment'));
    expect(await screen.findByRole('heading', { name: 'Je Whombat is niet bereikbaar' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Opnieuw proberen' }));
    expect(reload).toHaveBeenCalledTimes(1);
    act(() => shown?.unmount());
    target.remove();
  });
});
