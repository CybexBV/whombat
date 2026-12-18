/** The face and the house each use one even-odd path
 * so the same holes work in a browser, React Native and Android vector drawables. */
export type LogoProduct = 'whombat' | 'home';
export const SYMBOL_WIDTH = 128;
export const SYMBOL_HEIGHT = 92;
export const SYMBOL_TRANSFORM = 'translate(-16 -10)';
export const SMALL_SYMBOL_MAX = 32;
const HEAD =
  'M16 66C16 54 22 45 30 37C25 25 27 15 33 12C39 9 50 14 55 23C69 17 85 16 97 19C104 11 113 9 118 13C122 16 123 23 122 29C135 39 144 54 144 67C144 90 119 98 87 101C53 104 16 96 16 66Z';
export const SYMBOL_PATH =
  HEAD +
  'M55 52a6 6 0 1 0 12 0a6 6 0 1 0 -12 0ZM114.5 43a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0 -11 0Z' +
  'M77 65C76 58 83 55 97 54C112 53 119 55 119 62C120 70.5 113 76 103 77L103.6 83C107 82.3 110.2 80.7 112.6 78.6C116 75.6 120.5 80.4 117.1 83.8C109.1 91.9 92.9 93.7 82.6 87.5C78.5 85.1 81.8 79.3 86 81.5C89.1 83.2 93.2 84.1 97 83.7L96.4 77.7C85.5 77.7 78 73 77 65Z';
export const SYMBOL_SMALL_PATH =
  HEAD +
  'M51.75 51a7.25 7.25 0 1 0 14.5 0a7.25 7.25 0 1 0 -14.5 0ZM113.4 42a6.6 6.6 0 1 0 13.2 0a6.6 6.6 0 1 0 -13.2 0Z' +
  'M77 67C76 60 83 57 97 56C112 55 119 57 119 64C120 76 112 82 101 83C87 84 78 77 77 67Z';
const HOME =
  'M16 61Q16 51 25 44L67 15Q80 6 93 15L105 23.3V17Q105 12 110 12H119Q124 12 124 17V36.4L135 44Q144 51 144 61V70C144 90 130 101 112 101C112 76 101 57 80 57C59 57 48 76 48 101C30 101 16 90 16 70Z';
export const HOME_SYMBOL_PATH =
  HOME +
  'M58 101C58 80 66 67 80 67C94 67 102 80 102 101ZM72 25h4q2 0 2 2v4q0 2 -2 2h-4q-2 0 -2 -2v-4q0 -2 2 -2ZM72 37h4q2 0 2 2v4q0 2 -2 2h-4q-2 0 -2 -2v-4q0 -2 2 -2ZM84 25h4q2 0 2 2v4q0 2 -2 2h-4q-2 0 -2 -2v-4q0 -2 2 -2ZM84 37h4q2 0 2 2v4q0 2 -2 2h-4q-2 0 -2 -2v-4q0 -2 2 -2ZM85 86a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z';
export const HOME_SYMBOL_SMALL_PATH = `${HOME}M70 35a10 10 0 1 1 20 0a10 10 0 1 1 -20 0Z`;

export function symbolPath(product: LogoProduct, small: boolean): string {
  if (product === 'home') return small ? HOME_SYMBOL_SMALL_PATH : HOME_SYMBOL_PATH;
  return small ? SYMBOL_SMALL_PATH : SYMBOL_PATH;
}

