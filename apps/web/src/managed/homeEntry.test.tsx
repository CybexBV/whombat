/**
 * Whombat Home's own pages on the web (docs/decisions/product-apps.md): its front door picks the page, the welcome asks
 * for a sign-in link back to Home, an invite opens Home's join page with the invite in the fragment, and a code is
 * added on the account's adding page, which comes back to Home.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import {
  ControlError,
  PasskeyCancelled,
  PasskeyError,
  PersonalPasskeyListMissing,
  PersonalPasskeyUnusable,
  passkeyErrorText,
} from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { homeWelcomeFrom } from '../features/homeBoxApp/homeOnlyPath';
import { OWN_HOME_BOXES_KEY } from '../features/homeBoxApp/ownHomesPeek';
import { COPY } from '../i18n/managed';
import type { ManagedEnvironment } from './connect';
import { HomeEntry, homeAddCodePath, homeInviteOf } from './HomeEntry';
import type { EndpointKey } from './keys';

const passkey = vi.hoisted(() => ({ open: vi.fn(), refresh: vi.fn() }));
vi.mock('./passkeyEnv', async (original) => ({
  ...(await original<typeof import('./passkeyEnv')>()),
  webAuthnExists: () => true,
}));
vi.mock('./WebPersonalSignIn', async (original) => ({
  ...(await original<typeof import('./WebPersonalSignIn')>()),
  openAllWithPersonalPasskey: passkey.open,
  useWebHomeKey: () => ({ peerId: 'home' }),
  usePreparedPersonalSignIn: () => ({ take: () => null, refresh: passkey.refresh }),
}));

const CODE = 'qrstuvwxyzABCDEFGHIJKL';
const INVITE = `${FAKE_HOME_BOX.key}.${CODE}`;

function setUp() {
  const requestSignInLink = vi.fn(async () => {});
  const env = { control: { requestSignInLink } } as unknown as ManagedEnvironment;
  const navigate = vi.fn();
  const props = {
    env,
    session: null,
    keyPair: {} as EndpointKey,
    search: '',
    navigate,
  };
  return { requestSignInLink, navigate, props };
}

afterEach(() => {
  passkey.open.mockReset();
  passkey.refresh.mockReset();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('Whombat Home’s own pages', () => {
  it('sends the front door to the welcome without a home or an account', async () => {
    const { props } = setUp();
    window.history.replaceState(null, '', '/homebox');
    render(<HomeEntry page="entry" {...props} />);
    await waitFor(() => expect(window.location.pathname).toBe('/homebox/welcome'));
  });

  it('asks for a sign-in link that signs in to Home and comes back to its front door', async () => {
    const user = userEvent.setup();
    const { props, requestSignInLink } = setUp();
    render(<HomeEntry page="welcome" {...props} />);
    const part = screen.getByTestId('home-entry-signin');
    await user.type(within(part).getByRole('textbox'), 'a@b.example');
    await user.click(within(part).getByRole('button', { name: COPY.signIn.send }));
    expect(requestSignInLink).toHaveBeenCalledWith('a@b.example', '/homebox', undefined, { app: 'home' });
    expect(await screen.findByText(COPY.signIn.sent('a@b.example'))).toBeTruthy();
    // The sign-in page itself offers no second Sign in.
    expect(screen.queryByRole('button', { name: /^Sign in$/ })).toBeNull();
  });

  it('returns to Assistant without including the home key in the account sign-in link', async () => {
    const user = userEvent.setup();
    const { props, requestSignInLink, navigate } = setUp();
    const key = FAKE_HOME_BOX.key;
    const dest = `/homebox/${key}/assistant`;
    const search = '?assistant=1';
    expect(homeWelcomeFrom(dest)).toBe(`/homebox/welcome${search}`);
    expect(homeWelcomeFrom('/homebox/homes/assistant')).toBe('/homebox/welcome');
    const page = render(<HomeEntry page="welcome" {...props} search={search} />);
    const part = within(screen.getByTestId('home-entry-signin'));
    await user.type(part.getByRole('textbox'), 'home@example.org');
    await user.click(part.getByRole('button', { name: COPY.signIn.send }));
    expect(requestSignInLink).toHaveBeenCalledWith('home@example.org', '/homebox?assistant=1', undefined, {
      app: 'home',
    });
    window.localStorage.setItem(
      OWN_HOME_BOXES_KEY,
      JSON.stringify({
        v: 1,
        boxes: [
          {
            box: key,
            fingerprint: 'test',
            name: 'Home',
            handle: 'home',
            address: null,
            ownLink: true,
            joined: 'today',
          },
        ],
      }),
    );
    page.rerender(<HomeEntry page="entry" {...props} search={search} />);
    await waitFor(() => expect(window.location.pathname).toBe(dest));
    page.rerender(<HomeEntry page="welcome" {...props} search={search} />);
    passkey.open.mockResolvedValueOnce({ kept: { homes: [key] } });
    await user.click(screen.getByTestId('home-entry-passkey'));
    expect(navigate).toHaveBeenCalledWith(dest);
  });

  it('never sends an unknown address or query to the account through Home sign-in', async () => {
    const user = userEvent.setup();
    const { props, requestSignInLink } = setUp();
    render(<HomeEntry page="welcome" {...props} search="?assistant=1&next=//elsewhere" />);
    const part = within(screen.getByTestId('home-entry-signin'));
    await user.type(part.getByRole('textbox'), 'home@example.org');
    await user.click(part.getByRole('button', { name: COPY.signIn.send }));
    expect(requestSignInLink).toHaveBeenCalledWith('home@example.org', '/homebox', undefined, {
      app: 'home',
    });
  });

  it('lets someone dismiss the passkey prompt and retry with a fresh challenge', async () => {
    const user = userEvent.setup();
    const { props, navigate } = setUp();
    const unsupported = new PasskeyError('unsupported');
    passkey.open
      .mockRejectedValueOnce(new PasskeyCancelled())
      .mockRejectedValueOnce(new PersonalPasskeyUnusable('browser', { cause: unsupported }))
      .mockRejectedValueOnce(
        new PersonalPasskeyUnusable('unknown', {
          cause: new ControlError('passkey_invalid', 'unknown', {}, 'passkey_unknown'),
        }),
      )
      .mockRejectedValueOnce(new PersonalPasskeyListMissing());
    render(<HomeEntry page="welcome" {...props} />);
    const button = screen.getByTestId('home-entry-passkey');
    await user.click(button);
    expect(passkey.refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain(passkeyErrorText(unsupported));
    await user.click(button);
    expect((await screen.findByRole('alert')).textContent).toMatch(/another passkey/i);
    await user.click(button);
    expect((await screen.findByRole('alert')).textContent).toMatch(/another passkey/i);
    expect(passkey.refresh).toHaveBeenCalledTimes(4);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('opens an invite on Home’s join page, keeping it in the fragment, and refuses anything else', async () => {
    const user = userEvent.setup();
    const { props, navigate } = setUp();
    render(<HomeEntry page="welcome" {...props} />);
    const part = screen.getByTestId('home-entry-join');
    const field = within(part).getByRole('textbox');
    await user.type(field, 'not an invite');
    await user.click(within(part).getByRole('button'));
    expect(navigate).not.toHaveBeenCalled();
    expect(within(part).getByRole('alert')).toBeTruthy();
    await user.clear(field);
    await user.type(field, `https://app.whombat.com/home/join#${INVITE}`);
    await user.click(within(part).getByRole('button'));
    expect(navigate).toHaveBeenCalledWith(`/home/join#${INVITE}`);
  });

  it('adds a home by its code on the account’s adding page, marked as from Home', async () => {
    const user = userEvent.setup();
    const { props, navigate } = setUp();
    render(<HomeEntry page="add" {...props} />);
    const part = screen.getByTestId('home-entry-code');
    await user.type(within(part).getByRole('textbox'), 'kxqmtrvw');
    await user.click(within(part).getByRole('button'));
    expect(navigate).toHaveBeenCalledWith('/add?code=KXQM-TRVW&app=home');
  });

  it('reads an invite as typed: the link or its part after #', () => {
    expect(homeInviteOf(INVITE)).toBe(INVITE);
    expect(homeInviteOf(` https://example.com/home/join#${INVITE} `)).toBe(INVITE);
    expect(homeInviteOf('')).toBeNull();
    expect(homeAddCodePath(null)).toBe('/add?app=home');
  });
});
