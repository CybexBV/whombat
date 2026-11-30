/**
 * Who sees which channel, and admins (docs/app/decisions/members-channels.md), against the fixture world: the rooms
 * under Chat for the owner, a member and an admin, Settings → People's invitation with its role and channels, and a
 * channel's settings with its people.
 */
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { burrow } from '@whombat/fixtures';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { type ChannelsFixtureKind, GENERAL_ID, MONEY_ID, OPS_ID } from '../../app/channelsFixtures';
import { Providers } from '../../app/providers';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { PeoplePage } from '../settings/PeoplePage';

/** Settings → People on its own, in the app's providers (fixture mode has no box to offer the page in Settings). */
function renderPeople(kind: ChannelsFixtureKind) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <PeoplePage burrow={burrow.slug} /> }),
    history: createMemoryHistory({ initialEntries: ['/settings?tab=people'] }),
    notFoundMode: 'root',
  });
  return render(
    <Providers services={fixtureServices({ channels: kind })}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const rooms = async () => {
  const side = await screen.findByRole('complementary', { name: 'Sidebar' });
  await waitFor(() => expect(side.querySelector('[data-channels]')).not.toBeNull());
  return side.querySelector('[data-channels]') as HTMLElement;
};
const roomIds = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-channel]')].map((r) => r.getAttribute('data-channel'));

describe('the rooms under Chat', () => {
  it('keeps Chat for the owner with Private, every channel and its signs, and New channel under it', async () => {
    renderApp('/chat', fixtureServices({ channels: 'owner' }));
    const el = await rooms();
    expect(roomIds(el)).toEqual(['private', GENERAL_ID, 'cnv_ch-launch', MONEY_ID, OPS_ID]);
    const side = await screen.findByRole('complementary', { name: 'Sidebar' });
    expect(within(side).getByRole('link', { name: /^Chat/ })).toBeTruthy();
    const ops = el.querySelector(`[data-channel="${OPS_ID}"]`) as HTMLElement;
    expect(ops.querySelector('[data-channel-mentions]')?.textContent).toBe('@1');
    expect(ops.querySelector('[data-channel-working]')).not.toBeNull();
    expect(ops.querySelector('[data-channel-picked]')).not.toBeNull();
    expect(ops.getAttribute('aria-label')).toMatch(/# ops.*mentioned you once.*is working/);
    expect(el.querySelector(`[data-channel="${GENERAL_ID}"] [data-channel-picked]`)).toBeNull();
    expect(el.querySelector('[data-new-channel-row]')).not.toBeNull();
    // Private is open: it is the current page, not Chat's own row.
    expect(el.querySelector('[data-channel="private"]')?.getAttribute('aria-current')).toBe('page');
  });

  it('gives a member Chat with only their channels, no Private, locks or New channel', async () => {
    renderApp(`/channels/${GENERAL_ID}`, fixtureServices({ channels: 'member' }));
    const el = await rooms();
    expect(roomIds(el)).toEqual([GENERAL_ID, 'cnv_ch-launch', OPS_ID]);
    expect(el.querySelector('[data-channel-picked]')).toBeNull();
    expect(el.querySelector('[data-new-channel-row]')).toBeNull();
  });

  it('gives an admin every channel with its lock and New channel, without Private', async () => {
    renderApp(`/channels/${GENERAL_ID}`, fixtureServices({ channels: 'admin' }));
    const el = await rooms();
    expect(roomIds(el)).toEqual([GENERAL_ID, 'cnv_ch-launch', MONEY_ID, OPS_ID]);
    expect(el.querySelector(`[data-channel="${MONEY_ID}"] [data-channel-picked]`)).not.toBeNull();
    expect(el.querySelector('[data-new-channel-row]')).not.toBeNull();
  });
});

describe('Settings → People with roles and channels', () => {
  it('lets the owner pick a role and the channels; open channels and an admin’s are fixed', async () => {
    renderPeople('owner');
    const list = await screen.findByText('# ops', {}, { timeout: 5000 });
    const checklist = list.closest('[data-channel-checklist]') as HTMLElement;
    const box = (id: string) =>
      checklist.querySelector(`[data-check-channel="${id}"] input`) as HTMLInputElement;
    expect(box(GENERAL_ID)).toMatchObject({ checked: true, disabled: true });
    expect(box(OPS_ID)).toMatchObject({ checked: false, disabled: false });
    await userEvent.click(screen.getByRole('radio', { name: /^Admin/ }));
    expect(box(OPS_ID)).toMatchObject({ checked: true, disabled: true });
    // Sam is a member with channels to pick; Inès is an admin.
    const sam = document.querySelector('[data-member="prn_sam-rivera"]') as HTMLElement;
    expect(sam.querySelector('[data-member-channels]')).not.toBeNull();
    expect((sam.querySelector('[data-member-role]') as HTMLSelectElement).value).toBe('member');
    const ines = document.querySelector('[data-member="prn_ines-laurent"]') as HTMLElement;
    expect(ines.querySelector('[data-member-channels]')).toBeNull();
    expect((ines.querySelector('[data-member-role]') as HTMLSelectElement).value).toBe('admin');
  });

  it('lets an admin invite members who talk or ask and pick a member’s channels, nothing more', async () => {
    renderPeople('admin');
    await screen.findByText('# ops', {}, { timeout: 5000 });
    expect(screen.queryByRole('radio', { name: /^Admin/ })).toBeNull();
    const access = [...document.querySelectorAll('[data-access]')].map((e) => e.getAttribute('data-access'));
    expect(access).toEqual(['talk', 'ask']);
    expect(document.querySelector('[data-member-remove]')).toBeNull();
    expect(document.querySelector('[data-member-role]')).toBeNull();
    expect(document.querySelector('[data-member-access]')).toBeNull();
    const sam = document.querySelector('[data-member="prn_sam-rivera"]') as HTMLElement;
    expect(sam.querySelector('[data-member-channels]')).not.toBeNull();
  });
});

describe('a channel’s settings say who sees it', () => {
  it('shows the picked people with switches, the owner and admins always', async () => {
    renderApp(`/channels/${OPS_ID}`, fixtureServices({ channels: 'owner' }));
    const head = await screen.findByRole('button', { name: 'Who sees #ops' }, { timeout: 5000 });
    expect(document.querySelector('[data-channel-who="picked"]')).not.toBeNull();
    await userEvent.click(head);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: /^People you pick/ })).toMatchObject({ checked: true });
    expect(within(dialog).getByRole('switch', { name: 'Sam sees #ops' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    const ines = dialog.querySelector('[data-person="prn_ines-laurent"]') as HTMLElement;
    expect(ines.querySelector('[role="switch"]')).toBeNull();
    // Open to everyone: every member's switch gives way to “Everyone”.
    await userEvent.click(within(dialog).getByRole('radio', { name: /^Everyone/ }));
    expect(within(dialog).queryByRole('switch', { name: 'Sam sees #ops' })).toBeNull();
  });
});