/** Outlined wordmark "Whombat", baseline at y = 0 (package `whombat-wordmark`). */
export const WORDMARK_PATH =
  'M14.6 0L1.2 -66L18.7 -66L26.8 -15.4L27.1 -15.4L36.6 -66L55.7 -66L65.5 -15.4L65.8 -15.4L73.7 -66L90.3 -66L76.9 0L54.3 0L45.9 -49.6L45.6 -49.6L37 0ZM91.6 0L91.6 -27.9L91.6 -70L107.8 -70L107.8 -56.8Q107.8 -54.7 107.55 -51.25Q107.3 -47.8 106.85 -43.9Q106.4 -40 105.95 -36.45Q105.5 -32.9 105.2 -30.5L106.1 -30.5Q107 -38.8 109.2 -44.05Q111.4 -49.3 115.2 -51.75Q119 -54.2 124.4 -54.2Q132.9 -54.2 137 -48.15Q141.1 -42.1 141.1 -29.9L141.1 0L124.9 0L124.9 -29.2Q124.9 -34.8 123.4 -37.4Q121.9 -40 118.5 -40Q115.5 -40 113.1 -37.75Q110.7 -35.5 109.25 -30.6Q107.8 -25.7 107.8 -17.9L107.8 0ZM168.9 1.4Q161.3 1.4 155.4 -1.65Q149.5 -4.7 146.2 -10.85Q142.9 -17 142.9 -26.3Q142.9 -36 146.35 -42.15Q149.8 -48.3 155.75 -51.25Q161.7 -54.2 169.2 -54.2Q177 -54.2 182.85 -51.15Q188.7 -48.1 191.95 -41.95Q195.2 -35.8 195.2 -26.4Q195.2 -16.7 191.75 -10.55Q188.3 -4.4 182.35 -1.5Q176.4 1.4 168.9 1.4ZM169.3 -10.5Q172.4 -10.5 174.5 -12.25Q176.6 -14 177.7 -17.4Q178.8 -20.8 178.8 -25.5Q178.8 -30.7 177.6 -34.25Q176.4 -37.8 174.15 -39.7Q171.9 -41.6 168.7 -41.6Q165.7 -41.6 163.6 -39.85Q161.5 -38.1 160.4 -34.7Q159.3 -31.3 159.3 -26.5Q159.3 -18.9 161.95 -14.7Q164.6 -10.5 169.3 -10.5ZM197.5 0L197.5 -29.3L197.5 -52.8L211.2 -52.8L211.2 -31.3L212 -31.3Q212.7 -39.7 214.75 -44.7Q216.8 -49.7 220.25 -51.95Q223.7 -54.2 228.5 -54.2Q233.5 -54.2 236.6 -51.75Q239.7 -49.3 241.2 -44.25Q242.7 -39.2 242.6 -31.3L243.4 -31.3Q244.1 -39.6 246.3 -44.6Q248.5 -49.6 252.1 -51.9Q255.7 -54.2 260.6 -54.2Q264.7 -54.2 267.7 -52.7Q270.7 -51.2 272.75 -48.2Q274.8 -45.2 275.8 -40.65Q276.8 -36.1 276.8 -30L276.8 0L260.6 0L260.6 -28.6Q260.6 -32.4 259.95 -34.95Q259.3 -37.5 258 -38.75Q256.7 -40 254.7 -40Q252.1 -40 249.9 -37.65Q247.7 -35.3 246.35 -30.6Q245 -25.9 245 -18.7L245 0L229.2 0L229.2 -29Q229.2 -32.8 228.55 -35.2Q227.9 -37.6 226.55 -38.8Q225.2 -40 223.2 -40Q220.7 -40 218.55 -37.95Q216.4 -35.9 215.05 -31.2Q213.7 -26.5 213.7 -18.7L213.7 0ZM311.7 1.4Q307.2 1.4 303.8 -0.6Q300.4 -2.6 298.15 -6.55Q295.9 -10.5 294.8 -16.3L294.1 -16.3L294.1 0L280 0L280 -18.6L280 -70L296.2 -70L296.2 -54.5Q296.2 -51.8 295.95 -48.7Q295.7 -45.6 295.25 -42.3Q294.8 -39 294.2 -35.6L295.1 -35.6Q296 -42.2 298.3 -46.3Q300.6 -50.4 304.2 -52.3Q307.8 -54.2 312.4 -54.2Q318.3 -54.2 322.65 -51.2Q327 -48.2 329.4 -42.2Q331.8 -36.2 331.8 -27.1Q331.8 -17.4 329.15 -11.1Q326.5 -4.8 321.95 -1.7Q317.4 1.4 311.7 1.4ZM306 -11.5Q309 -11.5 311.1 -13.45Q313.2 -15.4 314.3 -18.65Q315.4 -21.9 315.4 -25.8Q315.4 -29.7 314.4 -33.1Q313.4 -36.5 311.3 -38.6Q309.2 -40.7 306 -40.7Q304.6 -40.7 303.15 -40.2Q301.7 -39.7 300.45 -38.65Q299.2 -37.6 298.2 -35.95Q297.2 -34.3 296.6 -31.95Q296 -29.6 296 -26.6L296 -25.9Q296 -22.2 296.85 -19.5Q297.7 -16.8 299.1 -15Q300.5 -13.2 302.3 -12.35Q304.1 -11.5 306 -11.5ZM347.8 1.4Q343.8 1.4 340.2 0Q336.6 -1.4 334.3 -4.55Q332 -7.7 332 -13Q332 -17.9 333.9 -20.95Q335.8 -24 339 -25.85Q342.2 -27.7 346 -28.65Q349.8 -29.6 353.5 -30.3Q358.7 -31.3 361.3 -31.9Q363.9 -32.5 364.85 -33.3Q365.8 -34.1 365.8 -35.5Q365.8 -38.4 363.65 -39.9Q361.5 -41.4 358 -41.4Q355.8 -41.4 353.6 -40.6Q351.4 -39.8 350 -37.75Q348.6 -35.7 348.7 -31.9L334.3 -32.9Q334.1 -39.2 336.2 -43.35Q338.3 -47.5 341.95 -49.85Q345.6 -52.2 349.95 -53.2Q354.3 -54.2 358.6 -54.2Q366.5 -54.2 371.6 -51.25Q376.7 -48.3 379.15 -42.75Q381.6 -37.2 381.6 -29.3L381.6 -19.9Q381.6 -16.6 381.6 -13.25Q381.6 -9.9 381.6 -6.6Q381.6 -3.3 381.6 0L367.6 0Q367.6 -3.6 367.6 -7.3Q367.6 -11 367.6 -15.1L367 -15.1Q366.6 -10.6 364.05 -6.85Q361.5 -3.1 357.35 -0.85Q353.2 1.4 347.8 1.4ZM354.5 -10.4Q356.2 -10.4 358.15 -11.05Q360.1 -11.7 361.85 -13.2Q363.6 -14.7 364.7 -17.35Q365.8 -20 365.8 -23.9L365.8 -26.3L368.5 -26.6Q367.7 -25.3 365.85 -24.5Q364 -23.7 361.7 -23.25Q359.4 -22.8 357.05 -22.35Q354.7 -21.9 352.7 -21.15Q350.7 -20.4 349.45 -19.15Q348.2 -17.9 348.2 -15.7Q348.2 -13.1 350.05 -11.75Q351.9 -10.4 354.5 -10.4ZM405.8 1.2Q396.5 1.2 391.95 -3.55Q387.4 -8.3 387.4 -18.3L387.4 -40.2L381.6 -40.2L381.6 -50.4L381.9 -50.4Q388.1 -51.2 390.7 -54.55Q393.3 -57.9 393.9 -64.7L393.9 -64.9L403.4 -64.9L403.4 -52.8L415.5 -52.8L415.5 -39.8L403.4 -39.8L403.4 -19.8Q403.4 -16 405.25 -14.4Q407.1 -12.8 409.8 -12.8Q411.2 -12.8 412.7 -13.2Q414.2 -13.6 415.5 -14.3L415.5 -0.2Q412.4 0.7 410 0.95Q407.6 1.2 405.8 1.2Z';

