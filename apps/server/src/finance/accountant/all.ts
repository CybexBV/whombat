/** Every command of the accountant's documents, registered with Finance's own (`../commands/documents.ts`). */
import {
  financeAccountantBatchDecide,
  financeAccountantBatchExpire,
  financeAccountantBatchFinish,
  financeAccountantBatchOpen,
  financeAccountantBatchReviewed,
  financeAccountantBatchStore,
} from './batches';
import { financeAccountantFileAct, financeAccountantFindingAct } from './commands';
import { financeAccountantStoreRead } from './store';

export const FINANCE_ACCOUNTANT_COMMANDS = [
  financeAccountantStoreRead,
  financeAccountantBatchOpen,
  financeAccountantBatchReviewed,
  financeAccountantBatchDecide,
  financeAccountantBatchStore,
  financeAccountantBatchFinish,
  financeAccountantBatchExpire,
  financeAccountantFileAct,
  financeAccountantFindingAct,
];
