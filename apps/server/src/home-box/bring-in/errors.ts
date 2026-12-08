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
