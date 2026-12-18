/**
 * Adding a home by its code and the account, opened from Whombat Home (`?app=home`, docs/decisions/product-apps.md):
 * signed out, the adding page is Home's (its frame and words, never Whombat's); the account's Link Backup speaks of
 * homes; and coming back from Checkout keeps the page Home's while the address drops everything else.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  addText,
  type ControlSession,
  type LinkBackupAccount,
  whombatLinkText,
} from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveT } from '../i18n/live';
import { AccountScreen, addressAfterCheckout } from './AccountPage';
import { LinkSignedOutScreen } from './LinkAccount';

const ADD = addText('en');
const T = whombatLinkText('en');

afterEach(() => window.history.replaceState(null, '', '/'));

const whombatLogo = () => screen.queryByRole('img', { name: 'Whombat' });

describe('the adding page signed out, opened from Whombat Home', () => {
  it('is Home’s page in Home’s words, and sends the code it was given', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/add?code=KXQM-TRVW&app=home');
    const onSend = vi.fn(async () => {});
    const { container } = render(
      <LinkSignedOutScreen initialCode="KXQM-TRVW" onSend={onSend} product="home" />,
    );
    expect(container.querySelector('[data-brand="home"]')).not.toBeNull();
    expect(whombatLogo()).toBeNull();
    expect(screen.getByRole('heading', { name: liveT('pe.home.addTitle') })).toBeTruthy();
    expect(screen.getByText(ADD.home.kicker)).toBeTruthy();
    expect(screen.getByText(liveT('pe.home.addCodeSignedOut'))).toBeTruthy();
    expect(screen.getByText(liveT('pe.home.verifyTip'))).toBeTruthy();
    for (const whombat of [T.linkTitle, T.signedOutSub, T.tip, ADD.kicker])
      expect(screen.queryByText(whombat)).toBeNull();
    await user.type(screen.getByRole('textbox', { name: T.email }), 'a@b.example');
    await user.click(screen.getByRole('button', { name: T.send }));
    expect(onSend).toHaveBeenCalledWith('a@b.example', 'KXQM-TRVW');
    // The email went: still Home's page.
    expect(await screen.findByRole('heading', { name: T.sentTitle })).toBeTruthy();
    expect(container.querySelector('[data-brand="home"]')).not.toBeNull();
    expect(screen.getByText(ADD.home.kicker)).toBeTruthy();
  });

  it('without Home: Whombat’s page as before', () => {
    window.history.replaceState(null, '', '/add?code=KXQM-TRVW');
    const { container } = render(<LinkSignedOutScreen initialCode="KXQM-TRVW" onSend={vi.fn()} />);
    expect(container.querySelector('[data-brand="home"]')).toBeNull();
    expect(whombatLogo()).not.toBeNull();
    expect(screen.getByRole('heading', { name: T.linkTitle })).toBeTruthy();
    expect(screen.queryByText(liveT('pe.home.addCodeSignedOut'))).toBeNull();
  });
});

const session = {
  account: { accountId: 'acc_1', email: 'mara@example.com', name: 'Mara' },
} as unknown as ControlSession;

const backupOff: LinkBackupAccount = {
  available: true,
  state: 'off',
  since: null,
  termsVersion: null,
  quotaBytes: 50_000_000_000,
  usedBytes: 0,
  trashBytes: 0,
  deleteAt: null,
  spaces: [],
};

function accountPage(brand?: 'home') {
  return render(
    <AccountScreen
      session={session}
      account={{
        plan: {
          state: 'trialing',
          trialEndsAt: 2_000_000_000,
          currentPeriodEnd: 2_000_000_000,
          cancelAtPeriodEnd: false,
          trialAvailable: false,
          boxes: 1,
        },
        boxes: [],
      }}
      checkout={null}
      onRetry={vi.fn()}
      onPlan={vi.fn(async () => {})}
      onHome={vi.fn()}
      onAccount={vi.fn()}
      onPhone={vi.fn()}
      onSignOut={vi.fn()}
      onDeleteAccount={vi.fn()}
      linkBackup={async () => backupOff}
      linkBackupSet={async () => backupOff}
      {...(brand && { brand })}
    />,
  );
}

describe('Link Backup on the account page', () => {
  it('from Home: its homes’ backups, never Whombats’', async () => {
    accountPage('home');
    const card = await screen.findByTestId('link-backup');
    expect(within(card).getByText(/homes’ backups/)).toBeTruthy();
    expect(within(card).queryByText(/Whombats/)).toBeNull();
  });

  it('from Whombat: as before', async () => {
    accountPage();
    const card = await screen.findByTestId('link-backup');
    expect(within(card).getByText(/Whombats’ backups/)).toBeTruthy();
  });
});

describe('back from Checkout', () => {
  it('keeps the page Home’s and leaves nothing else in the address', () => {
    expect(
      addressAfterCheckout({ pathname: '/account', search: '?checkout=done&app=home&session_id=cs_1' }),
    ).toBe('/account?app=home');
    expect(addressAfterCheckout({ pathname: '/billing', search: '?app=home&checkout=done' })).toBe(
      '/billing?app=home',
    );
    expect(addressAfterCheckout({ pathname: '/billing', search: '?checkout=done&next=//evil.example' })).toBe(
      '/billing',
    );
    // Only Home's own mark counts: any other app is Whombat's page.
    expect(addressAfterCheckout({ pathname: '/account', search: '?checkout=done&app=evil' })).toBe(
      '/account',
    );
  });
});
