import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '../../../components/Toast';
import { ThemeProvider } from '../../theme';
import { BrandPage } from './BrandPage';
import { BRAND_ASSETS, brandAsset, fileName } from './brandAssets';

describe('/brand', () => {
  it('refuses a path outside the package', () => {
    expect(() => brandAsset('svg/nope.svg')).toThrow('no brand asset svg/nope.svg');
  });

  it('offers every logo and tile for both products', () => {
    const { container } = render(
      <ThemeProvider>
        <ToastProvider>
          <BrandPage />
        </ToastProvider>
      </ThemeProvider>,
    );
    const downloads = new Set(
      Array.from(container.querySelectorAll('a[download]'), (a) => a.getAttribute('download')),
    );
    const masters = Object.keys(BRAND_ASSETS).filter((path) => /^(svg|png|app-icon)\//.test(path));
    expect(masters.some((path) => path.includes('whombat-home-'))).toBe(true);
    expect(masters.filter((path) => !downloads.has(fileName(path)))).toEqual([]);
    expect(Object.keys(BRAND_ASSETS).some((path) => /^(marks|home)\//.test(path))).toBe(false);
  });
});
