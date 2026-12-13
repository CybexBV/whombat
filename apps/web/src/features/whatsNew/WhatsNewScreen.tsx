import { whatsNewText } from '@whombat/client/managed';
import { useLocaleWords } from '../../i18n/words';
import { LegalBlocks } from '../../legal/LegalPage';
import legal from '../../legal/LegalPage.module.css';
import { WHATS_NEW_MARKDOWN } from './changelog';
import styles from './WhatsNew.module.css';

/**
 * What's new as a page (`/settings/whats-new`): what changed in Whombat lately, in plain words, newest first, for links
 * to it. Inside the app the buttons open it over the page instead (`WhatsNewDialog`). The hosted app also serves it
 * without signing in (ManagedRoot), which is where the phone opens it.
 */
export function WhatsNewScreen() {
  const words = useLocaleWords(whatsNewText);
  return (
    <section className={styles.scroll} data-screen="whats-new" aria-label={words.link}>
      <div className={legal.column}>
        <LegalBlocks text={WHATS_NEW_MARKDOWN} />
      </div>
    </section>
  );
}
