/**
 * The logo package's downloadable files (`packages/brand/assets/{app-icon,favicon,png,social,svg}`) as URLs Vite serves
 * and bundles for the `/brand` page's previews and downloads. Excludes `marks/` and `home/` so connection logos and
 * Home dashboard artwork are not pulled into the Brand page chunk.
 */
const FILES = import.meta.glob(
  '../../../../../../packages/brand/assets/{app-icon,favicon,png,social,svg}/**/*.{svg,png,ico}',
  {
    query: '?url',
    import: 'default',
    eager: true,
  },
) as Record<string, string>;

const PREFIX = '../../../../../../packages/brand/assets/';

/** Package path (`svg/whombat-symbol-ink.svg`) → URL. */
export const BRAND_ASSETS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(FILES).map(([path, url]) => [path.slice(PREFIX.length), url]),
);

export function brandAsset(path: string): string {
  const url = BRAND_ASSETS[path];
  if (!url) throw new Error(`no brand asset ${path}`);
  return url;
}

/** File name of a package path, for the `download` attribute. */
export const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
