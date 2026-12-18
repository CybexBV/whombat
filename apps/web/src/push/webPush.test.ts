import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getExistingSubscription,
  isPushSupported,
  registerServiceWorker,
  resetServiceWorkerLanguageForTests,
  SERVICE_WORKER_SCOPE,
  serviceWorkerUrl,
  setServiceWorkerLanguage,
} from './webPush';

/** A minimal fake `PushSubscription` — jsdom implements neither Service Worker nor Push. */
function fakeSubscription(overrides: Partial<{ endpoint: string; p256dh: string; auth: string }> = {}) {
  const endpoint = overrides.endpoint ?? 'https://push.example/abc123';
  const p256dh = overrides.p256dh ?? 'p256dh-key';
  const auth = overrides.auth ?? 'auth-secret';
  return {
    endpoint,
    unsubscribe: vi.fn(async () => true),
    toJSON: () => ({ endpoint, keys: { p256dh, auth } }),
  } as unknown as PushSubscription;
}

describe('registerServiceWorker / getExistingSubscription', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is unsupported without a PushManager or a service worker, and then has no subscription', async () => {
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: {} });
    // `PushManager` deliberately left off `window`, as Safari desktop without a manifest.
    expect(isPushSupported()).toBe(false);
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: undefined });
    expect(await getExistingSubscription()).toBeNull();
  });

  it('returns null when no registration exists yet (quiet opt-in, no prompt)', async () => {
    const getRegistration = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistration } });
    vi.stubGlobal('PushManager', class {});
    expect(await getExistingSubscription()).toBeNull();
    expect(getRegistration).toHaveBeenCalledWith('/sw.js');
  });

  it('returns the existing subscription from the registration, without prompting', async () => {
    const sub = fakeSubscription();
    const getSubscription = vi.fn(async () => sub);
    const getRegistration = vi.fn(async () => ({ pushManager: { getSubscription } }));
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistration } });
    vi.stubGlobal('PushManager', class {});
    expect(await getExistingSubscription()).toBe(sub);
  });
});

describe('the one service worker for both products', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetServiceWorkerLanguageForTests();
  });

  it('registers for the whole origin, so a Home page shares Whombat’s registration and subscription', async () => {
    const register = vi.fn(async () => ({}));
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { register } });
    await registerServiceWorker();
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: SERVICE_WORKER_SCOPE });
    expect(SERVICE_WORKER_SCOPE).toBe('/');
  });
});

describe('the service worker’s language', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetServiceWorkerLanguageForTests();
  });

  function fakeWorker() {
    const postMessage = vi.fn();
    const register = vi.fn(async () => ({}));
    const getRegistration = vi.fn(async () => ({ active: { postMessage } }));
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistration, register } });
    vi.stubGlobal('PushManager', class {});
    return { postMessage, register };
  }

  it('tells a worker left in another language about the first English page', async () => {
    const w = fakeWorker();
    await setServiceWorkerLanguage('en');
    expect(w.postMessage).toHaveBeenCalledWith({ type: 'locale', lang: 'en' });
    expect(w.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });

  it('tells it once per change, with the language in its address', async () => {
    const w = fakeWorker();
    await setServiceWorkerLanguage('nl-NL');
    await setServiceWorkerLanguage('nl');
    expect(w.postMessage).toHaveBeenCalledTimes(1);
    expect(w.register).toHaveBeenCalledWith('/sw.js?lang=nl', { scope: '/' });
    expect(serviceWorkerUrl()).toBe('/sw.js?lang=nl');
    // An unknown language gets the English address.
    expect(serviceWorkerUrl('fr')).toBe('/sw.js');
    expect(serviceWorkerUrl(null)).toBe('/sw.js');
  });
});
