import { type FinanceUploaded, useFinanceDocument, useFinanceDossier } from '@whombat/client/finance/react';
import { useEffect, useState } from 'react';

/** Follow intake for a short time. A slow read can finish in Documents without keeping the tab polling forever. */
export function useUploadedInvoice(burrow: string, sent: FinanceUploaded | null) {
  const [paused, setPaused] = useState(false);
  const documentId = sent?.documentId;
  const doc = useFinanceDocument(documentId ? { params: { burrow, documentId } } : null, {
    refetchInterval: (q) => (paused || q.state.error || q.state.data?.dossierIds.length ? false : 2000),
  });
  const dossierId = doc.data?.dossierIds[0];
  const read = useFinanceDossier(dossierId ? { params: { burrow, dossierId } } : null, {
    refetchInterval: (q) =>
      !paused && !q.state.error && q.state.data?.dossier.status === 'new' && !q.state.data.dossier.problem
        ? 2000
        : false,
  });
  const dossier = read.data?.dossier ?? null;
  const waiting = !!documentId && (!dossier || (dossier.status === 'new' && !dossier.problem));
  useEffect(() => {
    setPaused(false);
    if (!documentId || !waiting) return;
    const timer = window.setTimeout(() => setPaused(true), 60000);
    return () => window.clearTimeout(timer);
  }, [documentId, waiting]);
  return { dossier, waiting, delayed: waiting && (paused || !!doc.error || !!read.error) };
}