/** Horizontal logo box and the wordmark's place in it (package `whombat-logo-horizontal`). */
export const LOCKUP_WIDTH = 582.8;
export const LOCKUP_HEIGHT = 112.5;
export const HOME_LOCKUP_WIDTH = 854.3;
export const HOME_WORD_PATH =
  'M4813 700V40H4975V700ZM4418 700V40H4580V700ZM4539 436V300H4898V436ZM5262 714Q5186 714 5127 683.5Q5068 653 5035 591.5Q5002 530 5002 437Q5002 340 5036.5 278.5Q5071 217 5130.5 187.5Q5190 158 5265 158Q5343 158 5401.5 188.5Q5460 219 5492.5 280.5Q5525 342 5525 436Q5525 533 5490.5 594.5Q5456 656 5396.5 685.0Q5337 714 5262 714ZM5266 595Q5297 595 5318 577.5Q5339 560 5350 526.0Q5361 492 5361 445Q5361 393 5349 357.5Q5337 322 5314.5 303.0Q5292 284 5260 284Q5230 284 5209 301.5Q5188 319 5177 353.0Q5166 387 5166 435Q5166 511 5192.5 553.0Q5219 595 5266 595ZM5548 700V407V172H5685V387H5693Q5700 303 5720.5 253.0Q5741 203 5775.5 180.5Q5810 158 5858 158Q5908 158 5939 182.5Q5970 207 5985 257.5Q6000 308 5999 387H6007Q6014 304 6036 254.0Q6058 204 6094 181.0Q6130 158 6179 158Q6220 158 6250 173.0Q6280 188 6300.5 218.0Q6321 248 6331 293.5Q6341 339 6341 400V700H6179V414Q6179 376 6172.5 350.5Q6166 325 6153 312.5Q6140 300 6120 300Q6094 300 6072 323.5Q6050 347 6036.5 394.0Q6023 441 6023 513V700H5865V410Q5865 372 5858.5 348.0Q5852 324 5838.5 312.0Q5825 300 5805 300Q5780 300 5758.5 320.5Q5737 341 5723.5 388.0Q5710 435 5710 513V700ZM6624 714Q6549 714 6498.5 692.5Q6448 671 6417 633.5Q6386 596 6372.5 548.0Q6359 500 6359 447Q6359 390 6373.5 338.0Q6388 286 6418.5 245.5Q6449 205 6497.5 181.5Q6546 158 6614 158Q6682 158 6730.5 181.5Q6779 205 6808 247.0Q6837 289 6845.5 344.0Q6854 399 6843 463L6460 469V381L6719 376L6698 427Q6704 381 6696.5 349.5Q6689 318 6669 301.5Q6649 285 6614 285Q6577 285 6555 304.0Q6533 323 6524 357.5Q6515 392 6515 439Q6515 520 6542 557.0Q6569 594 6625 594Q6649 594 6665 588.0Q6681 582 6691 570.5Q6701 559 6705 542.5Q6709 526 6708 505L6856 513Q6859 546 6849.5 581.0Q6840 616 6814 646.0Q6788 676 6741.5 695.0Q6695 714 6624 714Z';
