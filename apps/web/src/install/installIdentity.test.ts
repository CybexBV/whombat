import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { appForLinkPath } from '@whombat/protocol';
import { themeColors } from '@whombat/tokens';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyInstallIdentity, watchInstallIdentity } from './installIdentity';
import { HOME_WEB_START, WEB_PRODUCT_IDENTITY, webProductOfPath } from './webProduct';

const publicDir = resolve(import.meta.dirname, '../../public');

interface Manifest {
  id?: string;
  name: string;
  short_name: string;
  start_url: string;
  scope?: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
}

function manifest(file: string): Manifest {
  return JSON.parse(readFileSync(resolve(publicDir, file.replace(/^\//, '')), 'utf8')) as Manifest;
}

/** A PNG's width and height, from its header. */
function pngSize(path: string): [number, number] {
  const bytes = readFileSync(resolve(publicDir, path.replace(/^\//, '')));
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

/** The URL a browser makes of a manifest's `id` (absent: its `start_url`) on this origin. */
const appId = (m: Manifest) => new URL(m.id ?? m.start_url, 'https://app.example').href;

/** Whether `path` is inside a manifest's scope (absent: the start page's folder), as browsers read it. */
function inScope(m: Manifest, path: string): boolean {
  const scope = m.scope ?? m.start_url.slice(0, m.start_url.lastIndexOf('/') + 1);
  return path.startsWith(scope);
}

describe('the hosted app’s two products', () => {
  it('are told apart by address as Home’s app links are: the retired `/home` stays Whombat’s', () => {
    const paths = [
      '/',
      '/chat',
      '/inbox',
      '/account',
      '/home',
      '/home/rooms/kitchen',
      '/homes',
      '/auth/verify',
      '/auth/phone',
      '/homebox',
      '/homebox/homes',
      '/homebox/add',
      '/homebox/welcome',
      '/homebox/k1',
      '/homebox/k1/rooms',
      '/home/join',
      '/home/auth/verify',
      '/home/auth/phone',
    ];
    for (const path of paths)
      expect(webProductOfPath(path), path).toBe(appForLinkPath(path) === 'home' ? 'home' : 'whombat');
    expect(webProductOfPath('/home')).toBe('whombat');
    expect(webProductOfPath('/homebox')).toBe('home');
  });

  it('keep Whombat’s installed identity as it always was', () => {
    const whombat = manifest(WEB_PRODUCT_IDENTITY.whombat.manifest);
    expect(appId(whombat)).toBe('https://app.example/');
    expect(whombat.start_url).toBe('/');
    expect(whombat.name).toBe('Whombat');
  });

  it('give Home its own id, start page, scope, name and icons', () => {
    const whombat = manifest(WEB_PRODUCT_IDENTITY.whombat.manifest);
    const home = manifest(WEB_PRODUCT_IDENTITY.home.manifest);
    expect(appId(home)).toBe('https://app.example/homebox');
    expect(appId(home)).not.toBe(appId(whombat));
    expect(home.start_url).toBe(HOME_WEB_START);
    expect(home.scope).toBe(HOME_WEB_START);
    expect(inScope(home, home.start_url)).toBe(true);
    for (const path of ['/homebox', '/homebox/k1', '/homebox/welcome'])
      expect(inScope(home, path), path).toBe(true);
    for (const path of ['/', '/chat', '/home', '/account']) expect(inScope(home, path), path).toBe(false);
    expect(home.name).toBe(WEB_PRODUCT_IDENTITY.home.name);
    expect(home.display).toBe(whombat.display);
    expect(home.background_color).toBe(themeColors.light.bg);
    expect(home.theme_color).toBe(themeColors.light.bg);
    for (const icon of home.icons) {
      expect(icon.src).toMatch(/^\/home-icon-\d+\.png$/);
      expect(pngSize(icon.src).join('x')).toBe(icon.sizes);
    }
    expect(home.icons.map((i) => `${i.sizes} ${i.purpose}`).sort()).toEqual([
      '192x192 any',
      '192x192 maskable',
      '512x512 any',
      '512x512 maskable',
    ]);
    expect(pngSize(WEB_PRODUCT_IDENTITY.home.appleTouchIcon)).toEqual([180, 180]);
  });

  it('start from Whombat’s identity in the page itself, under the strict policy', () => {
    const html = readFileSync(resolve(import.meta.dirname, '../../index.html'), 'utf8');
    expect(html).toContain(`<link rel="manifest" href="${WEB_PRODUCT_IDENTITY.whombat.manifest}" />`);
    expect(html).toContain(
      `<link rel="apple-touch-icon" href="${WEB_PRODUCT_IDENTITY.whombat.appleTouchIcon}" />`,
    );
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Whombat" />');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(
      [...doc.head.querySelectorAll('link[rel="icon"]')].map((link) => ({
        href: link.getAttribute('href'),
        ...(link.getAttribute('type') && { type: link.getAttribute('type') }),
        ...(link.getAttribute('sizes') && { sizes: link.getAttribute('sizes') }),
      })),
    ).toEqual(WEB_PRODUCT_IDENTITY.whombat.icons);
  });

  it('give Home’s tab Home’s own icon, a file it installs with', () => {
    const home = manifest(WEB_PRODUCT_IDENTITY.home.manifest);
    for (const icon of WEB_PRODUCT_IDENTITY.home.icons) {
      expect(home.icons.map((i) => i.src)).toContain(icon.href);
      expect(pngSize(icon.href).join('x')).toBe(icon.sizes);
      expect(icon.type).toBe('image/png');
    }
  });
});

describe('the page’s install identity', () => {
  let undo: () => void = () => {};

  beforeEach(() => {
    document.head.innerHTML = [
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
      '<link rel="manifest" href="/manifest.webmanifest" />',
      '<meta name="apple-mobile-web-app-title" content="Whombat" />',
    ].join('');
    document.title = 'Whombat';
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    undo();
    undo = () => {};
    window.history.replaceState(null, '', '/');
  });

  const shown = () => ({
    manifest: document.head.querySelector('link[rel="manifest"]')?.getAttribute('href'),
    icon: document.head.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
    name: document.head.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]')?.content,
    title: document.title,
  });

  it('is Home’s on a Home page at the first load', () => {
    window.history.replaceState(null, '', '/homebox/k1?push=backup');
    undo = watchInstallIdentity(window);
    expect(shown()).toEqual({
      manifest: '/home.webmanifest',
      icon: '/home-apple-touch-icon.png',
      name: 'Whombat Home',
      title: 'Whombat Home',
    });
  });

  it('follows the address as the page moves, with Back too', () => {
    undo = watchInstallIdentity(window);
    expect(shown().manifest).toBe('/manifest.webmanifest');
    window.history.pushState(null, '', '/homebox/welcome');
    expect(shown().manifest).toBe('/home.webmanifest');
    window.history.replaceState(null, '', '/chat');
    expect(shown()).toEqual({
      manifest: '/manifest.webmanifest',
      icon: '/apple-touch-icon.png',
      name: 'Whombat',
      title: 'Whombat',
    });
    window.history.pushState(null, '', '/home/join');
    expect(shown().manifest).toBe('/home.webmanifest');
    // Back: the browser moves the address itself, then says so.
    History.prototype.replaceState.call(window.history, null, '', '/inbox');
    expect(shown().manifest).toBe('/home.webmanifest');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(shown().manifest).toBe('/manifest.webmanifest');
  });

  const tabIcons = () =>
    [...document.head.querySelectorAll('link[rel="icon"]')].map((link) => link.getAttribute('href'));

  it('shows each product’s own icon in the tab, and leaves one that already says so', () => {
    document.head.insertAdjacentHTML(
      'afterbegin',
      '<link rel="icon" href="/favicon.ico" sizes="any" /><link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
    );
    const whombat = [...document.head.querySelectorAll('link[rel="icon"]')];
    undo = watchInstallIdentity(window);
    // Whombat's page keeps the icons it came with, the very same elements.
    const kept = [...document.head.querySelectorAll('link[rel="icon"]')];
    expect(kept).toHaveLength(2);
    expect(kept.every((link, i) => link === whombat[i])).toBe(true);
    window.history.pushState(null, '', '/homebox/k1');
    expect(tabIcons()).toEqual(['/home-icon-192.png']);
    // Where the page's icons were, not after its manifest.
    expect(document.head.firstElementChild?.getAttribute('href')).toBe('/home-icon-192.png');
    window.history.pushState(null, '', '/chat');
    expect(tabIcons()).toEqual(['/favicon.ico', '/favicon.svg']);
  });

  it('never gives a Home page back Whombat’s icon when a page puts back an icon it changed itself', () => {
    document.head.insertAdjacentHTML(
      'afterbegin',
      '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
    );
    undo = watchInstallIdentity(window);
    // Whombat's unread dot: it remembers the original on the element it changed, and puts it back later.
    const dotted = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    dotted?.setAttribute('data-original-href', '/favicon.svg');
    dotted?.setAttribute('href', 'data:image/png;base64,AAAA');
    window.history.pushState(null, '', '/homebox');
    for (const link of document.head.querySelectorAll('link[rel="icon"][data-original-href]'))
      link.setAttribute('href', link.getAttribute('data-original-href') ?? '');
    expect(tabIcons()).toEqual(['/home-icon-192.png']);
  });

  it('leaves a title the page gave itself', () => {
    document.title = '(3) Whombat';
    applyInstallIdentity(document, 'home');
    expect(document.title).toBe('(3) Whombat');
    document.title = '';
    applyInstallIdentity(document, 'home');
    expect(document.title).toBe('Whombat Home');
  });

  it('adds what the page lacks, and puts history back as it found it', () => {
    document.head.innerHTML = '';
    const before = Object.hasOwn(window.history, 'pushState');
    const stop = watchInstallIdentity(window);
    expect(shown().manifest).toBe('/manifest.webmanifest');
    expect(shown().name).toBe('Whombat');
    stop();
    expect(Object.hasOwn(window.history, 'pushState')).toBe(before);
    window.history.pushState(null, '', '/homebox');
    expect(shown().manifest).toBe('/manifest.webmanifest');
  });
});
