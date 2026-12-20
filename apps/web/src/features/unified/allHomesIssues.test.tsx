import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { HomeInboxRead, ReadHomeInboxSummaryOptions } from '@whombat/client/home-box/v2';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import { type HomeIssuesDeps, HomeIssuesView } from './allHomesIssues';
import { createHomeIssuesChoice } from './allHomesSummary';

const LINDEN = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const BEACH = '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur';
const WORK = '12D3KooWBrowserEndpoint11111111111111111111111111111';

const LIST = {
  record: { credentialId: 'cred-1', userHandle: 'owner-1', appliances: [WORK, LINDEN, BEACH] },
  places: [
    { appliance: LINDEN, host: 'linden.whombat.app' },
    { appliance: BEACH, host: 'beach.whombat.app' },
  ],
  homeBoxes: [LINDEN, BEACH],
} as unknown as PersonalPasskeyList;

function memory() {
  const kept = new Map<string, string>();
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  } as unknown as Storage;
}

/** A read that asks for the touch the way the real one does, then answers `answer`. */
function reading(answer: (box: string) => HomeInboxRead) {
  return vi.fn(async (options: ReadHomeInboxSummaryOptions): Promise<HomeInboxRead> => {
    const touch = await options.sign({
      homeBoxPeerId: options.box,
      appPeerId: WORK,
      nonce: 'nonce',
      challenge: 'challenge',
      home: 'Linden',
      signal: new AbortController().signal,
    });
    if (!touch) return { kind: 'cancelled' };
    return answer(options.box);
  });
}

function setup(over: Partial<HomeIssuesDeps> = {}, on = false, exclude: readonly string[] = []) {
  const choice = createHomeIssuesChoice(() => storage);
  const storage = memory();
  if (on) choice.set('owner-1', true);
  const get = vi.fn(async () => ({ id: 'cred-1', rawId: 'cred-1', type: 'public-key', response: {} }));
  const deps: HomeIssuesDeps = {
    list: () => LIST,
    rpId: 'app.whombat.com',
    platform: { get } as never,
    read: reading((box) => ({
      kind: 'summary',
      box,
      summary: { home: 'Linden', joins: 2, backupLate: true, devices: 0, paused: false },
    })),
    openRoute: vi.fn(),
    choice,
    ...over,
  };
  const onOpen = vi.fn();
  const view = render(
    <WebI18nProvider>
      <HomeIssuesView
        deps={deps}
        exclude={exclude}
        known={new Map([[BEACH, 'Beach house']])}
        onOpen={onOpen}
      />
    </WebI18nProvider>,
  );
  return { deps, get, onOpen, view };
}

describe('what needs you at home, in the Inbox', () => {
  it('starts off, offering to turn it on, and reads nothing and asks for no passkey by itself', () => {
    const { deps, get } = setup();
    expect(document.querySelector('[data-home-issues="off"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /Linden|Beach house/ })).toBeNull();
    expect(deps.read).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('turned on, lists each home with Check and still asks nothing until a tap', () => {
    const { deps, get } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(document.querySelector('[data-home-issues="on"]')).not.toBeNull();
    // A button's name starts with its own words, then says which home.
    expect(screen.getByRole('button', { name: 'Check, on Beach house' })).toBeTruthy();
    expect(document.querySelectorAll('[data-home-issues-home]')).toHaveLength(2);
    expect(deps.read).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('checks one home with its own address and the list’s passkey, and links each issue to its page', async () => {
    const { deps, get, onOpen } = setup({}, true);
    fireEvent.click(screen.getByRole('button', { name: /Beach house/ }));
    await waitFor(() => expect(document.querySelectorAll('[data-home-issue]')).toHaveLength(2));
    expect(deps.read).toHaveBeenCalledTimes(1);
    const options = vi.mocked(deps.read).mock.calls[0]?.[0];
    expect(options?.box).toBe(BEACH);
    expect(options?.reach).toEqual([{ route: 'own_link', host: 'beach.whombat.app' }]);
    expect(get).toHaveBeenCalledWith(
      expect.objectContaining({
        allowCredentials: [{ id: 'cred-1', type: 'public-key' }],
        rpId: 'app.whombat.com',
      }),
      expect.anything(),
    );
    const joins = document.querySelector<HTMLAnchorElement>('[data-home-issue="joins"] a');
    const backup = document.querySelector<HTMLAnchorElement>('[data-home-issue="backup_late"] a');
    expect(joins?.getAttribute('href')).toBe(`/homebox/${BEACH}/people`);
    expect(backup?.getAttribute('href')).toBe(`/homebox/${BEACH}/settings?section=updates`);
    if (joins) fireEvent.click(joins);
    expect(onOpen).toHaveBeenCalledWith(BEACH, '/people');
    // Nothing in the summary is a button that acts on the house.
    expect(document.querySelectorAll('[data-home-issue] button')).toHaveLength(0);
  });

  it('drops what it showed when the home refuses the next check', async () => {
    let refuse = false;
    const read = reading((box) =>
      refuse
        ? { kind: 'refused', reason: 'passkey' }
        : {
            kind: 'summary',
            box,
            summary: { home: 'Linden', joins: 0, backupLate: false, devices: 2, paused: false },
          },
    );
    setup({ read }, true);
    fireEvent.click(screen.getByRole('button', { name: /Beach house/ }));
    await waitFor(() => expect(document.querySelectorAll('[data-home-issue]')).toHaveLength(1));
    refuse = true;
    fireEvent.click(screen.getByRole('button', { name: /Linden/ }));
    await waitFor(() =>
      expect(document.querySelector(`[data-home-issues-home="${BEACH}"]`)?.getAttribute('data-state')).toBe(
        'refused',
      ),
    );
    expect(document.querySelectorAll('[data-home-issue]')).toHaveLength(0);
  });

  it('offers an older home’s own pages instead, and asks it for no touch', async () => {
    const get = vi.fn();
    const read = vi.fn(
      async (): Promise<HomeInboxRead> => ({
        kind: 'unsupported',
        api: { major: 2, minor: 40 },
        whoMustUpdate: 'home_box',
      }),
    );
    const { onOpen } = setup({ read, platform: { get } }, true);
    fireEvent.click(screen.getByRole('button', { name: /Beach house/ }));
    const open = await screen.findByRole('link', { name: /Beach house/ });
    expect(open.getAttribute('href')).toBe(`/homebox/${BEACH}`);
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledWith(BEACH);
    expect(get).not.toHaveBeenCalled();
  });

  it('stops a check when the Inbox closes', async () => {
    let stopped: AbortSignal | undefined;
    const read = vi.fn(
      (options: ReadHomeInboxSummaryOptions) =>
        new Promise<HomeInboxRead>((resolve) => {
          stopped = options.signal;
          options.signal?.addEventListener('abort', () => resolve({ kind: 'cancelled' }));
        }),
    );
    const { view } = setup({ read }, true);
    fireEvent.click(screen.getByRole('button', { name: /Beach house/ }));
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(stopped?.aborted).toBe(false);
    view.unmount();
    expect(stopped?.aborted).toBe(true);
  });

  it('leaves out homes another overview shows, and shows nothing without a list or a passkey here', () => {
    const shown = setup({}, true, [LINDEN, BEACH]);
    expect(document.querySelector('[data-home-issues]')).toBeNull();
    shown.view.unmount();
    const none = setup({ list: () => null }, true);
    expect(document.querySelector('[data-home-issues]')).toBeNull();
    none.view.unmount();
    setup({ rpId: null }, true);
    expect(document.querySelector('[data-home-issues]')).toBeNull();
  });
});
