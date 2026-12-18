/**
 * The account site's top bar for someone who uses both products (docs/decisions/product-apps.md): beside the switch a
 * narrow bar draws only the logo's symbol, so the symbol is there but silent, and the link and the full logo keep their
 * names. How wide each part may get is checked in a browser (the dual header journey), not here.
 */
import { render, screen, within } from '@testing-library/react';
import type { ControlSession } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { liveT } from '../i18n/live';
import { AccountFrame } from './Home';

const session = {
  account: { accountId: 'acc_1', email: 'mara@example.com', name: 'Mara' },
} as unknown as ControlSession;

function frame(brand: 'home' | undefined, both: boolean) {
  return render(
    <AccountFrame
      session={session}
      onHome={vi.fn()}
      onAccount={vi.fn()}
      onPhone={vi.fn()}
      onSignOut={vi.fn()}
      {...(brand && { brand })}
      products={both ? { current: brand ?? null, onWhombat: vi.fn(), onHome: vi.fn() } : null}
    >
      <p>Body</p>
    </AccountFrame>,
  );
}

const symbolsIn = (link: HTMLElement) => link.querySelectorAll('svg[data-logo="symbol"]');

describe('the top bar of someone who uses both products', () => {
  it('on Home’s pages: the full logo and the link keep their names, the symbol stays silent', () => {
    frame('home', true);
    const link = screen.getByRole('link', { name: liveT('pe.home.homeLink') });
    expect(
      within(link)
        .getByRole('img', { name: liveT('pe.home.name') })
        .getAttribute('data-logo'),
    ).toBe('lockup');
    const symbols = symbolsIn(link);
    expect(symbols).toHaveLength(1);
    expect([symbols[0]?.getAttribute('data-product'), symbols[0]?.getAttribute('aria-hidden')]).toEqual([
      'home',
      'true',
    ]);
    const nav = screen.getByTestId('product-switch');
    expect(within(nav).getAllByRole('link')).toHaveLength(2);
  });

  it('on Whombat’s pages: Whombat’s symbol beside its full logo', () => {
    frame(undefined, true);
    const link = screen.getByTestId('product-switch').previousElementSibling as HTMLElement;
    expect(link.getAttribute('aria-label')).toBe('Whombat');
    expect(within(link).getByRole('img', { name: 'Whombat' }).getAttribute('data-logo')).toBe('lockup');
    expect(symbolsIn(link)[0]?.getAttribute('data-product')).toBe('whombat');
  });

  it('with one product: no switch and no second logo', () => {
    frame('home', false);
    const link = screen.getByRole('link', { name: liveT('pe.home.homeLink') });
    expect(symbolsIn(link)).toHaveLength(0);
    expect(screen.queryByTestId('product-switch')).toBeNull();
  });
});
