/**
 * Voice typing in the demo world (docs/decisions/dictation.md DT-12): the demo box answers `voice.*` and turns a
 * recording into the fake's sentence through the same session and upload as a Whombat.
 */
import { encodeWav, voiceApi, voiceMicOf } from '@whombat/client/voice';
import { FAKE_TRANSCRIPT } from '@whombat/client/voice/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { createFixtureServer } from './fixture-server';
import { demoVoice } from './voice';

function demoBox() {
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now: createClock(new Date(), Date.now()),
  });
  const client = demoClient(server.fetch);
  return { client, api: voiceApi(client.session) };
}

describe('voice typing in the demo world', () => {
  it('answers the settings and turns a recording into text', async () => {
    const { client, api } = demoBox();
    try {
      // The box hears at once: the real wait is for the demo's eyes only.
      demoVoice().reset('ready', { transcribeMs: 0 });
      const voice = await api.get();
      expect(voiceMicOf(voice)).toBe('ready');
      const said = await api.transcribe({
        burrow: 'burrow-hq',
        wav: encodeWav(new Int16Array(16_000).fill(800)),
      });
      expect(said).toMatchObject({ text: FAKE_TRANSCRIPT, model: 'parakeet' });
      expect((await api.update({ language: 'nl' })).language).toBe('nl');
    } finally {
      client.session.close();
    }
  });
});
