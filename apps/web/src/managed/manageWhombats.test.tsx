/**
 * Manage your Whombats (docs/app/decisions/account-home.md): one page for the Whombat Link boxes, an older
 * organization's Whombats and the ones this browser is let in to, with what each row offers.
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  fillWords,
  homeBoxAppWords,
  homeBoxHandleOf,
  type ManageHomeRow,
  type OwnHomeBox,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import type {
  ApplianceRegistry,
  ApplianceSummary,
  ControlApi,
  ControlSession,
  KnownAppliance,
  LinkAccount,
} from '@whombat/client/managed';
import { HOSTED_APP_RP_ID, passkeyEnrollChallengeBase64url } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OWN_HOME_BOXES_KEY } from '../features/homeBoxApp/stores';
import { MOBILE_TEXT } from '../features/mobile/copy';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import type { ManagedEnvironment } from './connect';
import { HomeFlow, HomeScreen } from './Home';
import type { EndpointKey } from './keys';
import type { WhombatReach } from './manageReach';

afterEach(cleanup);

const session: ControlSession = {
  account: { accountId: 'acc_mara', email: 'mara@burrowhq.example', name: 'Mara' },
  orgs: [{ orgId: 'org_burrowhq', name: 'Burrow HQ' }],
};
const now = Math.floor(Date.now() / 1000);
const noLink: LinkAccount = {
  plan: {
    state: 'none',
    trialEndsAt: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialAvailable: false,
    boxes: 0,
  },
  boxes: [],
};

const whombat = (
  device: string,
  name: string | null,
  state: ApplianceSummary['state'],
): ApplianceSummary => ({
  device,
  orgId: 'org_burrowhq',
  name,
  state,
  contentPeerId: `12D3KooW${'A'.repeat(44)}`,
  lastSeenAt: now,
  revocationsPending: 0,
});
const known = (device: string, over: Partial<KnownAppliance> = {}): KnownAppliance => ({
  device,
  orgId: 'org_burrowhq',
  name: null,
  peerId: `12D3KooW${'A'.repeat(44)}`,
  pinSource: 'claim',
  enrolled: true,
  kitPending: false,
  ...over,
});

const live = whombat('dev_new', 'New Whombat', 'claimed');
const old = whombat('dev_old', 'Burrow HQ', 'retired');
const never = whombat('dev_never', 'Old Whombat', 'retired');

function page(props: Partial<Parameters<typeof HomeScreen>[0]> = {}) {
  const handlers = {
    onOpen: vi.fn(),
    onRemove: vi.fn(async () => null),
    onAdd: vi.fn(),
    onRetry: vi.fn(),
    onAccount: vi.fn(),
    onPhone: vi.fn(),
    onSignOut: vi.fn(),
    onForget: vi.fn(),
  };
  render(<HomeScreen session={session} account={noLink} lastOpened={null} {...handlers} {...props} />);
  return handlers;
}

const forgetHere = new RegExp(`^${HOME_TEXT.device('browser').forget}`);
const rowOf = (device: string) => document.querySelector(`[data-whombat="${device}"]`) as HTMLElement;
const more = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  const button = screen.getByRole('button', { name: HOME_TEXT.more(name) });
  await user.click(button);
  return document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;
};

describe('a retired Whombat', () => {
  it('this browser remembers it: last, Retired, only Forget; one it never knew isn’t listed', async () => {
    const user = userEvent.setup({ delay: null });
    const { onForget } = page({
      hosted: [old, live, never],
      known: [known('dev_old', { name: 'Burrow HQ' }), known('dev_new')],
    });
    const rows = within(screen.getByRole('list', { name: HOME_TEXT.title(2) })).getAllByRole('listitem');
    expect(rows.map((r) => r.dataset.whombat)).toEqual(['dev_new', 'dev_old']);
    const retired = rowOf('dev_old');
    expect(retired.dataset.state).toBe('retired');
    expect(within(retired).getByText(HOME_TEXT.retired)).toBeTruthy();
    expect(within(retired).getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText('Old Whombat')).toBeNull();
    await user.click(within(retired).getByRole('button', { name: HOME_TEXT.forgetName('Burrow HQ') }));
    expect(onForget).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_old' }));
  });
});

describe('opening, and letting this browser in', () => {
  it('an older organization’s Whombat this browser isn’t let in to says so and offers to let it in', async () => {
    const user = userEvent.setup({ delay: null });
    const { onOpen } = page({ hosted: [live, whombat('dev_two', 'Studio', 'claimed')] });
    expect(within(rowOf('dev_new')).getByText(HOME_TEXT.device('browser').notLetIn)).toBeTruthy();
    await user.click(
      screen.getByRole('button', { name: HOME_TEXT.device('browser').letInName('New Whombat') }),
    );
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_new' }));
    expect(screen.queryByRole('button', { name: HOME_TEXT.openName('New Whombat') })).toBeNull();
  });

  it('an older organization’s one it is let in to opens through this site’s own way; Settings opens in the app', async () => {
    const user = userEvent.setup({ delay: null });
    const onOpenBox = vi.fn();
    const onPrepare = vi.fn();
    const { onOpen } = page({
      hosted: [live, whombat('dev_two', 'Studio', 'claimed')],
      known: [known('dev_new'), known('dev_two')],
      onOpenBox,
      onPrepare,
    });
    // That way checks it is still the Whombat the directory names, with the connection started on pointing at Open.
    const open = screen.getByRole('button', { name: HOME_TEXT.openName('New Whombat') });
    await user.hover(open);
    expect(onPrepare).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_new' }));
    await user.click(open);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_new' }));
    expect(onOpenBox).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: HOME_TEXT.settingsName('Studio') }));
    expect(onOpenBox).toHaveBeenLastCalledWith('dev_two', '/settings');
  });

  it('a Whombat it joined that no list has is there too, by the name it keeps, and opens in the app', async () => {
    const user = userEvent.setup({ delay: null });
    const onOpenBox = vi.fn();
    page({ known: [known('dev_joined', { name: 'Cabin' })], onOpenBox, hosted: [live] });
    expect(within(rowOf('dev_joined')).getByText('Cabin')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: HOME_TEXT.openName('Cabin') }));
    expect(onOpenBox).toHaveBeenCalledWith('dev_joined');
  });

  it('says Online only while its own connection is open', () => {
    const reach = vi.fn((): WhombatReach => ({ open: true, owner: false, burrow: 'bur_home' }));
    page({ hosted: [{ ...live, lastSeenAt: null }], known: [known('dev_new')], reach, onOpenBox: vi.fn() });
    expect(within(rowOf('dev_new')).getByText(HOME_TEXT.online)).toBeTruthy();
  });
});

describe('⋯ beside a Whombat', () => {
  const two = [live, whombat('dev_two', 'Studio', 'claimed')];

  it('its owner renames it and opens its purpose and colour; forgetting asks first', async () => {
    const user = userEvent.setup({ delay: null });
    const onOpenBox = vi.fn();
    const reach = (): WhombatReach => ({ open: true, owner: true, burrow: 'bur_home' });
    const { onForget } = page({
      hosted: two,
      known: [known('dev_new'), known('dev_two')],
      reach,
      onOpenBox,
      onRename: vi.fn(async () => null),
    });
    const menu = await more(user, 'New Whombat');
    expect(within(menu).getByRole('button', { name: HOME_TEXT.actions.rename })).toBeTruthy();
    await user.click(within(menu).getByRole('button', { name: HOME_TEXT.actions.look }));
    expect(onOpenBox).toHaveBeenCalledWith('dev_new', '/settings?tab=help');

    const again = await more(user, 'New Whombat');
    await user.click(within(again).getByRole('button', { name: forgetHere }));
    expect(onForget).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: HOME_TEXT.forgetIt }));
    expect(onForget).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_new' }));
  });

  it('someone who doesn’t own it: no purpose and colour', async () => {
    const user = userEvent.setup({ delay: null });
    const reach = (): WhombatReach => ({ open: true, owner: false, burrow: 'bur_home' });
    page({ hosted: two, known: [known('dev_new'), known('dev_two')], reach, onOpenBox: vi.fn() });
    const menu = await more(user, 'New Whombat');
    expect(within(menu).queryByRole('button', { name: HOME_TEXT.actions.look })).toBeNull();
    expect(within(menu).getByRole('button', { name: forgetHere })).toBeTruthy();
  });
});

describe('renaming in the row', () => {
  const unnamed = whombat('wb-3fkq-8mzt-2049', null, 'claimed');

  it('without a way to rename: no Rename', async () => {
    const user = userEvent.setup({ delay: null });
    page({ hosted: [unnamed, live], known: [known('dev_new')] });
    const menu = await more(user, 'New Whombat');
    expect(within(menu).queryByRole('button', { name: HOME_TEXT.actions.rename })).toBeNull();
  });

  it('its id until it has a name; the typed name trimmed; Esc leaves it as it was', async () => {
    const user = userEvent.setup({ delay: null });
    const onRename = vi.fn(async () => null);
    page({ hosted: [unnamed, live], onRename });
    await user.click(
      within(await more(user, 'wb-3fkq-8mzt-2049')).getByRole('button', { name: HOME_TEXT.actions.rename }),
    );
    const field = screen.getByRole('textbox', { name: HOME_TEXT.rename.labelFor('wb-3fkq-8mzt-2049') });
    expect(field).toBe(document.activeElement);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox')).toBeNull();

    await user.click(
      within(await more(user, 'wb-3fkq-8mzt-2049')).getByRole('button', { name: HOME_TEXT.actions.rename }),
    );
    await user.clear(screen.getByRole('textbox'));
    await user.click(screen.getByRole('button', { name: HOME_TEXT.rename.save }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(onRename).not.toHaveBeenCalled();
    await user.type(screen.getByRole('textbox'), '  Z13 office ');
    await user.click(screen.getByRole('button', { name: HOME_TEXT.rename.save }));
    expect(onRename).toHaveBeenCalledWith(
      expect.objectContaining({ device: 'wb-3fkq-8mzt-2049' }),
      'Z13 office',
    );
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps the field open with the refusal', async () => {
    const user = userEvent.setup({ delay: null });
    const onRename = vi.fn(async () => HOME_TEXT.rename.owners);
    page({ hosted: [unnamed, live], onRename });
    await user.click(
      within(await more(user, 'New Whombat')).getByRole('button', { name: HOME_TEXT.actions.rename }),
    );
    await user.type(screen.getByRole('textbox'), ' 2{Enter}');
    expect(onRename).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_new' }), 'New Whombat 2');
    expect(screen.getByRole('alert').textContent).toBe(HOME_TEXT.rename.owners);
    expect(screen.getByRole('textbox')).toBeTruthy();
  });
});

describe('around the list', () => {
  it('why the page opened, in a notice above it', () => {
    page({ hosted: [live], notice: 'Burrow HQ was retired.' });
    expect(screen.getByTestId('home-notice').textContent).toBe('Burrow HQ was retired.');
  });

  it('without an account: Sign in in the top bar, and no account line at the foot', async () => {
    const user = userEvent.setup({ delay: null });
    const { onAccount } = page({
      session: null,
      known: [known('dev_joined', { name: 'Cabin' })],
      hosted: [live],
    });
    await user.click(screen.getByRole('button', { name: HOME_TEXT.menu.signIn }));
    expect(onAccount).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: HOME_TEXT.account })).toBeNull();
  });

  it('adding one is one row below the list', async () => {
    const user = userEvent.setup({ delay: null });
    const { onAdd } = page({ hosted: [live, whombat('dev_two', 'Studio', 'claimed')] });
    await user.click(screen.getByRole('button', { name: new RegExp(`^${HOME_TEXT.add}`) }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });
});

describe('Whombat Home boxes', () => {
  const home = (box: string, name: string, over: Partial<ManageHomeRow> = {}): ManageHomeRow => ({
    box,
    name,
    state: 'ready',
    reachable: true,
    here: false,
    reach: 'whombat',
    dot: 'on',
    opens: true,
    line: 'Through New Whombat',
    label: name,
    via: 'dev_new',
    openIn: null,
    linkedBy: [{ device: 'dev_new', name: 'New Whombat' }],
    kept: false,
    ...over,
  });

  it('a section of their own after the Whombats; Open opens one, a join still waiting has no Open', async () => {
    const user = userEvent.setup({ delay: null });
    const onOpenHome = vi.fn();
    page({
      hosted: [live],
      onOpenBox: vi.fn(),
      onOpenHome,
      homes: [
        home('hbx_cabin', 'Cabin'),
        home('hbx_lake', 'Lake House', {
          state: 'waiting',
          reach: 'waiting',
          dot: null,
          opens: false,
          via: null,
        }),
      ],
    });
    const section = screen.getByRole('region', { name: homeBoxAppWords('en').menu.homes });
    expect(rowOf('dev_new').compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(section).getByRole('button', { name: HOME_TEXT.openName('Cabin') }));
    expect(onOpenHome).toHaveBeenCalledWith(expect.objectContaining({ box: 'hbx_cabin' }));
    expect(within(section).getByText('Lake House')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: HOME_TEXT.openName('Lake House') })).toBeNull();
  });

  it('⋯ Remove asks first, and says which Whombat couldn’t unlink it while that one is offline', async () => {
    const user = userEvent.setup({ delay: null });
    const onRemoveHome = vi.fn(async () => ['New Whombat']);
    const words = homeBoxAppWords('en').manage;
    page({
      hosted: [live],
      onRemoveHome,
      homes: [home('hbx_cabin', 'Cabin', { reach: 'unreachable', dot: 'off', opens: false, openIn: null })],
    });
    const section = screen.getByRole('region', { name: homeBoxAppWords('en').menu.homes });
    await user.click(within(section).getByRole('button', { name: fillWords(words.more, { home: 'Cabin' }) }));
    await user.click(within(section).getByRole('button', { name: words.remove }));
    expect(onRemoveHome).not.toHaveBeenCalled();
    const ask = within(section).getByRole('dialog');
    await user.click(within(ask).getByRole('button', { name: words.removeIt }));
    expect(onRemoveHome).toHaveBeenCalledWith(expect.objectContaining({ box: 'hbx_cabin' }));
    expect((await within(ask).findByRole('alert')).textContent).toContain('New Whombat');
  });

  it('none: no section', () => {
    page({ hosted: [live], homes: [] });
    expect(screen.queryByRole('region', { name: homeBoxAppWords('en').menu.homes })).toBeNull();
  });
});

describe('a Whombat Home without a Whombat', () => {
  const own = (patch: Partial<OwnHomeBox> = {}): OwnHomeBox => ({
    box: FAKE_HOME_BOX.key,
    fingerprint: FAKE_HOME_BOX.fingerprint,
    name: 'Linden Lane',
    handle: homeBoxHandleOf(FAKE_HOME_BOX.fingerprint),
    address: null,
    ownLink: true,
    host: FAKE_HOME_OWN_HOST,
    joined: '2026-12-09T10:00:00+01:00',
    ...patch,
  });
  const keep = (list: OwnHomeBox[]) =>
    window.localStorage.setItem(OWN_HOME_BOXES_KEY, JSON.stringify({ v: 1, boxes: list }));
  const kept = (): OwnHomeBox[] =>
    JSON.parse(window.localStorage.getItem(OWN_HOME_BOXES_KEY) ?? '{}').boxes ?? [];
  afterEach(() => window.localStorage.removeItem(OWN_HOME_BOXES_KEY));
  const homesTitle = homeBoxAppWords('en').menu.homes;
  const flow = (control: Partial<ControlApi> | undefined, onOpenHomePage = vi.fn()) => {
    render(
      <HomeFlow
        session={control ? session : null}
        {...(control && { control: control as ControlApi })}
        onAdd={vi.fn()}
        onAccount={vi.fn()}
        onPhone={vi.fn()}
        onSignOut={vi.fn()}
        onOpenHomePage={onOpenHomePage}
      />,
    );
    return onOpenHomePage;
  };

  it('no box yet: adding a Whombat, and a Whombat Home claimed with the phone app, with both apps', async () => {
    const user = userEvent.setup({ delay: null });
    const { onPhone } = page({ homes: [] });
    expect(screen.getByRole('heading', { name: HOME_TEXT.emptyTitle })).toBeTruthy();
    const section = screen.getByRole('region', { name: HOME_TEXT.addHome.label });
    // Explains Link-first code entry above, and phone-app fallback on Wi-Fi for an offline box.
    expect(section.textContent).toMatch(/Whombat Link/);
    expect(section.textContent).toMatch(/phone/);
    expect(section.textContent).toMatch(/Wi-Fi/);
    expect(within(section).getByText(HOME_TEXT.addHome.later)).toBeTruthy();
    const android = within(section).getByRole('link', { name: HOME_TEXT.addHome.android });
    expect(android.getAttribute('href')).toBe('/mobile');
    await user.click(android);
    expect(onPhone).toHaveBeenCalledTimes(1);
    expect(within(section).getByRole('link', { name: HOME_TEXT.addHome.iphone }).getAttribute('href')).toBe(
      MOBILE_TEXT.download.iphoneLink,
    );
    expect(screen.queryByRole('region', { name: homesTitle })).toBeNull();
  });

  it('only a Home box this browser joined: listed with Open to its own pages, both ways to add still there', async () => {
    const user = userEvent.setup({ delay: null });
    keep([own()]);
    const go = flow(undefined);
    const section = await screen.findByRole('region', { name: homesTitle });
    await user.click(within(section).getByRole('button', { name: HOME_TEXT.openName('Linden Lane') }));
    expect(go).toHaveBeenCalledWith(`/homebox/${encodeURIComponent(FAKE_HOME_BOX.key)}`);
    expect(screen.getByRole('heading', { name: HOME_TEXT.emptyTitle })).toBeTruthy();
    expect(screen.getByRole('region', { name: HOME_TEXT.addHome.label })).toBeTruthy();
  });

  it('a Home box in the account: a house of its kind that opens its own pages, listed once, its device noted', async () => {
    const user = userEvent.setup({ delay: null });
    keep([own()]);
    const homeBox: LinkAccount['boxes'][number] = {
      device: 'wb-linden',
      name: 'Linden Lane',
      state: 'on',
      since: now - 86_400,
      graceEndsAt: null,
      label: 'linden',
      host: FAKE_HOME_OWN_HOST,
      lastSeenAt: now,
      kind: 'homebox',
    };
    const go = flow({ linkAccount: async () => ({ ...noLink, boxes: [homeBox] }) });
    const open = await screen.findByRole('link', { name: HOME_TEXT.openName('Linden Lane') });
    const path = `/homebox/${encodeURIComponent(FAKE_HOME_BOX.key)}`;
    expect(open.getAttribute('href')).toBe(path);
    const row = rowOf('wb-linden');
    expect(row.dataset.kind).toBe('homebox');
    expect(row.querySelector('.lucide-house')).toBeTruthy();
    expect(row.textContent).toContain(HOME_TEXT.homeBox.kind);
    // Its Settings, look and Forget are the Home box's own; only Remove from Whombat Link is here.
    expect(screen.queryByRole('button', { name: HOME_TEXT.settingsName('Linden Lane') })).toBeNull();
    await user.click(open);
    expect(go).toHaveBeenCalledWith(path);
    // Not listed a second time under Your homes.
    expect(screen.queryByRole('region', { name: homesTitle })).toBeNull();
    // Found by its address: its device id is kept from now on.
    await waitFor(() => expect(kept()[0]?.device).toBe('wb-linden'));
  });

  it('one nothing reaches any more: Remove takes it off, and this browser forgets it', async () => {
    const user = userEvent.setup({ delay: null });
    const words = homeBoxAppWords('en').manage;
    keep([own({ ownLink: false, host: null })]);
    flow(undefined);
    const section = await screen.findByRole('region', { name: homesTitle });
    expect(within(section).queryByRole('button', { name: HOME_TEXT.openName('Linden Lane') })).toBeNull();
    await user.click(
      within(section).getByRole('button', { name: fillWords(words.more, { home: 'Linden Lane' }) }),
    );
    await user.click(within(section).getByRole('button', { name: words.remove }));
    await user.click(within(section).getByRole('button', { name: words.removeIt }));
    await waitFor(() => expect(screen.queryByRole('region', { name: homesTitle })).toBeNull());
    expect(kept()).toEqual([]);
  });

  it('an unclaimed Whombat Home with a claimUrl shows Claim and opens /add?claim=<device>', async () => {
    const user = userEvent.setup({ delay: null });
    const unclaimedHome: LinkAccount['boxes'][number] = {
      device: 'wb-home-unclaimed',
      name: null,
      state: 'on',
      since: now - 60,
      graceEndsAt: null,
      label: 'linden',
      host: FAKE_HOME_OWN_HOST,
      claimUrl: `https://${FAKE_HOME_OWN_HOST}/c/kxqmtr`,
      lastSeenAt: now,
      kind: 'homebox',
    };
    const go = flow({ linkAccount: async () => ({ ...noLink, boxes: [unclaimedHome] }) });
    const claimLink = await screen.findByRole('link', {
      name: `${HOME_TEXT.homeBox.claim} ${HOME_TEXT.homeBox.name}`,
    });
    expect(claimLink.getAttribute('href')).toBe('/add?claim=wb-home-unclaimed');
    await user.click(claimLink);
    expect(go).toHaveBeenCalledWith('/add?claim=wb-home-unclaimed');
  });

  it('shows Open all with your passkey when a claimed Whombat Home is still locked even if all Whombats are open', async () => {
    const prevPKC = window.PublicKeyCredential;
    (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential =
      function PublicKeyCredential() {};
    try {
      const regularBox: LinkAccount['boxes'][number] = {
        device: 'wb-home',
        name: 'Home',
        state: 'on',
        since: now - 86_400,
        graceEndsAt: null,
        label: 'home',
        host: 'home.whombat.app',
        lastSeenAt: now,
        kind: 'whombat',
      };
      const lockedHomeBox: LinkAccount['boxes'][number] = {
        device: 'wb-homebox',
        name: 'Whombat Home',
        state: 'on',
        since: now - 86_400,
        graceEndsAt: null,
        label: 'linden',
        host: FAKE_HOME_OWN_HOST,
        lastSeenAt: now,
        kind: 'homebox',
      };
      const enrolledWhombat = known('wb-home', {
        name: 'Home',
        enrolled: true,
        ownAddress: 'https://home.whombat.app/',
      });
      const registry = {
        list: () => [enrolledWhombat],
        get: (d: string) => (d === 'wb-home' ? enrolledWhombat : undefined),
        put: vi.fn(),
        remove: vi.fn(),
        lastUsed: () => null,
        setLastUsed: vi.fn(),
      } as unknown as ApplianceRegistry;
      const control = {
        linkAccount: async () => ({ ...noLink, boxes: [regularBox, lockedHomeBox] }),
        yourKey: async () => ({
          credentialId: 'cred_unified_1',
          ownerHandle: 'wo1:test',
          rpId: 'app.whombat.com',
          createdAt: '2026-12-10T10:00:00Z',
          appliancesCount: 2,
        }),
        passkeys: async () => [],
      } as unknown as ControlApi;
      const env = {
        connector: vi.fn(() => ({
          connect: () => new Promise(() => {}),
        })),
        control,
      } as unknown as ManagedEnvironment;
      const keyPair = {
        peerId: '12D3KooWBrowserTestKey111111111111111111111111111111',
      } as unknown as EndpointKey;

      const { unmount } = render(
        <HomeFlow
          session={session}
          control={control}
          env={env}
          keyPair={keyPair}
          registry={registry}
          onAdd={vi.fn()}
          onAccount={vi.fn()}
          onPhone={vi.fn()}
          onSignOut={vi.fn()}
          onOpenHomePage={vi.fn()}
        />,
      );
      expect(await screen.findByTestId('home-open-all-passkey')).toBeTruthy();
      unmount();

      // Once that Home box is unlocked in this browser, the passkey bar disappears.
      keep([own({ device: 'wb-homebox', host: FAKE_HOME_OWN_HOST })]);
      const { unmount: unmount2 } = render(
        <HomeFlow
          session={session}
          control={control}
          env={env}
          keyPair={keyPair}
          registry={registry}
          onAdd={vi.fn()}
          onAccount={vi.fn()}
          onPhone={vi.fn()}
          onSignOut={vi.fn()}
          onOpenHomePage={vi.fn()}
        />,
      );
      await screen.findByRole('link', { name: HOME_TEXT.openName('Whombat Home') });
      expect(screen.queryByTestId('home-open-all-passkey')).toBeNull();
      unmount2();

      // An unclaimed Home box (with claimUrl) does not trigger the passkey bar.
      window.localStorage.removeItem(OWN_HOME_BOXES_KEY);
      const unclaimedControl = {
        ...control,
        linkAccount: async () => ({
          ...noLink,
          boxes: [regularBox, { ...lockedHomeBox, claimUrl: `https://${FAKE_HOME_OWN_HOST}/c/kxqmtr` }],
        }),
      } as unknown as ControlApi;
      render(
        <HomeFlow
          session={session}
          control={unclaimedControl}
          env={{ ...env, control: unclaimedControl }}
          keyPair={keyPair}
          registry={registry}
          onAdd={vi.fn()}
          onAccount={vi.fn()}
          onPhone={vi.fn()}
          onSignOut={vi.fn()}
          onOpenHomePage={vi.fn()}
        />,
      );
      await screen.findByRole('link', { name: `${HOME_TEXT.homeBox.claim} Whombat Home` });
      expect(screen.queryByTestId('home-open-all-passkey')).toBeNull();
    } finally {
      (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential = prevPKC;
    }
  });

  it('pre-prepares discoverable app.whombat.com options without allowCredentials so password managers intercept on click', async () => {
    const user = userEvent.setup({ delay: null });
    const prevPKC = (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential;
    const prevCreds = navigator.credentials;
    (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential =
      function PublicKeyCredential() {};
    const getSpy = vi.fn(async (_opts?: CredentialRequestOptions) => {
      const err = new Error('User cancelled');
      err.name = 'NotAllowedError';
      throw err;
    });
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { get: getSpy },
    });
    try {
      const endpoint = '12D3KooWBrowserTestKey111111111111111111111111111111';
      let seq = 0;
      const personalPasskeyOptions = vi.fn(
        async (ep: string, rpId?: string, allowCredentialIds?: readonly string[]) => {
          seq += 1;
          const nonce = `${String(seq).padStart(64, '0')}`;
          return {
            challengeId: `wac_test_${seq}`,
            nonce,
            options: {
              rpId: rpId ?? HOSTED_APP_RP_ID,
              challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint: ep }),
              timeout: 60_000,
              userVerification: 'required' as const,
              ...(allowCredentialIds?.length
                ? { allowCredentials: allowCredentialIds.map((id) => ({ id, type: 'public-key' as const })) }
                : {}),
            },
          };
        },
      );
      const lockedBox: LinkAccount['boxes'][number] = {
        device: 'wb-home',
        name: 'Home',
        state: 'on',
        since: now - 86_400,
        graceEndsAt: null,
        label: 'home',
        host: 'home.whombat.app',
        lastSeenAt: now,
        kind: 'whombat',
      };
      const registry = {
        list: () => [],
        get: () => undefined,
        put: vi.fn(),
        remove: vi.fn(),
        lastUsed: () => null,
        setLastUsed: vi.fn(),
      } as unknown as ApplianceRegistry;
      const control = {
        linkAccount: async () => ({ ...noLink, boxes: [lockedBox] }),
        yourKey: async () => ({
          credentialId: 'cred_unified_1',
          ownerHandle: 'wo1:test',
          rpId: HOSTED_APP_RP_ID,
          createdAt: '2026-12-10T10:00:00Z',
          appliancesCount: 1,
        }),
        passkeys: async () => [],
        personalPasskeyOptions,
        personalPasskeyVerify: vi.fn(),
      } as unknown as ControlApi;
      const env = {
        connector: vi.fn(() => ({ connect: () => new Promise(() => {}) })),
        control,
      } as unknown as ManagedEnvironment;
      const keyPair = { peerId: endpoint } as unknown as EndpointKey;

      render(
        <HomeFlow
          session={session}
          control={control}
          env={env}
          keyPair={keyPair}
          registry={registry}
          onAdd={vi.fn()}
          onAccount={vi.fn()}
          onPhone={vi.fn()}
          onSignOut={vi.fn()}
          onOpenHomePage={vi.fn()}
        />,
      );

      const bar = await screen.findByTestId('home-open-all-passkey');
      // Options are pre-prepared on mount for `app.whombat.com` with NO allowCredentialIds filter.
      await waitFor(() => expect(personalPasskeyOptions).toHaveBeenCalledTimes(1));
      expect(personalPasskeyOptions).toHaveBeenCalledWith(endpoint, HOSTED_APP_RP_ID, undefined);

      // Clicking "Open all with your passkey" consumes the pre-prepared options immediately (no extra fetch before get).
      const btn = within(bar).getByRole('button');
      await user.click(btn);
      await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1));
      const publicKey = getSpy.mock.calls[0]?.[0]?.publicKey;
      expect(publicKey?.rpId).toBe(HOSTED_APP_RP_ID);
      expect(publicKey?.allowCredentials ?? []).toEqual([]);

      // After cancelling, fresh discoverable options are re-prepared in the background for the next click.
      await waitFor(() => expect(personalPasskeyOptions).toHaveBeenCalledTimes(2));
      expect(personalPasskeyOptions).toHaveBeenNthCalledWith(2, endpoint, HOSTED_APP_RP_ID, undefined);
    } finally {
      (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential = prevPKC;
      Object.defineProperty(navigator, 'credentials', { configurable: true, value: prevCreds });
    }
  });
});
