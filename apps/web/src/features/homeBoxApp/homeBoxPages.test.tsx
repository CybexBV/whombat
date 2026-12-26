/**
 * A shared Home box's People page, its owner's Control switch, update channel and remote help, Add a box and a Whombat's Whombat Home links (docs/decisions/home.md), against the
 * fixture world's made-up Home box (`@whombat/client/home-box-app/fake`), seen by its owner or a member. Words come from
 * the shared tree, so rewording doesn't mean editing these.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxChannelChoice, homeSetupWords } from '@whombat/client/home-box';
import { FAKE_RECOVERY_CODE } from '@whombat/client/home-box/fake';
import type { HomeConnection } from '@whombat/client/home-box-app';
import { homeBoxAppWords, homeRecoveryWords, readHomeInviteLink } from '@whombat/client/home-box-app';
import { FAKE_HOME_KEYS, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { remoteHelpText, remoteHelpWords } from '@whombat/client/managed';
import { type ReactNode, useMemo } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import * as download from '../../lib/saveBlob';
import { HomeBoxProvider, useHomeBoxEntries, useHomeHub } from './context';
import { HomeBoxSettingsPage } from './HomeBoxSettingsPage';
import { HomePeoplePage } from './HomePeoplePage';

const W = homeBoxAppWords('en');

function services(as: 'owner' | 'admin' | 'member'): AppServices {
  return createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

function renderIn(app: AppServices, ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  return render(
    <Providers services={app}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

type Session = NonNullable<ReturnType<HomeConnection['session']>>;

// Session identity changes on reconnect. A test spy must preserve it across reads just as the real connection does.
function withSession(wrap: (session: Session) => Session) {
  const wrappers = new WeakMap<Session, Session>();
  return (connection: HomeConnection): HomeConnection => ({
    ...connection,
    session() {
      const current = connection.session();
      if (!current) return null;
      const existing = wrappers.get(current);
      if (existing) return existing;
      const session = wrap(current);
      wrappers.set(current, session);
      return session;
    },
  });
}

/** The made-up Home box open, as its pages are inside the Home box's frame (`seen` changes what its session answers). */
function InHomeBox({
  children,
  seen,
}: {
  children: ReactNode;
  seen?: (connection: HomeConnection) => HomeConnection;
}) {
  const hub = useHomeHub();
  const entry = useHomeBoxEntries(hub)[0];
  const found = hub && entry ? hub.connection(entry.box) : null;
  const connection = useMemo(() => (found && seen ? seen(found) : found), [found, seen]);
  const client = useHomeBoxQueryClient(entry?.box ?? '');
  if (!hub || !entry || !connection) return null;
  return (
    <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={client}>
      {children}
    </HomeBoxProvider>
  );
}

async function openSetting(section: string) {
  const link = await waitFor(() => {
    const row = document.querySelector<HTMLElement>(`[data-setting="${section}"]`);
    if (!row) throw new Error(`missing ${section}`);
    return row;
  });
  await userEvent.setup().click(link);
}

const all = (selector: string) => document.querySelectorAll(selector);

