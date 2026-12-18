import { APP_SIGN_IN_PATHS } from '@whombat/protocol';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import {
  announceSignOut,
  SIGN_IN_PAGES,
  SIGNED_OUT_CHANNEL,
  SIGNED_OUT_KEY,
  watchSignOutElsewhere,
} from './signedOutElsewhere';

/** What another tab's sign-out leaves: its mark in storage, then the `storage` event this tab gets for it. */
function signOutInAnotherTab(mark: string) {
  const oldValue = localStorage.getItem(SIGNED_OUT_KEY);
  localStorage.setItem(SIGNED_OUT_KEY, mark);
  window.dispatchEvent(
    new StorageEvent('storage', { key: SIGNED_OUT_KEY, oldValue, newValue: mark, storageArea: localStorage }),
  );
}

/** A page the browser kept for Back and Forward, shown again. */
function showKeptPage() {
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
}

describe('signing out in another tab', () => {
  let undo: () => void = () => {};
  let restart: Mock<() => void>;

  beforeEach(() => {
    localStorage.clear();
    restart = vi.fn<() => void>();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    undo();
    undo = () => {};
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('starts this page again, once for that sign-out, wherever the news comes from', () => {
    undo = watchSignOutElsewhere(window, { restart });
    signOutInAnotherTab('mark-0001-aaaa');
    showKeptPage();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(restart).toHaveBeenCalledOnce();
  });

  it('never for a sign-out from before this page started, so a page that started again stays', () => {
    localStorage.setItem(SIGNED_OUT_KEY, 'mark-0001-aaaa');
    undo = watchSignOutElsewhere(window, { restart });
    showKeptPage();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new StorageEvent('storage', { key: 'whombat:unrelated', newValue: 'x' }));
    expect(restart).not.toHaveBeenCalled();
  });

  it('reaches a page kept for Back and Forward when it shows again, though it heard nothing then', () => {
    undo = watchSignOutElsewhere(window, { restart });
    // Kept: the sign-out happened, but this page got no event for it.
    localStorage.setItem(SIGNED_OUT_KEY, 'mark-0002-bbbb');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(restart).not.toHaveBeenCalled();
    showKeptPage();
    expect(restart).toHaveBeenCalledOnce();
  });

  it('reaches a tab that wakes up after being in the background', () => {
    undo = watchSignOutElsewhere(window, { restart });
    localStorage.setItem(SIGNED_OUT_KEY, 'mark-0003-cccc');
    document.dispatchEvent(new Event('resume'));
    expect(restart).toHaveBeenCalledOnce();
  });

  it('keeps a sign-in still going on, and takes the sign-out as read there', () => {
    for (const path of ['/auth/verify', '/home/auth/verify/', '/home/auth/phone', '/auth/phone']) {
      window.history.replaceState(null, '', path);
      const stop = watchSignOutElsewhere(window, { restart });
      signOutInAnotherTab(`mark-${path.length}-dddd-${path.replace(/\W/g, '')}`);
      // Signed in from that page afterwards: it doesn't start again for the sign-out before.
      window.history.replaceState(null, '', '/chat');
      showKeptPage();
      stop();
    }
    expect(restart).not.toHaveBeenCalled();
  });

  it('starts either product’s pages again at their own address, a local-only home’s too', () => {
    for (const path of ['/chat', '/homebox', '/homebox/k1/rooms', '/home/join', '/whombats']) {
      window.history.replaceState(null, '', path);
      const restartHere = vi.fn(() => expect(window.location.pathname).toBe(path));
      const stop = watchSignOutElsewhere(window, { restart: restartHere });
      signOutInAnotherTab(`mark-${path.length}-eeee-${path.replace(/\W/g, '')}`);
      stop();
      expect(restartHere, path).toHaveBeenCalledOnce();
    }
  });

  it('carries nothing but a random mark, and ignores anything else in its place', () => {
    const posted: unknown[] = [];
    vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation((message) => {
      posted.push(message);
    });
    undo = watchSignOutElsewhere(window, { restart });
    announceSignOut();
    const mark = localStorage.getItem(SIGNED_OUT_KEY);
    expect(mark).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(posted).toEqual([{ type: 'signed-out', mark }]);
    // Not a mark: a token, an address, a list.
    for (const value of ['eyJhbGciOi.payload.sig', 'https://evil.example/', '[1,2]', '', 'short'])
      window.dispatchEvent(new StorageEvent('storage', { key: SIGNED_OUT_KEY, newValue: value }));
    expect(restart).not.toHaveBeenCalled();
  });

  it('never starts the page that signed out again, nor sets the tabs off each other', async () => {
    undo = watchSignOutElsewhere(window, { restart });
    // The page that signs out hears its own channel too (one tab, two channels).
    const heard = new Promise<void>((done) => {
      const listen = new BroadcastChannel(SIGNED_OUT_CHANNEL);
      listen.onmessage = () => {
        listen.close();
        done();
      };
    });
    announceSignOut();
    await heard;
    expect(restart).not.toHaveBeenCalled();
    // Another tab's sign-out after it still counts, once, and starting again announces nothing.
    signOutInAnotherTab('mark-0004-ffff');
    signOutInAnotherTab('mark-0004-ffff');
    expect(restart).toHaveBeenCalledOnce();
  });

  it('hears another tab on the channel when storage can’t tell it', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    const restarted = new Promise<void>((done) => {
      restart.mockImplementation(() => done());
    });
    undo = watchSignOutElsewhere(window, { restart });
    const other = new BroadcastChannel(SIGNED_OUT_CHANNEL);
    other.postMessage({ type: 'signed-out', mark: 'mark-0005-abcd' });
    other.close();
    await restarted;
    expect(restart).toHaveBeenCalledOnce();
  });

  it('knows both products’ sign-in pages as the apps’ links name them', () => {
    expect([...SIGN_IN_PAGES].sort()).toEqual(
      Object.values(APP_SIGN_IN_PATHS)
        .flatMap((paths) => [paths.magicLink, paths.phone])
        .sort(),
    );
  });
});
