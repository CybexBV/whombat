import './app/strictCsp';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Fonts from this origin in every build (strict CSP, AP-23; no Google Fonts, WE-05).
import './app/fonts/fonts.css';
import './app/global.css';
import { AppBoundary, showBootFailure } from './app/boot/AppBoundary';
import { reloadOnPreloadError } from './app/boot/reloadOnce';
import { watchSignOutElsewhere } from './app/boot/signedOutElsewhere';
import { watchInstallIdentity } from './install/installIdentity';

// A tab still open on an earlier release asks for code files the new release replaced: it reloads once to get the
// current ones, before any of the imports below can fail.
reloadOnPreloadError();

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

/** Kick off the Dutch catalog chunk in parallel with root boot when this browser expects Dutch. */
function wantsDutchEarly(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get('lang')?.trim();
    if (param && param.toLowerCase() !== 'auto') return /^nl\b/i.test(param);
    const override = window.sessionStorage?.getItem('whombat.locale.override');
    if (override) return /^nl\b/i.test(override.trim());
    const stored = window.localStorage?.getItem('whombat.locale');
    if (stored) return /^nl\b/i.test(stored.trim());
    const langs = navigator.languages?.length
      ? navigator.languages
      : navigator.language
        ? [navigator.language]
        : [];
    for (const tag of langs) {
      if (/^nl\b/i.test(tag)) return true;
      if (/^en\b/i.test(tag)) return false;
    }
  } catch {
    // Ignore storage access errors.
  }
  return false;
}

/**
 * Which page this is (hermes-engine-app.md AP-5322): fixture mode's burrow app on the in-memory box; the box's own page
 * (`box`: its direct socket, no control); or the hosted app (`hosted`: the cloud account, then the box directly or
 * through the relay). Each loads only its own code.
 */
async function start(target: HTMLElement) {
  // The hosted app is two products on one origin: on Home's pages the browser installs Whombat Home, elsewhere Whombat.
  // The box's own page is only ever its Whombat.
  if (import.meta.env.VITE_FIXTURES || import.meta.env.VITE_WHOMBAT_TARGET === 'hosted')
    watchInstallIdentity();
  // A shared link's page (share-links.md): its own small page, before anything of the app or its session loads.
  if (
    /^\/s\/shr_/.test(window.location.pathname) &&
    (import.meta.env.VITE_FIXTURES || import.meta.env.VITE_WHOMBAT_TARGET === 'hosted')
  ) {
    const { startSharedPage } = await import('./share/mount');
    await startSharedPage(target, { fixtures: Boolean(import.meta.env.VITE_FIXTURES) });
    return;
  }
  // Signing out in another tab or window of either product starts this page again, signed out, where it is; before
  // anything below opens a session, so a sign-out while this page starts is never missed.
  if (import.meta.env.VITE_WHOMBAT_TARGET === 'hosted' && !import.meta.env.VITE_FIXTURES)
    watchSignOutElsewhere();
  // A tapped message from a Whombat Home box opens that Home box's pages, before any app reads the address.
  if (/[?&]push=/.test(window.location.search)) {
    await import('./features/homeBoxApp/homeNotify').then(
      (m) => m.openHomePushTap(),
      () => false,
    );
  }
  // Start downloading the Dutch catalog and Chat screen chunk in parallel with the app root.
  const dutchWarmup = wantsDutchEarly() ? import('./i18n/nl').catch(() => undefined) : null;
  const p = window.location.pathname;
  if (p === '/' || p === '/chat' || p === '/feedback') {
    void import('./features/chats/ChatRoomScreen').catch(() => undefined);
  }
  if (import.meta.env.VITE_FIXTURES) {
    // Imported here, not at the top: a static import would put the whole app in every page's first chunk, also where
    // fixture mode is compiled out.
    const { App } = await import('./app/App');
    void dutchWarmup;
    createRoot(target).render(
      <StrictMode>
        <AppBoundary>
          <App />
        </AppBoundary>
      </StrictMode>,
    );
    return;
  }
  if (import.meta.env.VITE_WHOMBAT_TARGET === 'hosted') {
    const [{ ManagedApp }, { loadEnvironment }] = await Promise.all([
      import('./managed/ManagedRoot'),
      import('./managed/connect'),
    ]);
    void dutchWarmup;
    const env = await loadEnvironment();
    createRoot(target).render(
      <StrictMode>
        <AppBoundary>
          <ManagedApp env={env} />
        </AppBoundary>
      </StrictMode>,
    );
    return;
  }
  const [{ BoxRoot }, { loadBoxEnvironment }, { WebI18nProvider, loadDutch }] = await Promise.all([
    import('./managed/BoxRoot'),
    import('./managed/boxEnv'),
    import('./i18n/provider'),
  ]);
  if (dutchWarmup) void loadDutch().catch(() => undefined);
  const env = await loadBoxEnvironment();
  createRoot(target).render(
    <StrictMode>
      <AppBoundary>
        <WebI18nProvider>
          <BoxRoot env={env} />
        </WebI18nProvider>
      </AppBoundary>
    </StrictMode>,
  );
}

// A start that fails (its code or the box's environment couldn't load) shows the error page, never a blank page.
void start(root).catch((error: unknown) => showBootFailure(root, error));
