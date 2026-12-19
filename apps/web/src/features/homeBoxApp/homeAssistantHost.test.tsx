// @vitest-environment jsdom
/**
 * The assistant on the Home machine on the web (Home API 2.47), over the stand-in Home box for Birch Row, an invented
 * home: the owner at home reads what an install means before asking for a code; the code shows big, spelled for a
 * screen reader and nowhere else, with the console's keys; Done puts it away; once it runs the page sets it up as any
 * new Whombat on the account site; moving it keeps it off only once the owner has a backup and a way back in; away
 * from home nothing is approved; a member sees nothing. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { homeAssistantHostWords } from '@whombat/client/home-box-app';
import {
  createFakeAssistantHost,
  FAKE_ASSISTANT_HOST_CODE,
  fakeAssistantHostStatus,
} from '@whombat/client/home-box-app/fake';
import { HOME_ASSISTANT_HOST_TICK, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import { HomeAssistantHost } from './HomeAssistantHost';

const W = homeAssistantHostWords('en');
const NL = homeAssistantHostWords('nl');
const START = Date.parse('2026-12-19T10:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  HOME_ASSISTANT_HOST_TICK.ms = 10;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  HOME_ASSISTANT_HOST_TICK.ms = 1_000;
});

type Box = ReturnType<typeof createFakeAssistantHost>;

function show(box: Box, { locale, onPick }: { locale?: string; onPick?: () => void } = {}) {
  const page = (
    <QueryClientProvider client={makeHomeBoxQueryClient()}>
      <HomeAssistantHost connection={box.connection} {...(onPick ? { onPickAssistant: onPick } : {})} />
    </QueryClientProvider>
  );
  return render(locale ? <WebI18nProvider initialLocale={locale}>{page}</WebI18nProvider> : page);
}

async function found<T extends Element = HTMLElement>(selector: string): Promise<T> {
  return waitFor(() => {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el as T;
  });
}

const sheet = () => found<HTMLElement>('[data-household-sheet="assistant-host"]');
const enabled = (el: Element) => !el.hasAttribute('disabled');
const approvals = (box: Box) => box.calls.filter((c) => c.action === 'authorize');

/** Every attribute value on the page: a code must be in none of them. */
function attributes(): string {
  return [...document.querySelectorAll('*')]
    .flatMap((el) => [...el.attributes].map((a) => a.value))
    .join(' ');
}

describe('setting it up, at home', () => {
  it('reads what an install means, asks for a code, shows it only in the sheet and puts it away', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('available') });
    show(box);
    await found('[data-assistant-host-state="available"]');
    expect(screen.getByRole('heading', { name: W.title })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: W.act.install }));
    const dialog = await sheet();
    const facts = within(dialog).getByText(W.approve.install.provider);
    expect(facts).toBeTruthy();
    expect(within(dialog).getByText(W.internet.yes)).toBeTruthy();
    const usb = within(dialog).getByRole('link', { name: new RegExp(W.approve.usb.link) });
    expect(usb.getAttribute('href')).toBe('https://whombat.com/download');
    expect(usb.getAttribute('target')).toBe('_blank');
    expect(approvals(box)).toEqual([]);

    const get = within(dialog).getByRole('button', { name: W.act.code });
    await waitFor(() => expect(enabled(get)).toBe(true));
    fireEvent.click(get);
    await found('[data-assistant-host-code]');
    expect(approvals(box)).toEqual([
      expect.objectContaining({ purpose: 'install', disclosure: 1, internet: true }),
    ]);
    const panel = await sheet();
    expect(within(panel).getByText('482 915')).toBeTruthy();
    expect(within(panel).getByText(/4 8 2 9 1 5/)).toBeTruthy();
    expect(within(panel).getByText(/Ctrl\+Alt\+F3/)).toBeTruthy();
    expect(within(panel).getAllByText(/Ctrl\+Alt\+F1/).length).toBeGreaterThan(0);
    expect(attributes()).not.toContain(FAKE_ASSISTANT_HOST_CODE);
    for (const a of document.querySelectorAll('a')) expect(a.href).not.toContain(FAKE_ASSISTANT_HOST_CODE);

    fireEvent.click(within(panel).getByRole('button', { name: W.act.done }));
    await waitFor(() => expect(document.querySelector('[data-household-sheet="assistant-host"]')).toBeNull());
    expect(document.body.textContent).not.toContain('482 915');
    await found('[data-household-notice="assistant-host-hidden"]');
    await waitFor(() => expect(box.calls.filter((c) => c.action === 'status').length).toBe(2));
    await found('[data-household-notice="assistant-host-pending"]');
  });

  it('says when the code ran out, and asks for nothing by itself', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('stopped') });
    show(box);
    fireEvent.click(await screen.findByRole('button', { name: W.act.start }));
    const dialog = await sheet();
    const get = within(dialog).getByRole('button', { name: W.act.code });
    await waitFor(() => expect(enabled(get)).toBe(true));
    fireEvent.click(get);
    await found('[data-assistant-host-code]');
    await act(async () => {
      vi.setSystemTime(START + 301_000);
      await new Promise((r) => setTimeout(r, 40));
    });
    await found('[data-household-notice="assistant-host-expired"]');
    expect(document.querySelector('[data-assistant-host-code]')).toBeNull();
    expect(approvals(box).length).toBe(1);
  });
});

