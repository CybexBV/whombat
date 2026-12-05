/**
 * Settings → Neo → Council in the demo world (council.md): its answer parses as the contract has it, through the
 * fixture server.
 */
import { api } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { FIXTURE_ORIGIN } from '../data/config';
import { createFixtureServer } from './fixture-server';

function setup() {
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now: () => new Date('2026-11-05T12:00:00Z'),
    setTimer: () => {},
  });
  const base = `${FIXTURE_ORIGIN}/api/v1/burrows/burrow-hq/councils/setup`;
  const read = async () => api.councils.setup.response.parse(await (await server.fetch(base)).json());
  return { read };
}

describe('the council in the demo world’s Settings', () => {
  it('has T3 Code’s council, and what T3 Code runs', async () => {
    const { read } = setup();
    const data = await read();
    expect(data.setup?.seats).toHaveLength(4);
    expect(data.setup).toMatchObject({ builder: 0, rounds: 3, target: 9 });
    expect(data.t3).toBe('ready');
    expect(data.options?.map((p) => p.id)).toEqual(['codex', 'claudeAgent', 'muse', 'antigravity']);
    expect(data.automatic).toEqual(data.setup?.seats);
  });
});
