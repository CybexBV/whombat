import { useQuery } from '@tanstack/react-query';
import { whatsNewText } from '@whombat/client/managed';
import type { AppProduct } from '@whombat/protocol/session';
import { useMemo } from 'react';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { Modal, ModalClose, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import { LegalBlocks } from '../../legal/LegalPage';
import legal from '../../legal/LegalPage.module.css';
import { whatsNewFor } from './audience';
import { WHATS_NEW_SOURCE } from './changelog';
import { fetchWhatsNew, whatsNewReadsFresh } from './freshPage';
import { withoutTitle } from './markdown';
import styles from './WhatsNew.module.css';

/**
 * What's new over the page it was opened from (`?whatsNew=1`, or Whombat Home's Settings): the changelog in a window,
 * so reading it doesn't leave the screen. It shows `app`'s lines and the shared ones (Whombat's when none is named). On
 * the box's own page it shows the notes the box serves now (`whatsNewReadsFresh`); until they arrive, or when they
 * can't be read, the ones this page was built with.
 */
export function WhatsNewDialog({
  open,
  onOpenChange,
  app = 'whombat',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  app?: AppProduct;
}) {
  const words = useLocaleWords(whatsNewText);
  const { t } = useWebI18n();
  const fresh = useQuery({
    queryKey: ['whats-new', 'served'],
    queryFn: fetchWhatsNew,
    enabled: open && whatsNewReadsFresh(),
    staleTime: 0,
    retry: false,
  });
  const text = useMemo(
    () => withoutTitle(whatsNewFor(fresh.data ?? WHATS_NEW_SOURCE, app)),
    [fresh.data, app],
  );
  return (
    <Modal open={open} onOpenChange={onOpenChange} width="lg" padded={false} className={styles.dialog}>
      <div className={styles.dialogHead}>
        <ModalTitle className={styles.dialogTitle}>{words.link}</ModalTitle>
        <ModalClose asChild>
          <IconButton label={t('common.close')}>
            <Icon name="close" size={16} />
          </IconButton>
        </ModalClose>
      </div>
      <div className={styles.dialogBody} data-screen="whats-new" data-whats-new-app={app}>
        <div className={legal.column}>
          <LegalBlocks text={text} />
        </div>
      </div>
    </Modal>
  );
}
