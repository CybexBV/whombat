/**
 * The accountant's documents in React (Whombat docs/decisions/finance.md, “The accountant's documents”): a business's
 * documents with what Finance found in them, the files that wait for their business, one file with its facts, a ZIP
 * under review, the owner's presses, and adding files. A read is read again every moment while the box still reads a
 * file or a ZIP; every change reads every Finance read again once it is done (`useFinanceChange`). Only the owner asks,
 * of a box at `FINANCE_ACCOUNTANT_MINOR` or later (`financeAccountantOn`). Works in React DOM and React Native.
 */
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@whombat/core/contracts';
import { useMemo } from 'react';
import type { CommitResult } from '../http/types';
import { invalidateFinance } from '../query/finance';
import { useWhombat } from '../react/context';
import { queryHook } from '../react/queries';
import type { ChunkSource, UploadProgress } from '../session/types';
import {
  type AccountantUploaded,
  accountantReading,
  accountantUploaded,
  accountantUploadPurpose,
  batchBusy,
} from './accountant';
import { useFinanceChange } from './react';

const f = api.finance;

/** Reads stay fresh for half a minute: `finance.changed` reads them again when the books move. */
const FRESH_MS = 30_000;
/** How often a read is repeated while the box still reads a file or a ZIP. */
const READING_POLL_MS = 1500;

const useList = queryHook(f.accountant);
const useHeld = queryHook(f.accountantHeld);
const useFile = queryHook(f.accountantFile);
const useBatch = queryHook(f.accountantBatch);

/** A business's documents from its accountant, one fiscal year or every year (null waits). */
export function useFinanceAccountant(
  burrow: string,
  administrationId: string | null | undefined,
  fiscalYear?: number | null,
) {
  return useList(
    administrationId
      ? { params: { burrow }, query: { administrationId, ...(fiscalYear ? { fiscalYear } : {}) } }
      : null,
    {
      retry: false,
      staleTime: FRESH_MS,
      refetchInterval: (q) => (accountantReading(q.state.data) ? READING_POLL_MS : false),
    },
  );
}

/** The documents that wait for the owner to choose their business (false waits). */
export function useFinanceAccountantHeld(burrow: string, enabled: boolean) {
  return useHeld(enabled ? { params: { burrow }, query: { limit: 200 } } : null, {
    retry: false,
    staleTime: FRESH_MS,
  });
}

/** One of the accountant's documents with its facts, related files and findings (null waits). */
export function useFinanceAccountantFile(burrow: string, fileId: string | null | undefined) {
  return useFile(fileId ? { params: { burrow, fileId } } : null, {
    retry: false,
    staleTime: FRESH_MS,
    refetchInterval: (q) => (q.state.data?.file.readState === 'reading' ? READING_POLL_MS : false),
  });
}

/** A ZIP under review, read again every moment while the box reads it or adds its files (null waits). */
export function useFinanceAccountantBatch(burrow: string, batchId: string | null | undefined) {
  return useBatch(batchId ? { params: { burrow, batchId } } : null, {
    retry: false,
    staleTime: 0,
    refetchInterval: (q) => {
      const status = q.state.data?.batch.status;
      return status && batchBusy(status) ? READING_POLL_MS : false;
    },
  });
}

/** The owner's answer about one file (its business, what it is, its period, AI, private, removed). */
export function useFinanceAccountantFileAct(burrow: string) {
  return useFinanceChange(burrow, f.accountantFileAct);
}

/** The owner's press on a finding: its suggestion, putting it away, or bringing it back. */
export function useFinanceAccountantFindingAct(burrow: string) {
  return useFinanceChange(burrow, f.accountantFindingAct);
}

/** Save, Add or Drop for a ZIP under review. */
export function useFinanceAccountantBatchDecide(burrow: string) {
  return useFinanceChange(burrow, f.accountantBatchDecide);
}

export interface AccountantUploadOptions {
  /** The business it was added in: a hint for which business it is, never a decision. */
  administrationId?: string | undefined;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
}

function okOrThrow<T>(result: CommitResult<T>): T {
  if (result.status === 'ok') return result.data;
  throw new Error(result.status === 'blocked' ? result.message : 'That needs an approval first.');
}

/**
 * Adds one file from the accountant: reserves it (`finance.documentsUpload`, purpose `accountant`, or `accountant_zip`
 * for a ZIP, which the box holds apart for the owner's review), sends the bytes over the session and reads what it
 * became from the stream's end.
 */
export async function uploadAccountantDocument(
  client: ReturnType<typeof useWhombat>['client'],
  burrow: string,
  source: ChunkSource,
  options: AccountantUploadOptions = {},
): Promise<AccountantUploaded> {
  const purpose = accountantUploadPurpose(source);
  const { upload } = okOrThrow(
    await client.request(f.documentsUpload, {
      params: { burrow },
      body: {
        name: source.name.slice(0, 255) || 'document',
        size: source.size,
        purpose,
        ...(options.administrationId ? { administrationId: options.administrationId } : {}),
      },
      ...(options.signal && { signal: options.signal }),
    }),
  );
  if (upload.status === 'stored') return accountantUploaded(purpose, upload, undefined);
  const output = await client.session.upload(
    { type: 'finance-document', burrow, uploadId: upload.id },
    source,
    {
      ...(options.signal && { signal: options.signal }),
      ...(options.onProgress && { onProgress: options.onProgress }),
    },
  );
  return accountantUploaded(purpose, upload, output);
}

/** Adding the accountant's files from a screen: every Finance read is read again once one is in. */
export function useAccountantUpload(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMemo(
    () => ({
      upload: async (source: ChunkSource, options: AccountantUploadOptions = {}) => {
        try {
          return await uploadAccountantDocument(client, burrow, source, options);
        } finally {
          invalidateFinance(qc);
        }
      },
    }),
    [client, burrow, qc],
  );
}
