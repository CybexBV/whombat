/** Suggestions save onto what the server has now, so a “Don’t ask again” said in the chat meanwhile stays. */

import { useSaveAssistantPreferences } from '@whombat/client/react';
import { SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { Pressable } from 'react-native';
import { expect, it } from 'vitest';
import { renderOnPhone } from '../test/render';
import { BurrowProvider } from './BurrowProvider';
import { FIXTURE_BURROW } from './config';

function TurnOff() {
  const save = useSaveAssistantPreferences(FIXTURE_BURROW);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Off"
      onPress={() => void save((current) => ({ ...current, suggestions: false }))}
    />
  );
}

it('turns suggestions off without forgetting the topics not to ask about', async () => {
  const sent: unknown[] = [];
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
      <TurnOff />
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      async reply(url, answer, init) {
        if (!url.endsWith('/me/preferences')) return answer;
        if (init?.method === 'PATCH') {
          sent.push(JSON.parse(String(init.body)));
          return answer;
        }
        const prefs = await answer.json();
        return Response.json({ ...prefs, assistant: { suggestions: true, dontAsk: ['email'] } });
      },
    },
  );
  await phone.settle();
  await phone
    .buttons()
    .find((b) => b.label === 'Off')
    ?.press();
  await phone.settle();
  expect(sent).toEqual([{ assistant: { suggestions: false, dontAsk: ['email'] } }]);
});
