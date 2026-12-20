import { keptSiteRunnerEndpoints } from './kept-sites.js';
import { runnerEndpoints } from './runner.js';

/** Runner-only endpoints (`/internal/runner`), including kept-site endpoints. */
export const runnerApi = { ...runnerEndpoints, ...keptSiteRunnerEndpoints };
