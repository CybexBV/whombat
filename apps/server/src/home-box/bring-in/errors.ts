/** Why Bring in couldn't read a repository or an upload; the same fields as the Home API's `import_source` error. */
export class BringInError extends Error {
  override name = 'BringInError';
  constructor(
    readonly error: {
      code: 'import_source';
      source: 'github' | 'upload';
      problem: 'unreadable' | 'not_found' | 'too_big' | 'no_config';
    },
  ) {
    super(`Bring in from ${error.source}: ${error.problem}`);
  }
}

/** Why Bring in couldn't read Home Assistant through the connection; the Home API's `home_assistant` problems. */
export class HaReadError extends Error {
  override name = 'HaReadError';
  constructor(readonly problem: 'unreachable' | 'refused' | 'not_admin' | 'no_knx') {
    super(`Bring in from Home Assistant: ${problem}`);
  }
}

/** The summary stays bigger than the Home API allows even after leaving out everything but KNX's own parts. */
export class SummaryTooBigError extends Error {
  override name = 'SummaryTooBigError';
}

export function bringInError(
  source: 'github' | 'upload',
  problem: 'unreadable' | 'not_found' | 'too_big' | 'no_config',
): BringInError {
  return new BringInError({ code: 'import_source', source, problem });
}