describe('People on a shared Home box', () => {
  it('lets a member edit their own photo from You without sharing location', async () => {
    const user = userEvent.setup();
    renderIn(
      services('member'),
      <InHomeBox>
        <HomePeoplePage />
      </InHomeBox>,
    );
    const button = await screen.findByRole('button', { name: 'Add photo' });
    expect(button.closest('[data-home-you]')).toBeTruthy();
    await user.click(button);
    expect(screen.getByLabelText('Choose a photo')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
  });
  it('lets the owner decide, and a join said yes to joins everyone', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomePeoplePage />
      </InHomeBox>,
    );
    const joins = await waitFor(() => {
      const found = document.querySelector('[data-home-joins]');
      if (!found) throw new Error('no joins yet');
      return found as HTMLElement;
    });
    // The owner gives roles, removes people and makes invites; their own browser can't be removed here.
    expect(all('[data-home-role-select]').length).toBeGreaterThan(0);
    expect(all('[data-home-person-remove]').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-home-invites]')).toBeTruthy();
    expect(document.querySelector('[data-home-this-one]')).toBeTruthy();
    // The owner can't leave: there is always one.
    expect(screen.queryByRole('button', { name: W.people.leave })).toBeNull();

    // A role changes from its menu, and a Whombat's jobs unfold under it.
    const admin = document.querySelector('[data-home-person][data-home-role="admin"]') as HTMLElement;
    const person = admin.getAttribute('data-home-person');
    await user.selectOptions(within(admin).getByRole('combobox'), 'member');
    await waitFor(() =>
      expect(document.querySelector(`[data-home-person="${person}"]`)?.getAttribute('data-home-role')).toBe(
        'member',
      ),
    );
    const unfold = document.querySelector('[data-home-jobs-toggle]') as HTMLElement;
    await user.click(unfold);
    expect(unfold.getAttribute('aria-expanded')).toBe('true');
    expect(
      within(document.querySelector('[data-home-jobs]') as HTMLElement).getAllByRole('switch'),
    ).toHaveLength(4);

    const people = all('[data-home-person]').length;
    const join = joins.querySelector('[data-home-join]') as HTMLElement;
    expect(within(join).getByText(/OVY6U 23KBC 4NJRO/)).toBeTruthy();
    await user.click(within(join).getByRole('button', { name: W.people.approveMember }));
    await waitFor(() => expect(all('[data-home-person]').length).toBe(people + 1));
    expect(document.querySelector('[data-home-joins]')).toBeNull();
  });

  it('lists the phone the owner’s passkey signed in under that passkey, with its own Remove', async () => {
    const passkey = 'hw_marapasskeyaaaaa';
    const phone = 'hw_maraphoneaaaaaaa';
    // The Home box says the passkey let a phone in (`via`), as Home API 2.5 does.
    const withPhone = withSession((session) => ({
      ...session,
      call: (async (name: string, input: never) => {
        const out = await session.call(name as never, input);
        if (name !== 'me') return out;
        const me = out as { ways: unknown[] };
        const device = {
          way: phone,
          kind: 'phone',
          name: 'Pixel',
          key: FAKE_HOME_KEYS.maraWhombat,
          since: '2026-12-09T11:00:00+01:00',
          lastSeen: null,
          jobs: [],
          thisOne: false,
          via: passkey,
        };
        return { ...me, ways: [...me.ways, device] };
      }) as typeof session.call,
    }));
    renderIn(
      services('owner'),
      <InHomeBox seen={withPhone}>
        <HomePeoplePage />
      </InHomeBox>,
    );
    const devices = await waitFor(() => {
      const found = document.querySelector(`[data-home-way-devices="${passkey}"]`);
      if (!found) throw new Error('no devices yet');
      return found as HTMLElement;
    });
    const row = devices.querySelector(`[data-home-way="${phone}"]`) as HTMLElement;
    expect(row.hasAttribute('data-home-way-under')).toBe(true);
    expect(row.querySelector('[data-home-way-remove]')).toBeTruthy();
    // Listed once, under its passkey, and the passkey says how many it signed in.
    expect(all(`[data-home-way="${phone}"]`).length).toBe(1);
    const own = document.querySelector(`[data-home-way="${passkey}"]`) as HTMLElement;
    expect(own.textContent).toContain(W.people.signedIn(1, { count: 1 }));
  });

  it('shows a member names and roles only, with nothing to decide', async () => {
    renderIn(
      services('member'),
      <InHomeBox>
        <HomePeoplePage />
      </InHomeBox>,
    );
    expect(await screen.findByText(W.people.othersHidden)).toBeTruthy();
    expect(all('[data-home-person]').length).toBe(3);
    expect(all('[data-home-role-select]').length).toBe(0);
    expect(all('[data-home-jobs-toggle]').length).toBe(0);
    expect(all('[data-home-person-remove]').length).toBe(0);
    expect(document.querySelector('[data-home-joins]')).toBeNull();
    expect(document.querySelector('[data-home-invites]')).toBeNull();
    expect(screen.getByRole('button', { name: W.people.leave })).toBeTruthy();
  });
});

