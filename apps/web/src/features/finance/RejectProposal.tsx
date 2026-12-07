/** *Reject* on a document's draft (under its page's ⋯), with the owner's reason when they give one. */
import { useFinanceChange } from '@whombat/client/finance/react';
import type { FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useFinanceFormat } from './format';
import { FinanceModal, fin, Refusal } from './parts';

const f = api.finance;

export function RejectProposal({
  burrow,
  proposal: given,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  onClose: () => void;
}) {
  const { t } = useFinanceFormat();
  // The draft as the form opened it: a newer one read meanwhile makes the rejection stale, never rejects it unseen.
  const [proposal] = useState(given);
  const reject = useFinanceChange(burrow, f.proposalsReject);
  const [reason, setReason] = useState('');
  return (
    <FinanceModal onClose={onClose} title={t('fin.dos.rejectTitle')}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          reject.mutate(
            {
              params: { proposalId: proposal.id },
              body: {
                expectedVersion: proposal.version,
                ...(reason.trim() ? { reason: reason.trim() } : {}),
              },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <div className={fin.fld}>
          <label htmlFor="fin-reject-why">{t('fin.dos.rejectReason')}</label>
          <textarea
            id="fin-reject-why"
            className={fin.inp}
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <Refusal error={reject.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={reject.isPending}>
            {t('fin.dos.reject')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