export const LOCKUP_SYMBOL_SCALE = 1.15;
export const LOCKUP_WORDMARK_TRANSFORM = 'translate(167.3 95)';

export type LogoVariant = 'symbol' | 'lockup';

/** Renderer-agnostic SVG node; attribute names use the React / react-native-svg spelling. */
export type LogoTag = 'svg' | 'g' | 'mask' | 'path' | 'circle' | 'rect';
export interface LogoNode {
  tag: LogoTag;
  attrs: Record<string, string | number>;
  children: LogoNode[];
}

const el = (tag: LogoTag, attrs: LogoNode['attrs'] = {}, children: LogoNode[] = []): LogoNode => ({
  tag,
  attrs,
  children,
});

export interface LogoOptions {
  product?: LogoProduct;
  variant?: LogoVariant;
  /** Height in layout units. */
  height: number;
  /** Screen pixels per layout unit. Only the choice of artwork depends on this. */
  pixelRatio?: number;
  /** The one flat color (`brandColors.ink` / `.paper`, the `logo` theme token, or `currentColor`). */
  color: string;
}

/** Size of a logo drawn `height` px tall. */
export function logoSize(
  variant: LogoVariant,
  height: number,
  product: LogoProduct = 'whombat',
): { width: number; height: number } {
  const lockupWidth = product === 'home' ? HOME_LOCKUP_WIDTH : LOCKUP_WIDTH;
  const ratio = variant === 'lockup' ? lockupWidth / LOCKUP_HEIGHT : SYMBOL_WIDTH / SYMBOL_HEIGHT;
  return { width: Math.round(height * ratio * 100) / 100, height };
}

/** Whether a symbol drawn `height` px tall uses the small variant. In the lockup the symbol is the full height. */
export const isSmallSymbol = (height: number): boolean => height <= SMALL_SYMBOL_MAX;

/** The symbol and outlined name, aligned to the same baseline in both products. */
export function buildLogo({
  product = 'whombat',
  variant = 'symbol',
  height,
  pixelRatio = 1,
  color,
}: LogoOptions): LogoNode {
  const { width } = logoSize(variant, height, product);
  const mark = el('path', {
    transform: SYMBOL_TRANSFORM,
    d: symbolPath(product, isSmallSymbol(height * pixelRatio)),
    fillRule: 'evenodd',
    fill: color,
  });
  if (variant === 'symbol')
    return el('svg', { viewBox: `0 0 ${SYMBOL_WIDTH} ${SYMBOL_HEIGHT}`, width, height }, [mark]);
  const home = product === 'home';
  return el(
    'svg',
    { viewBox: `0 0 ${home ? HOME_LOCKUP_WIDTH : LOCKUP_WIDTH} ${LOCKUP_HEIGHT}`, width, height },
    [
      el('g', { transform: `translate(0 3.35) scale(${LOCKUP_SYMBOL_SCALE})` }, [mark]),
      el('path', { d: WORDMARK_PATH, transform: LOCKUP_WORDMARK_TRANSFORM, fill: color }),
      ...(home
        ? [el('path', { d: HOME_WORD_PATH, transform: 'translate(168.5 25) scale(0.1)', fill: color })]
        : []),
    ],
  );
}

const kebab = (name: string) =>
  name === 'viewBox' || name === 'maskUnits' ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** A node tree as SVG markup (static files, tests). */
export function renderLogoSvg(node: LogoNode): string {
  const attrs = { ...node.attrs };
  if (node.tag === 'svg' && !('xmlns' in attrs)) attrs.xmlns = 'http://www.w3.org/2000/svg';
  const text = Object.entries(attrs)
    .map(([k, v]) => ` ${kebab(k)}="${String(v).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`)
    .join('');
  if (node.children.length === 0) return `<${node.tag}${text}/>`;
  return `<${node.tag}${text}>${node.children.map((c) => renderLogoSvg(c)).join('')}</${node.tag}>`;
}
