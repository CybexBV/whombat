/**
 * The sign-in frame of each product (docs/decisions/product-apps.md): Whombat Home's pages carry Home's logo and icon,
 * never Whombat's logo or Dusty; a page says which product it is, or its address does.
 */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { VerifyScreen } from '../../managed/screens';
import { AuthLayout, productOfAddress } from './AuthLayout';
import { HOME_APP_ICON } from './HomeBrand';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

function frame(product?: 'home' | 'whombat') {
  return render(
    <AuthLayout kicker="SIGN IN" title="Title" tip="A tip" {...(product && { product })}>
      <p>body</p>
    </AuthLayout>,
  );
}

const whombatLogo = () => screen.queryByRole('img', { name: 'Whombat' });
const homeIcon = (container: HTMLElement) => container.querySelector(`img[src="${HOME_APP_ICON}"]`);

describe('the product a page’s address belongs to', () => {
  it('is Home on Home’s own pages, its sign-in links and a shared page opened from Home', () => {
    for (const [path, search] of [
      ['/homebox', ''],
      ['/homebox/welcome', ''],
      ['/homebox/add', ''],
      ['/home/auth/verify', ''],
      ['/home/auth/phone', ''],
      ['/home/join', ''],
      ['/account', '?app=home'],
      ['/add', '?code=ABCDEFGH&app=home'],
      ['/mobile', '?app=home'],
    ] as const)
      expect(productOfAddress(path, search)).toBe('home');
  });

  it('is Whombat everywhere else, the old `/home` included', () => {
    for (const [path, search] of [
      ['/', ''],
      ['/auth/verify', ''],
      ['/auth/phone', ''],
      ['/mobile', ''],
      ['/add', '?code=ABCDEFGH'],
      ['/home', ''],
      ['/account', '?app=whombat'],
    ] as const)
      expect(productOfAddress(path, search)).toBe('whombat');
  });
});

describe('the sign-in frame', () => {
  it('shows Home’s logo and icon on a Home page, and neither Whombat’s logo nor Dusty', () => {
    const { container } = frame('home');
    expect(container.querySelector('[data-product="home"]')).not.toBeNull();
    const logo = screen.getByRole('img', { name: 'Whombat Home' });
    expect(logo.closest('[data-brand="home"]')).not.toBeNull();
    expect([logo.getAttribute('data-product'), logo.getAttribute('data-logo')]).toEqual(['home', 'lockup']);
    expect(homeIcon(container)).not.toBeNull();
    expect(whombatLogo()).toBeNull();
    // The icon only decorates the tip: the words say what the page is.
    expect(homeIcon(container)?.getAttribute('alt')).toBe('');
  });

  it('shows Whombat’s logo on a Whombat page', () => {
    const { container } = frame('whombat');
    expect(whombatLogo()).not.toBeNull();
    expect(container.querySelector('[data-brand="home"]')).toBeNull();
    expect(homeIcon(container)).toBeNull();
  });

  it('follows the address when the page doesn’t say, and the page’s word wins', () => {
    window.history.replaceState(null, '', '/add?code=ABCDEFGH&app=home');
    const home = frame();
    expect(home.container.querySelector('[data-brand="home"]')).not.toBeNull();
    home.unmount();
    expect(frame('whombat').container.querySelector('[data-brand="home"]')).toBeNull();
  });

  it('brands the emailed link’s page by the product the link signs in to', () => {
    window.history.replaceState(null, '', '/home/auth/verify');
    const home = render(
      <VerifyScreen error={null} busy={false} onSignIn={() => {}} onNewLink={() => {}} product="home" />,
    );
    expect(home.container.querySelector('[data-brand="home"]')).not.toBeNull();
    expect(whombatLogo()).toBeNull();
    home.unmount();
    window.history.replaceState(null, '', '/auth/verify');
    render(<VerifyScreen error={null} busy={false} onSignIn={() => {}} onNewLink={() => {}} />);
    expect(whombatLogo()).not.toBeNull();
  });
});
