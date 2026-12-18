import { afterEach } from 'vitest';

// Vitest's globals are off here, so Testing Library can't register its own cleanup. Without it a component a test
// mounted keeps running after the file's DOM is torn down, and React's scheduler then fails on a missing `window`.
// Files in the node environment have no DOM and nothing to clean up.
if (typeof window !== 'undefined') {
  const { cleanup } = await import('@testing-library/react');
  afterEach(cleanup);
}
