/**
 * The assistant on the Home machine on the phone (Home API 2.47), in the light and the dark theme, over the stand-in
 * Home box for Birch Row, an invented home: the owner at home reads what an install means before asking for a code;
 * the code shows big and is spelled for a screen reader, with the console's keys; Done puts it away; once it runs the
 * account site's page opens only when pressed; moving it keeps it off only once the owner has a backup and a way back
 * in; away from home nothing is approved; a member sees nothing. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { homeAssistantHostWords } from '@whombat/client/home-box-app';
import {
  createFakeAssistantHost,
  FAKE_ASSISTANT_HOST_CODE,
  fakeAssistantHostStatus,
} from '@whombat/client/home-box-app/fake';
import { HOME_ASSISTANT_HOST_TICK, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import { HomeAssistantHost } from './HomeAssistantHost';

const web = vi.hoisted(() => ({ opened: [] as string[] }));
const locale = vi.hoisted(() => ({ current: 'en' }));
vi.mock('./questionHostWeb', () => ({
  openHomeWeb: async (url: string) => {
    web.opened.push(url);
  },
}));
vi.mock('../managed/config', () => ({ UI_ORIGINS: ['https://app.whombat.com'] }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: locale.current }) }));
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
  };
});

const W = homeAssistantHostWords('en');
const NL = homeAssistantHostWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Box = ReturnType<typeof createFakeAssistantHost>;
const START = Date.parse('2026-12-19T10:00:00Z');

beforeEach(() => {
  locale.current = 'en';
  web.opened = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  HOME_ASSISTANT_HOST_TICK.ms = 10;
});
afterEach(() => {
  vi.useRealTimers();
  HOME_ASSISTANT_HOST_TICK.ms = 1_000;
});

function page(theme: Theme, box: Box, onPick?: () => void) {
  return (
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <QueryClientProvider client={makeHomeBoxQueryClient()}>
        <HomeAssistantHost connection={box.connection} {...(onPick ? { onPickAssistant: onPick } : {})} />
      </QueryClientProvider>
    </ThemeProvider>
  );
}

async function until(screen: Drawn, check: () => boolean, ms = 4000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const ids = (screen: Drawn) =>
  ['View', 'Pressable', 'Text'].flatMap((type) => screen.all(type).map((n) => String(n.props.testID ?? '')));
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const button = (screen: Drawn, label: string) =>
  screen
    .all('Pressable')
    .find((n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label);
const ready = (screen: Drawn, label: string) => {
  const node = button(screen, label);
  return !!node && !node.props.disabled;
};
const checkbox = (screen: Drawn, label: string) =>
  screen
    .all('Pressable')
    .find((n) => n.props.accessibilityRole === 'checkbox' && n.props.accessibilityLabel === label);

async function press(screen: Drawn, label: string) {
  await until(screen, () => ready(screen, label));
  await act(async () => {
    button(screen, label)?.props.onPress?.({});
  });
  await screen.settle();
}

describe.each<Theme>(['light', 'dark'])('the assistant on the Home machine, %s', (theme) => {
  it('reads what an install means, shows the code with the console’s keys, and puts it away', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('available') });
    const screen = await renderOnPhone(page(theme, box));
    await until(screen, () => hasId(screen, 'assistant-host-state-available'));
    await press(screen, W.act.install);
    expect(screen.texts()).toContain(W.approve.install.provider);
    expect(hasId(screen, 'assistant-host-usb')).toBe(true);
    await press(screen, W.approve.usb.link);
    expect(web.opened).toEqual(['https://whombat.com/download']);
    expect(box.calls.filter((c) => c.action === 'authorize')).toEqual([]);

    await press(screen, W.act.code);
    await until(screen, () => hasId(screen, 'assistant-host-code'));
    const digits = screen.all('Text').find((n) => n.props.testID === 'assistant-host-digits');
    expect(digits?.props.accessibilityLabel).toContain('4 8 2 9 1 5');
    expect(screen.texts()).toContain('482 915');
    expect(screen.texts().some((t) => t.includes('Ctrl+Alt+F3'))).toBe(true);
    expect(web.opened.some((u) => u.includes(FAKE_ASSISTANT_HOST_CODE))).toBe(false);

    await press(screen, W.act.done);
    expect(hasId(screen, 'assistant-host-code')).toBe(false);
    expect(screen.texts()).not.toContain('482 915');
    await until(screen, () => hasId(screen, 'assistant-host-hidden'));
    await until(screen, () => hasId(screen, 'assistant-host-pending'));
    await screen.unmount();
  });

  it('sets it up on the account site once it runs, and keeps it off for a move only when ready', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const onPick = vi.fn();
    const screen = await renderOnPhone(page(theme, box, onPick));
    await until(screen, () => hasId(screen, 'assistant-host-setup'));
    expect(screen.texts()).toContain(W.setup.provider);
    await press(screen, W.setup.claimLink);
    expect(web.opened).toEqual(['https://app.whombat.com/add']);
    await press(screen, W.act.pick);
    expect(onPick).toHaveBeenCalledTimes(1);

    await press(screen, W.move.show);
    await press(screen, W.move.backupLink);
    expect(web.opened.at(-1)).toBe('https://app.whombat.com/settings?tab=backups');
    expect(ready(screen, W.move.offNow)).toBe(false);
    await act(async () => {
      checkbox(screen, W.move.haveBackup)?.props.onPress?.({});
    });
    expect(ready(screen, W.move.offNow)).toBe(false);
    await act(async () => {
      checkbox(screen, W.move.haveKey)?.props.onPress?.({});
    });
    await press(screen, W.move.offNow);
    await until(screen, () => hasId(screen, 'assistant-host-approve-disable'));
    expect(box.calls.filter((c) => c.action === 'authorize')).toEqual([]);
    await screen.unmount();
  });

  it('clears a first setup that didn’t finish only after saying it can’t be undone, with its own code', async () => {
    const box = createFakeAssistantHost({
      status: fakeAssistantHostStatus('failed', { failure: 'storage' }),
    });
    const screen = await renderOnPhone(page(theme, box));
    await until(screen, () => hasId(screen, 'assistant-host-state-failed'));
    expect(button(screen, W.act.disable)).toBeUndefined();
    expect(hasId(screen, 'assistant-host-move')).toBe(false);
    await press(screen, W.act.discard);
    await until(screen, () => hasId(screen, 'assistant-host-approve-discard'));
    expect(screen.texts()).toContain(W.approve.discard.what);
    expect(screen.texts()).toContain(W.approve.discard.never);
    expect(screen.texts()).toContain(W.approve.discard.final);
    expect(hasId(screen, 'assistant-host-final')).toBe(true);
    expect(hasId(screen, 'assistant-host-usb')).toBe(false);
    expect(box.calls.filter((c) => c.action === 'authorize')).toEqual([]);

    await press(screen, W.act.code);
    await until(screen, () => hasId(screen, 'assistant-host-code'));
    expect(box.calls.filter((c) => c.action === 'authorize')).toEqual([
      { action: 'authorize', purpose: 'discard', revision: box.status().revision },
    ]);
    expect(screen.texts()).toContain(W.code.typeDiscard);
    expect(screen.texts()).toContain(W.code.afterDiscard);
    await screen.unmount();
  });

  it('approves nothing away from home, and shows a member nothing', async () => {
    const away = createFakeAssistantHost({ status: fakeAssistantHostStatus('available'), route: 'own_link' });
    const screen = await renderOnPhone(page(theme, away));
    await until(screen, () => hasId(screen, 'assistant-host-away'));
    expect(button(screen, W.act.install)).toBeUndefined();
    await screen.unmount();

    const member = createFakeAssistantHost({ status: fakeAssistantHostStatus('available'), role: 'member' });
    const other = await renderOnPhone(page(theme, member));
    await other.settle();
    expect(hasId(other, 'home-assistant-host')).toBe(false);
    expect(member.calls).toEqual([]);
    await other.unmount();
  });
});

it('says why the machine can’t run it, in Dutch', async () => {
  locale.current = 'nl';
  const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('unsupported') });
  const screen = await renderOnPhone(page('light', box), { locale: 'nl' });
  await until(screen, () => hasId(screen, 'assistant-host-reasons'));
  expect(screen.texts()).toContain(NL.title);
  expect(screen.texts()).toContain(NL.reasons.memory);
  await screen.unmount();
});
