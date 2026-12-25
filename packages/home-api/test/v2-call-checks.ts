import { isDeepStrictEqual } from 'node:util';
import { expect } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import { askerRefusal, HOME_CALLS, type HomeCallName, readCall } from '../src/v2/index.js';

export function expectHomeCallAt(
  call: HomeCallName,
  minor: number,
  examples: Record<string, { input: unknown }>,
) {
  // Dispatch checks the side and both versions before it reads the input.
  const { input } = CALL_EXAMPLES[call];
  const unknown = { ok: false, error: { code: 'unknown_call', call } };
  expect(readCall('home_box', call, input, minor - 1, minor)).toEqual(unknown);
  expect(readCall('home_box', call, input, minor, minor - 1)).toEqual(unknown);
  expect(readCall('whombat', call, input, minor, minor)).toEqual(unknown);

  // Several answers can share the same request, including retries and refusals.
  const seen: unknown[] = [];
  for (const [name, example] of Object.entries(examples)) {
    if (seen.some((previous) => isDeepStrictEqual(previous, example.input))) continue;
    seen.push(example.input);
    expect(readCall('home_box', call, example.input, minor, minor).ok, `${call} ${name}`).toBe(true);
  }
}

export function expectOwnerOnly(call: HomeCallName) {
  const spec = HOME_CALLS[call];
  expect(spec).toMatchObject({ answeredBy: 'home_box', need: 'owner', screens: false, agents: false });
  expect(spec).not.toHaveProperty('needFor');
  const { input } = CALL_EXAMPLES[call];
  const refused = { code: 'not_allowed', need: 'owner' };
  expect(askerRefusal(call, { who: 'person', role: 'owner' }, input), call).toBeNull();
  for (const role of ['admin', 'member'] as const)
    expect(askerRefusal(call, { who: 'person', role }, input), call).toEqual(refused);
  expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] }, input), call).toEqual(refused);
  expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] }, input), call).toEqual(refused);
}