describe('a first setup that didn’t finish', () => {
  it('offers trying again or clearing it, says what clearing erases and that it can’t be undone, then asks its own code', async () => {
    const box = createFakeAssistantHost({
      status: fakeAssistantHostStatus('failed', { failure: 'storage' }),
    });
    show(box);
    await found('[data-assistant-host-state="failed"]');
    expect(screen.getByText(W.state.failed.title)).toBeTruthy();
    expect(screen.getByRole('button', { name: W.act.installAgain })).toBeTruthy();
    expect(screen.queryByRole('button', { name: W.act.disable })).toBeNull();
    // Nothing finished to move.
    expect(document.querySelector('[data-household-card="assistant-host-move"]')).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: W.act.discard }));
    const dialog = await sheet();
    expect(within(dialog).getByRole('heading', { name: W.approve.title.discard })).toBeTruthy();
    for (const fact of [W.approve.discard.what, W.approve.discard.never, W.approve.discard.console])
      expect(within(dialog).getByText(fact)).toBeTruthy();
    const final = dialog.querySelector('[data-household-notice="assistant-host-final"]');
    expect(final?.textContent).toBe(W.approve.discard.final);
    expect(dialog.querySelector('[data-assistant-host-usb]')).toBeNull();
    expect(approvals(box)).toEqual([]);

    const get = within(dialog).getByRole('button', { name: W.act.code });
    await waitFor(() => expect(enabled(get)).toBe(true));
    fireEvent.click(get);
    await found('[data-assistant-host-code]');
    expect(approvals(box)).toEqual([
      { action: 'authorize', purpose: 'discard', revision: box.status().revision },
    ]);
    const panel = await sheet();
    expect(within(panel).getByText(W.code.typeDiscard)).toBeTruthy();
    expect(within(panel).getByText(W.code.afterDiscard)).toBeTruthy();
    expect(within(panel).queryByText(W.code.type)).toBeNull();
  });
});

describe('once it runs, and moving it later', () => {
  it('sets it up as any new Whombat on the account site, then picks it for the home', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const onPick = vi.fn();
    show(box, { onPick });
    const setup = await found('[data-household-card="assistant-host-setup"]');
    expect(within(setup).getByText(W.setup.provider)).toBeTruthy();
    const add = within(setup).getByRole('link', { name: new RegExp(W.setup.claimLink) });
    expect(add.getAttribute('href')).toMatch(/\/add$/);
    expect(add.getAttribute('rel')).toContain('noopener');
    fireEvent.click(within(setup).getByRole('button', { name: W.act.pick }));
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it('keeps it off for the move only once the owner has a whole backup and a way back in', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    show(box);
    const move = await found('[data-household-card="assistant-host-move"]');
    fireEvent.click(within(move).getByText(W.move.show));
    const backups = within(move).getByRole('link', { name: new RegExp(W.move.backupLink) });
    expect(backups.getAttribute('href')).toMatch(/\/settings\?tab=backups$/);
    const off = within(move).getByRole('button', { name: W.move.offNow });
    await waitFor(() => expect(box.calls.length).toBe(1));
    expect(enabled(off)).toBe(false);
    fireEvent.click(within(move).getByLabelText(W.move.haveBackup));
    expect(enabled(off)).toBe(false);
    fireEvent.click(within(move).getByLabelText(W.move.haveKey));
    await waitFor(() => expect(enabled(off)).toBe(true));
    fireEvent.click(off);
    const dialog = await sheet();
    expect(within(dialog).getByText(W.approve.disable)).toBeTruthy();
    expect(approvals(box)).toEqual([]);
  });
});

describe('who sees what', () => {
  it('away from home shows how it stands and approves nothing', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('available'), route: 'own_link' });
    show(box);
    await found('[data-household-notice="assistant-host-away"]');
    expect(screen.queryByRole('button', { name: W.act.install })).toBeNull();
  });

  it('shows a member nothing, and asks nothing', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('available'), role: 'member' });
    const { container } = show(box);
    await act(async () => {});
    expect(container.textContent).toBe('');
    expect(box.calls).toEqual([]);
  });

  it('says why the machine can’t run it, in Dutch', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('unsupported') });
    show(box, { locale: 'nl' });
    await found('[data-assistant-host-reasons]');
    expect(screen.getByRole('heading', { name: NL.title })).toBeTruthy();
    expect(screen.getByText(NL.reasons.memory)).toBeTruthy();
  });
});
