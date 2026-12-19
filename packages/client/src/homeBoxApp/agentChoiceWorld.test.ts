import { AssistantChoiceOutput, HOME_ASSISTANT_CHOICE_MINOR } from '@whombat/home-api/v2';
import { ASSISTANT_CHOICE_EXAMPLES } from '@whombat/home-api/v2/examples';
import { generateIdentity } from '@whombat/secure-channel';
import { expect, it } from 'vitest';
import { joinHomeBoxOverPipe } from '../homeBox/v2/join';
import type { HomeLiveEvent } from '../homeBox/v2/session';
import { FAKE_WORLD_HOME_LETTERS } from './fakeWorld';
import { letters, session, start } from './fakeWorldTestSession';

it('keeps the owner’s choice for all their sessions, tells the others, and never a member’s', async () => {
  const { box } = await start('fresh', 'not_started');
  const app = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Lena Waters',
    joiner: { kind: 'phone', device: 'Olive phone' },
  });
  const phone = await session(box, app, 'home_network', 'phone');
  const web = await session(box, app);
  const old = await session(box, app, 'home_network', 'phone', HOME_ASSISTANT_CHOICE_MINOR - 1);
  const guest = await generateIdentity();
  const waiting = joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: guest,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Jo West',
    joiner: { kind: 'browser', device: 'Tablet' },
  });
  await expect.poll(() => box.home().joins.length).toBe(1);
  box.ownerAnswers('member');
  expect((await waiting).ok).toBe(true);
  const member = await session(box, guest);
  const heard: HomeLiveEvent[] = [];
  phone.onLive((event) => heard.push(event));
  try {
    const read = { action: 'read' } as const;
    expect(AssistantChoiceOutput.parse(await phone.call('assistant.choice', read))).toEqual({
      status: 'choice',
      revision: null,
      choice: { kind: 'unset' },
    });
    const pick = ASSISTANT_CHOICE_EXAMPLES.pick.input;
    const picked = AssistantChoiceOutput.parse(await web.call('assistant.choice', pick));
    expect(picked).toMatchObject({ status: 'choice', choice: { kind: 'chosen' } });
    await expect
      .poll(() => heard.some((e) => e.type === 'message' && e.message.kind === 'changed'))
      .toBe(true);
    expect(await phone.call('assistant.choice', read)).toEqual(picked);
    // The phone still thinks nothing was written: its write is stale and changes nothing.
    expect(
      await phone.call('assistant.choice', { action: 'set', revision: null, choice: { kind: 'off' } }),
    ).toEqual({ ...picked, status: 'stale' });
    await expect(member.call('assistant.choice', read)).rejects.toMatchObject({
      error: { code: 'not_allowed' },
    });
    await expect(old.call('assistant.choice', read)).rejects.toMatchObject({
      error: { code: 'unknown_call' },
    });
  } finally {
    await Promise.all([phone, web, old, member].map((s) => s.close()));
  }
});
