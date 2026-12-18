/**
 * The one account page, opened from Whombat Home (`/account?app=home`, docs/decisions/product-apps.md): Home's brand,
 * its way back, and Home's words where the account's differ by product (the phone app, what keeps working).
 */
import { render, screen } from '@testing-library/react';
import type { ControlSession } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_TEXT } from '../i18n/clientWords/managed';
import { liveT } from '../i18n/live';
import { AccountScreen } from './AccountPage';

const session = {
  account: { accountId: 'acc_1', email: 'mara@example.com', name: 'Mara' },
} as unknown as ControlSession;

function page(brand?: 'home') {
  return render(
    <AccountScreen
      session={session}
      account={null}
      checkout={null}
      onRetry={vi.fn()}
      onPlan={vi.fn(async () => {})}
      onHome={vi.fn()}
      onAccount={vi.fn()}
      onPhone={vi.fn()}
      onSignOut={vi.fn()}
      onDeleteAccount={vi.fn()}
      {...(brand && { brand })}
    />,
  );
}

describe('the account page of each product', () => {
  it('from Home: Home’s phone app and Home’s homes, never Whombat’s', () => {
    const { container } = page('home');
    expect(container.querySelector('[data-brand="home"]')).not.toBeNull();
    expect(screen.getByText(liveT('pe.account.phoneMeta'))).toBeTruthy();
    expect(screen.getByText(liveT('pe.account.keepsWorking'))).toBeTruthy();
    expect(screen.queryByText(ACCOUNT_TEXT.phoneMeta)).toBeNull();
    expect(screen.queryByText(ACCOUNT_TEXT.keepsWorking)).toBeNull();
  });

  it('from Whombat: as before', () => {
    const { container } = page();
    expect(container.querySelector('[data-brand="home"]')).toBeNull();
    expect(screen.getByText(ACCOUNT_TEXT.phoneMeta)).toBeTruthy();
    expect(screen.getByText(ACCOUNT_TEXT.keepsWorking)).toBeTruthy();
  });
});
