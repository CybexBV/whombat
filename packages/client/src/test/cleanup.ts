import { afterAll, afterEach, vi } from 'vitest';

// Vitest's globals are off here, so Testing Library can't register its own cleanup. Without it a component a test
// mounted keeps running after the file's DOM is torn down, and React's scheduler then fails on a missing `window`.
// Files in the node environment have no DOM and nothing to clean up.
if (typeof window !== 'undefined') {
  const { cleanup, configure } = await import('@testing-library/react');
  // As the web app's tests: a second is for an idle machine. This is how long a failing wait takes, not a passing one.
  configure({ asyncUtilTimeout: 5000 });
  afterEach(cleanup);
  // Closing a page sets timers of 0 ms: a query tells its last news, a dialog gives the focus back. They run before this
  // one, while the page is still there; after the worker's last page went, one of them would fail the whole run.
  afterAll(async () => {
    vi.useRealTimers();
    await new Promise((done) => setTimeout(done, 0));
  });
}
