/**
 * Rename on the phone, drawn over the demo world: the sheet (Android's) opens with the thread's title, Save stays off
 * while the name is the same, and saving sends the typed name trimmed; an emptied field of a name Mara gave sends null.
 */
import { THREAD_TITLE_WORDS } from '@whombat/client';
import type { ThreadTitle } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { CHAT_ROOTS } from '../fixtures/chatChannel';
import { renderOnPhone } from '../test/render';
import { Touchable } from '../ui/Touchable';
import { useThreadTitleActions } from './threadTitle';

const w = THREAD_TITLE_WORDS;
const ROOT = CHAT_ROOTS.heat;

/** A row's Rename, for a thread with `title`, and the sheet it opens. */
function Harness({ title }: { title: ThreadTitle | null }) {
  const titling = useThreadTitleActions(null);
  return (
    <>
      {titling.titles ? (
        <Touchable accessibilityLabel="open-rename" onPress={() => titling.act(ROOT, 'rename', title)} />
      ) : null}
      {titling.sheet}
    </>
  );
}

async function draw(title: ThreadTitle | null) {
  const renames: { url: string; body: unknown }[] = [];
  const screen = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <Harness title={title} />
    </BurrowProvider>,
    {
      open: true,
      inner: createFixtureFetch(),
      onRequest: (url, init) => {
        if (url.endsWith(`/chats/threads/${ROOT}/title`) && typeof init?.body === 'string')
          renames.push({ url, body: JSON.parse(init.body) });
      },
    },
  );
  await screen.settle();
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  const type = async (text: string) => {
    await act(async () => {
      screen.all('TextInput')[0]?.props.onChangeText(text);
    });
  };
  return { screen, renames, button, type };
}

describe('renaming a thread on the phone', () => {
  it('opens with its title, keeps Save off while unchanged and sends the typed name trimmed', async () => {
    const { screen, renames, button, type } = await draw({ text: 'Heat pump schedule', by: 'auto' });
    await button('open-rename')?.press();
    expect(screen.all('TextInput')[0]?.props.value).toBe('Heat pump schedule');
    expect(screen.all('TextInput')[0]?.props.maxLength).toBe(60);
    expect(screen.texts()).toContain(w.renameLabel);
    expect(button(w.save)?.disabled).toBe(true);

    await type('   Heat pump   winter plan  ');
    expect(button(w.save)?.disabled).toBe(false);
    await button(w.save)?.press();
    await screen.settle();
    expect(renames.map((r) => r.body)).toEqual([{ title: 'Heat pump winter plan' }]);
    // The sheet has gone.
    expect(screen.all('TextInput')).toHaveLength(0);
    await screen.unmount();
  });

  it('gives Whombat’s title back when a name Mara gave is emptied, and sends nothing for an untitled thread left empty', async () => {
    const named = await draw({ text: 'Winter plan', by: 'person' });
    await named.button('open-rename')?.press();
    await named.type('  ');
    await named.button(w.save)?.press();
    await named.screen.settle();
    expect(named.renames.map((r) => r.body)).toEqual([{ title: null }]);
    await named.screen.unmount();

    const untitled = await draw(null);
    await untitled.button('open-rename')?.press();
    expect(untitled.screen.all('TextInput')[0]?.props.value).toBe('');
    expect(untitled.button(w.save)?.disabled).toBe(true);
    await untitled.screen.unmount();
  });
});