describe('Control on a shared Home box', () => {
  const controlRow = () => document.querySelector('[data-home-box-row="control"]') as HTMLElement | null;

  it('lets its owner pause all control in its own Settings', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await openSetting('control');
    const row = await waitFor(() => {
      const found = controlRow();
      if (!found) throw new Error('no Control row yet');
      return found;
    });
    const sw = within(row).getByRole('switch');
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    await user.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
  });

  it('gives a member no Control switch', async () => {
    renderIn(
      services('member'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    // Once the Home box has said the role, a member's settings are drawn: no Control row among them.
    await waitFor(() => expect(document.querySelector('[data-setting="web"]')).toBeTruthy());
    expect(document.querySelector('[data-setting="control"]')).toBeNull();
    await openSetting('details');
    expect(controlRow()).toBeNull();
  });
});

describe('Backups on the open Home box', () => {
  const w = homeRecoveryWords('en');
  const b = homeSetupWords('en').backups;
  const button = (name: string) => screen.findByRole('button', { name });
  const settings = () => {
    const calls = vi.fn();
    const seen = withSession((session) => ({
      ...session,
      call(name, input) {
        if (name.startsWith('backup')) calls(name, input);
        return session.call(name, input);
      },
    }));
    renderIn(
      services('owner'),
      <InHomeBox seen={seen}>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    return calls;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('exports only the encrypted file and asks before restoring the selected archive with it', async () => {
    const user = userEvent.setup();
    const saved = vi.spyOn(download, 'saveBlob').mockImplementation(() => {});
    const get = vi.fn(async ({ publicKey }: CredentialRequestOptions) => ({
      rawId: publicKey?.allowCredentials?.[0]?.id,
      getClientExtensionResults: () => ({ prf: { results: { first: new Uint8Array(32).fill(7).buffer } } }),
    }));
    vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
    vi.stubGlobal('navigator', Object.create(navigator, { credentials: { value: { get } } }));
    const calls = settings();
    await openSetting('updates');
    await user.click(await button(w.save));
    const field = screen.getByLabelText(b.recoveryCode) as HTMLInputElement;
    expect(field.type).toBe('password');
    await user.type(field, FAKE_RECOVERY_CODE.toLowerCase());
    await user.click(await button(w.check));
    await user.click(await button(w.lock));
    await user.click(await button(w.export));
    expect(calls.mock.calls).toEqual([
      ['backup.verification', {}],
      ['backup.recovery.check', { recoveryCode: FAKE_RECOVERY_CODE }],
    ]);
    const [blob, name] = saved.mock.calls[0] ?? [];
    if (!blob || !name) throw new Error('missing encrypted file');
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(blob);
    });
    expect(name).toMatch(/\.json$/);
    expect(text).not.toContain(FAKE_RECOVERY_CODE);
    expect(JSON.stringify(localStorage)).not.toContain(FAKE_RECOVERY_CODE);
    await user.click(await button(b.restore));
    const list = within(await screen.findByRole('dialog'));
    await user.click(list.getAllByRole('button')[0] as HTMLElement);
    const file = Object.assign(new File([text], name, { type: 'application/json' }), {
      text: async () => text,
    });
    await user.upload(screen.getByLabelText(w.pick), file);
    await user.click(await button(w.unlock));
    const confirm = await button(b.restoreSubmit);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1]?.[0].publicKey).toMatchObject({
      userVerification: 'required',
      rpId: 'app.whombat.com',
    });
    expect(calls.mock.calls[2]).toEqual(['backup.list', {}]);
    expect(calls).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('checkbox')).toBeNull();
    await user.click(confirm);
    expect(calls.mock.calls[3]).toEqual([
      'backup.restore',
      { name: expect.stringMatching(/^home-/), recoveryCode: FAKE_RECOVERY_CODE },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('restores by code without WebAuthn, and a cancelled review sends no code', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('PublicKeyCredential', undefined);
    const calls = settings();
    await openSetting('updates');
    const review = async () => {
      await user.click(await button(b.restore));
      const list = within(await screen.findByRole('dialog'));
      await user.click(list.getAllByRole('button')[0] as HTMLElement);
      expect(screen.queryByRole('button', { name: w.pick })).toBeNull();
      await user.type(screen.getByLabelText(b.recoveryCode), FAKE_RECOVERY_CODE);
      await user.click(await button(w.review));
    };
    await review();
    await user.click(await button(b.cancel));
    expect(calls.mock.calls).toEqual([
      ['backup.verification', {}],
      ['backup.list', {}],
    ]);
    await review();
    await user.click(await button(b.restoreSubmit));
    expect(calls.mock.calls.map(([call]) => call)).toEqual([
      'backup.verification',
      'backup.list',
      'backup.list',
      'backup.restore',
    ]);
  });
});

describe('Its own Link on a shared Home box', () => {
  const ownLinkRow = () => document.querySelector('[data-home-box-row="own-link"]') as HTMLElement | null;

  it('lets its owner switch it on, shows its address, and puts that address in a new invite', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomeBoxSettingsPage />
        <HomePeoplePage />
      </InHomeBox>,
    );
    await openSetting('connections');
    const row = await waitFor(() => {
      const found = ownLinkRow();
      if (!found) throw new Error('no own Link row yet');
      return found;
    });
    const sw = within(row).getByRole('switch');
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
    expect(row.querySelector('[data-home-own-link-state]')).toBeNull();
    await user.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    await waitFor(() =>
      expect(row.querySelector('[data-home-own-link-state]')?.textContent).toContain(FAKE_HOME_OWN_HOST),
    );

    // An invite made now works from anywhere: its link carries the Home box's own address.
    await user.click(document.querySelector('[data-home-invite-make]') as HTMLElement);
    const d = await screen.findByRole('dialog');
    await user.click(within(d).getByRole('button', { name: W.people.makeSubmit }));
    const link = await waitFor(() => {
      const found = d.querySelector('[data-home-invite-link]')?.textContent;
      if (!found) throw new Error('no link yet');
      return found;
    });
    expect(readHomeInviteLink(link)?.host).toBe(FAKE_HOME_OWN_HOST);
  });

  it('gives a member no own Link switch', async () => {
    renderIn(
      services('member'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await waitFor(() => expect(document.querySelector('[data-setting="web"]')).toBeTruthy());
    expect(document.querySelector('[data-setting="connections"]')).toBeNull();
    await openSetting('details');
    expect(ownLinkRow()).toBeNull();
  });
});

describe('Updates on a shared Home box', () => {
  const C = homeBoxChannelChoice({ locale: 'en' });
  const updatesRow = () => document.querySelector('[data-home-box-row="updates"]') as HTMLElement | null;
  const row = () =>
    waitFor(() => {
      const found = updatesRow();
      if (!found) throw new Error('no Updates row yet');
      return found;
    });

  it('lets its owner choose Production or Beta, and says moving to Production never goes back', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await openSetting('updates');
    const updates = await row();
    const group = within(updates).getByRole('radiogroup', { name: C.label });
    const production = within(group).getByRole('radio', { name: 'Production' });
    const beta = within(group).getByRole('radio', { name: 'Beta' });
    expect((production as HTMLInputElement).checked).toBe(true);
    expect(updates.querySelector('[data-home-channel-note]')?.textContent).toBe(C.note);
    await user.click(beta);
    await waitFor(() => expect((beta as HTMLInputElement).checked).toBe(true));
    expect(await screen.findByText(C.switched('beta'))).toBeTruthy();
  });

  it('shows an admin which channel, with nothing to choose', async () => {
    renderIn(
      services('admin'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await openSetting('updates');
    const updates = await row();
    expect(within(updates).queryByRole('radiogroup')).toBeNull();
    expect(updates.textContent).toContain('Production updates.');
  });
});

describe('Remote help on a shared Home box', () => {
  const RH = remoteHelpWords('en');
  const home = remoteHelpText('en').home;
  const section = () => document.querySelector('[data-remote-help]') as HTMLElement | null;

  it('asks its owner to turn on its own Link first, then turns on after the dialog', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await openSetting('help');
    const linkOff = await waitFor(() => {
      const found = document.querySelector('[data-remote-help-link-off]');
      if (!found) throw new Error('no remote help yet');
      return found as HTMLElement;
    });
    expect(linkOff.textContent).toContain(home.intro);
    expect(linkOff.textContent).toContain(home.linkOff);
    expect(screen.queryByRole('button', { name: RH.turnOn })).toBeNull();

    // With its own Link on, support can reach it: the choices and Turn on.
    await user.click(screen.getByRole('link', { name: 'Link & accounts' }));
    const own = document.querySelector('[data-home-box-row="own-link"]') as HTMLElement;
    await user.click(within(own).getByRole('switch'));
    await waitFor(() => expect(within(own).getByRole('switch').getAttribute('aria-checked')).toBe('true'));
    await user.click(screen.getByRole('link', { name: 'All settings' }));
    await openSetting('help');
    const turnOn = await screen.findByRole('button', { name: RH.turnOn });
    expect(document.querySelector('[data-remote-help-link-off]')).toBeNull();
    // Mara has no passkey on the made-up Home box: she confirms in the dialog.
    await user.click(turnOn);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: RH.confirm.turnOn }));
    await waitFor(() => expect(section()?.getAttribute('data-remote-help')).toBe('on'));
    expect(document.querySelector('[data-help-code]')?.textContent).toBeTruthy();
  });

  it('is the owner’s alone', async () => {
    renderIn(
      services('admin'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await waitFor(() => expect(document.querySelector('[data-setting="web"]')).toBeTruthy());
    expect(document.querySelector('[data-setting="help"]')).toBeNull();
    await openSetting('details');
    expect(section()).toBeNull();
  });
});
