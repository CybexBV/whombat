import { WhombatAvatar } from '@whombat/avatars/react';
import type { AgentFace } from '@whombat/core';
import { Button } from '../../components/Button';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { useWebI18n } from '../../i18n/provider';
import styles from './TakeOverDialog.module.css';

export interface TakeOverDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: { name: string; face?: AgentFace | null };
  branch: string;
  onConfirm: () => void;
}

/**
 * Confirm before taking over a run. Not in the mock: built in the approval modal's language (560px,
 * 64px avatar, mono kicker, 23px question, sf2 explainer, Cancel / primary action).
 */
export function TakeOverDialog({ open, onOpenChange, agent, branch, onConfirm }: TakeOverDialogProps) {
  const { t, tx } = useWebI18n();
  return (
    <Modal open={open} onOpenChange={onOpenChange} width="md">
      <div className={styles.head}>
        <WhombatAvatar size={64} />
        <div className={styles.heading}>
          <SectionLabel tone="mut">{t('runs.takeOverKicker')}</SectionLabel>
          <ModalTitle className={styles.title}>{t('runs.takeOverTitle', { name: agent.name })}</ModalTitle>
        </div>
      </div>
      <ModalDescription className={styles.explainer}>
        {tx('runs.takeOverBody', {
          name: agent.name,
          branch: <span className={styles.branch}>{branch}</span>,
        })}
      </ModalDescription>
      <div className={styles.actions}>
        <ModalClose asChild>
          <Button variant="secondary" size="xl">
            {t('common.cancel')}
          </Button>
        </ModalClose>
        <Button variant="primary" size="xl" padX={20} onClick={onConfirm}>
          {t('runs.takeOver')}
        </Button>
      </div>
    </Modal>
  );
}
