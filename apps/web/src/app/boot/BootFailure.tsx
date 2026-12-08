/**
 * What the page shows when the app itself couldn't start or crashed outside its router (whose own error page covers
 * the screens): the error page's words and a button that loads the page again, never a blank page. Loaded only when
 * it's needed (`AppBoundary`, `main.tsx`), so the page's first chunk stays small.
 */
import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useWebI18n, WebI18nProvider } from '../../i18n/provider';
import { AuthLayout } from '../auth/AuthLayout';
import loginStyles from '../auth/AuthLayout.module.css';

/** Loads the page again from the start. */
function reloadPage() {
  window.location.reload();
}

function BootFailurePage({ onReload }: { onReload: () => void }) {
  const { t } = useWebI18n();
  return (
    <AuthLayout
      kicker={t('errorPage.kicker')}
      title={t('errorPage.title')}
      sub={t('errorPage.sub')}
      tip={t('errorPage.tip')}
      figure="unplugged"
    >
      <div className={loginStyles.actions}>
        <button type="button" className={loginStyles.inlineLink} onClick={onReload}>
          {t('common.tryAgain')}
        </button>
      </div>
    </AuthLayout>
  );
}

/**
 * The error page with its reload button, in the language the page would have shown. It has a language provider of its
 * own: what failed may be the app's provider.
 */
export function BootFailure({ onReload = reloadPage }: { onReload?: () => void }) {
  return (
    <WebI18nProvider>
      <BootFailurePage onReload={onReload} />
    </WebI18nProvider>
  );
}

/** Draws `BootFailure` into the page's root, for an app that couldn't start at all. */
export function renderBootFailure(target: HTMLElement): Root {
  const root = createRoot(target);
  root.render(
    <StrictMode>
      <BootFailure />
    </StrictMode>,
  );
  return root;
}
