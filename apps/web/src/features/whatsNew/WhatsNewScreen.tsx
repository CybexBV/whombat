import { useRouterState } from '@tanstack/react-router';
import { whatsNewAppOf, whatsNewText } from '@whombat/client/managed';
import { useLocaleWords } from '../../i18n/words';
import { LegalBlocks } from '../../legal/LegalPage';
import legal from '../../legal/LegalPage.module.css';
import { whatsNewMarkdownFor } from './changelog';
import styles from './WhatsNew.module.css';

/**
 * What's new as a page (`/settings/whats-new`): what changed in Whombat lately, in plain words, newest first, for links
 * to it; `?app=home` shows Whombat Home's instead. Inside the app the buttons open it over the page instead
 * (`WhatsNewDialog`). The hosted app also serves it without signing in (`WhatsNewPublicPage`), which is where the phone
 * opens it.
 */
export function WhatsNewScreen() {
  const words = useLocaleWords(whatsNewText);
  const app = whatsNewAppOf(useRouterState({ select: (s) => s.location.searchStr }));
  return (
    <section
      className={styles.scroll}
      data-screen="whats-new"
      data-whats-new-app={app}
      aria-label={words.link}
    >
      <div className={legal.column}>
        <LegalBlocks text={whatsNewMarkdownFor(app)} />
      </div>
    </section>
  );
}
