/**
 * Manage your Whombats (docs/app/decisions/account-home.md): one page for the Whombat Link boxes, an older
 * organization's Whombats and the ones this browser is let in to, with what each row offers.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxAppWords, type ManageHomeRow } from '@whombat/client/home-box-app';
import type { ApplianceSummary, ControlSession, KnownAppliance, LinkAccount } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import { HomeScreen } from './Home';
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
    const reach = vi.fn((): WhombatReach => ({ open: true, owner: false, burrow: 'bur_home', homes: null }));
    page({ hosted: [{ ...live, lastSeenAt: null }], known: [known('dev_new')], reach, onOpenBox: vi.fn() });
    expect(within(rowOf('dev_new')).getByText(HOME_TEXT.online)).toBeTruthy();
  });
});

describe('⋯ beside a Whombat', () => {
  const two = [live, whombat('dev_two', 'Studio', 'claimed')];

  it('its owner renames it and opens its purpose and colour; forgetting asks first', async () => {
    const user = userEvent.setup({ delay: null });
    const onOpenBox = vi.fn();
    const reach = (): WhombatReach => ({ open: true, owner: true, burrow: 'bur_home', homes: null });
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
    const reach = (): WhombatReach => ({ open: true, owner: false, burrow: 'bur_home', homes: null });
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
    openIn: 'dev_new',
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
          openIn: null,
        }),
      ],
    });
    const section = screen.getByRole('region', { name: homeBoxAppWords('en').menu.homes });
    expect(rowOf('dev_new').compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(section).getByRole('button', { name: HOME_TEXT.openName('Cabin') }));
    expect(onOpenHome).toHaveBeenCalledWith(expect.objectContaining({ box: 'hbx_cabin', openIn: 'dev_new' }));
    expect(within(section).getByText('Lake House')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: HOME_TEXT.openName('Lake House') })).toBeNull();
  });

  it('none: no section', () => {
    page({ hosted: [live], homes: [] });
    expect(screen.queryByRole('region', { name: homeBoxAppWords('en').menu.homes })).toBeNull();
  });
});
