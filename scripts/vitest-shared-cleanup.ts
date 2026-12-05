import { afterAll, vi } from 'vitest';

// Shared workers keep one module graph across files (`isolate: false`), so restore per-file spies, globals, env
// overrides and fake timers between files.
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
