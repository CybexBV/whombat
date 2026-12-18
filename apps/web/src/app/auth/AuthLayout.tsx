import type { FigureName } from '@whombat/avatars/figures';
import { WhombatAvatar } from '@whombat/avatars/react';
import { WhombatLogo } from '@whombat/brand/logo';
import type { AppProduct } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { DustyFigure } from '../../components/DustyFigure';
import { isHomeProductPath, openedFromHome } from '../../features/homeBoxApp/homeOnlyPath';
import ob from '../../features/onboarding/OnboardingScreen.module.css';
import { LanguageSwitch } from '../../i18n/LanguageSwitch';
import { useWebI18n } from '../../i18n/provider';
import styles from './AuthLayout.module.css';
import { HOME_APP_ICON, HomeBrand } from './HomeBrand';

/** A step of a setup this page is part of, in the aside, as onboarding shows them. */
export interface AuthStep {
  t: string;
  d: string;
  state: 'done' | 'current' | 'todo';
}

export interface AuthLayoutProps {
  /** Mono kicker above the title (`SIGN IN`), like the onboarding's `STEP 1 OF 4`. */
  kicker: string;
  title: ReactNode;
  sub?: ReactNode;
  /** Dusty's tip in the bubble at the bottom of the aside. */
  tip: ReactNode;
  /** The setup's steps in the aside, when this page is one of them. */
  steps?: readonly AuthStep[];
  /**
   * Dusty standing under the tip in place of his head, on a page that is a moment of its own (the first screen, a
   * problem). Decorative: the page's words say what it is.
   */
  figure?: FigureName;
  /**
   * The product the page belongs to. Whombat Home's pages carry its name and its icon, never Whombat's logo or Dusty
   * (Whombat's assistant, whom Home doesn't have). Absent: the product the address says.
   */
  product?: AppProduct;
  children?: ReactNode;
}

/**
 * The product a page's address belongs to: Whombat Home's own pages and sign-in links (`/homebox…`, `/home/…`), and a
 * page both share opened from Home (`?app=home`: adding by code, the account, the phone page); else Whombat.
 */
export function productOfAddress(pathname: string, search: string): AppProduct {
  return isHomeProductPath(pathname) || openedFromHome(search) ? 'home' : 'whombat';
}

function productHere(): AppProduct {
  if (typeof window === 'undefined') return 'whombat';
  return productOfAddress(window.location.pathname, window.location.search);
}

/**
 * Frame for the pages outside a burrow (sign-in, magic-link landing, mobile info). Not mocked: it
 * follows the onboarding screen — side aside with the logo and Dusty's tip, a centred column with a
 * mono kicker, a 44px title and a 17px sub. Whombat Home's pages have Home's name and its icon in the aside.
 */
export function AuthLayout({ kicker, title, sub, tip, steps, figure, product, children }: AuthLayoutProps) {
  const { t } = useWebI18n();
  const home = (product ?? productHere()) === 'home';
  return (
    <div className={styles.page} data-product={home ? 'home' : 'whombat'}>
      <aside className={styles.aside}>
        {home ? <HomeBrand /> : <WhombatLogo variant="lockup" height={23} label="Whombat" />}
        {steps?.length ? (
          <ol
            className={`${ob.steps} ${styles.stepList}`}
            aria-label={t('common.steps')}
            data-testid="auth-steps"
          >
            {steps.map((s, i) => (
              <li
                key={s.t}
                className={ob.step}
                data-static="true"
                data-current={s.state === 'current' || undefined}
                aria-current={s.state === 'current' ? 'step' : undefined}
              >
                <span
                  className={ob.stepDot}
                  data-done={s.state === 'done' || undefined}
                  data-current={s.state === 'current' || undefined}
                >
                  {s.state === 'done' ? '✓' : i + 1}
                </span>
                <span className={ob.stepText}>
                  <span className={ob.stepTitle}>{s.t}</span>
                  <span className={ob.stepDesc}>{s.d}</span>
                </span>
              </li>
            ))}
          </ol>
        ) : null}
        {home ? (
          // Home's tip comes from Home itself: its app icon where Whombat's pages show Dusty.
          <div className={styles.tip}>
            <img className={styles.tipHome} src={HOME_APP_ICON} alt="" width={64} height={64} />
            <p className={styles.bubble}>{tip}</p>
          </div>
        ) : figure ? (
          // The aside is too narrow for the bubble beside a standing Dusty: it sits above him, its corner at his head.
          <div className={styles.tipStanding}>
            <p className={styles.bubble}>{tip}</p>
            <DustyFigure pose={figure} className={styles.tipFigure} />
          </div>
        ) : (
          <div className={styles.tip}>
            <span className={styles.tipAvatar}>
              <WhombatAvatar size={64} eager />
            </span>
            <p className={styles.bubble}>{tip}</p>
          </div>
        )}
      </aside>
      <main className={styles.main}>
        <div className={styles.column}>
          <div className={styles.intro}>
            <span className={styles.kicker}>{kicker}</span>
            <h1 className={styles.title}>{title}</h1>
            {sub && <p className={styles.sub}>{sub}</p>}
          </div>
          {children}
          <LanguageSwitch onlyWhenAsked />
        </div>
      </main>
    </div>
  );
}
