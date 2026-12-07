/**
 * Whombat Finance in React (Whombat docs/decisions/finance.md): a hook per read, one way to change something, approving
 * and reversing with a key per attempt, uploading a document, a report as CSV and an original's bytes. Only the box's
 * owner asks, and only of a box that speaks Finance (`useFinanceStatus` decides). Every change refetches every Finance
 * read once it is done, as `finance.changed` does for the other devices; a change refused as stale puts the object as it
 * is now in the cache, so the screen shows it. Works in React DOM and React Native.
 */
import {
  type InfiniteData,
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  FinanceAdministration,
  FinanceDossier,
  FinanceProposal,
  FinanceYearEnd,
  ImportKind,
  VatCode,
} from '@whombat/core';
import {
  type AnyEndpoint,
  api,
  type FinanceArchiveFolder,
  type FinanceBookPairBody,
  FinanceDocumentStored,
  type FinanceProposalPosted,
  type FinanceUploadPurpose,
} from '@whombat/core/contracts';
import { useMemo, useRef } from 'react';
import type { CallInput, CommitResult, ResponseData } from '../http/types';
import { invalidateFinance } from '../query/finance';
import { endpointKey, parseKey } from '../query/keys';
import { useWhombat } from '../react/context';
import { type QueryHookOptions, queryHook } from '../react/queries';
import { type ChunkSource, StreamError, type UploadProgress } from '../session/types';
import {
  attemptKeys,
  type FinanceChart,
  type FinanceOpenItems,
  financeRefusal,
  loadFinanceChart,
  loadFinanceOpenItems,
} from './index';

const f = api.finance;

/** Reads stay fresh for half a minute: `finance.changed` refetches them when the books move. */
const FRESH_MS = 30_000;

function read<E extends AnyEndpoint>(ep: E) {
  const hook = queryHook(ep);
  return (input: Parameters<typeof hook>[0], options?: QueryHookOptions<E>) =>
    hook(input, { retry: false, staleTime: FRESH_MS, ...options });
}

export const useFinanceAdministrations = read(f.administrationsList);
export const useFinanceAdministration = read(f.administrationsGet);
export const useFinanceAiReadingModels = read(f.aiReadingModels);
export const useFinanceAccounts = read(f.accountsList);
/** A Dutch address at a postcode and house number, from the address register (null input waits). */
export const useFinanceAddress = read(f.addressFind);

/**
 * A business's whole chart of accounts (`finance.accountsList`, every page; `loadFinanceChart`): what a screen offers
 * to choose from, so an account past the first 200 can be chosen too. Null waits. Kept under the list's own name, so
 * `finance.changed` and every change read it again like any Finance read.
 */
export function useFinanceChart(burrow: string, administrationId: string | null | undefined) {
  const { client } = useWhombat();
  const params = { burrow, administrationId: administrationId ?? '' };
  return useQuery<FinanceChart, Error>({
    queryKey: [...endpointKey(f.accountsList, { params }), 'all'],
    enabled: !!administrationId,
    retry: false,
    staleTime: FRESH_MS,
    queryFn: ({ signal }) =>
      loadFinanceChart(async (cursor) =>
        okOrThrow(
          await client.request(f.accountsList, {
            params,
            query: { limit: 200, ...(cursor ? { cursor } : {}) },
            signal,
          }),
        ),
      ),
  });
}

export const useFinanceBankAccounts = read(f.bankAccountsList);
export const useFinancePeriods = read(f.periodsList);
export const useFinanceDocument = read(f.documentsGet);
export const useFinanceDocumentContent = read(f.documentsContent);
export const useFinanceDossiers = read(f.dossiersList);
/** Files → Finance: every business with documents, by year and folder, with counts (null waits). */
export const useFinanceArchive = read(f.archiveTree);
export const useFinanceDossier = read(f.dossiersGet);
export const useFinanceQuestions = read(f.questionsList);
/** Everything that waits for the owner, one item per subject (a box at `FINANCE_TODO_MINOR` or later). */
export const useFinanceTodo = read(f.todo);
/** How each business is doing (a box at `FINANCE_TODO_MINOR` or later). */
export const useFinanceOverview = read(f.overview);
export const useFinanceProposals = read(f.proposalsList);
export const useFinanceProposal = read(f.proposalsGet);
export const useFinanceEntries = read(f.entriesList);
export const useFinanceEntry = read(f.entriesGet);
export const useFinanceStatements = read(f.bankStatements);
export const useFinanceBankLines = read(f.bankLines);
export const useFinanceBankPayItems = read(f.bankPayItems);
export const useFinanceBankAnswers = read(f.bankAnswers);
/** The owner's rules for parties' payments, and what they booked (from the payment rules minor). */
export const useFinanceBankRules = read(f.bankRules);
export const useFinanceImports = read(f.importsList);
export const useFinancePayrollRuns = read(f.payrollRuns);
export const useFinanceTrialBalance = read(f.reportsTrialBalance);
export const useFinanceLedger = read(f.reportsLedger);
export const useFinanceOpenItems = read(f.reportsOpenItems);

/**
 * A business's open items today, every page (`loadFinanceOpenItems`): what a screen counts and adds up, so its totals
 * cover more than the first 200. Null waits. Kept under the list's own name, so `finance.changed` and every change read
 * it again like any Finance read.
 */
export function useFinanceAllOpenItems(burrow: string, administrationId: string | null | undefined) {
  const { client } = useWhombat();
  const params = { burrow };
  const query = { administrationId: administrationId ?? '' };
  return useQuery<FinanceOpenItems, Error>({
    queryKey: [...endpointKey(f.reportsOpenItems, { params, query }), 'all'],
    enabled: !!administrationId,
    retry: false,
    staleTime: FRESH_MS,
    queryFn: ({ signal }) =>
      loadFinanceOpenItems(async (cursor) =>
        okOrThrow(
          await client.request(f.reportsOpenItems, {
            params,
            query: { ...query, limit: 200, ...(cursor ? { cursor } : {}) },
            signal,
          }),
        ),
      ),
  });
}
export const useFinanceVat = read(f.reportsVat);
export const useFinanceIcpReport = read(f.reportsIcp);
export const useFinanceThresholdsReport = read(f.reportsThresholds);
export const useFinanceAccountantReport = read(f.reportsAccountant);
/** A business's year-end checklists (a box at `FINANCE_YEAR_END_MINOR` or later). */
export const useFinanceYearEnd = read(f.yearEnd);
export const useFinanceDeadlines = read(f.deadlinesList);
/** A VAT return's filing: what waits before *Filed*, the settlement it drafts, and once filed its payment (minor 72). */
export const useFinanceVatFiling = read(f.vatFiling);
/** The provisional assessments *Keep aside for tax* counts (minor 72). */
export const useFinanceTaxAssessments = read(f.taxAssessments);
/** The day a purchase document arrived, which decides its VAT return, and the day it is booked on (minor 72). */
export const useFinanceDossierArrival = read(f.dossierArrival);

/** A Finance list shown a page at a time with Show more (`useFinancePages`). */
export interface FinancePages<T> {
  /** The pages shown, one chain from the first; none until the first page came. */
  pages: readonly T[];
  /** The first page came (it may hold nothing). */
  loaded: boolean;
  /** Why the list couldn't be read. */
  error: Error | null;
  /** The box says there is more after the last page shown. */
  hasMore: boolean;
  /** Show more waits: a page of the chain, or the whole chain after a change, is being read. */
  busy: boolean;
  /** Read the page after the last one shown; nothing while any page of the chain is being read. */
  more: () => void;
}

const NO_PAGES: readonly never[] = [];

/**
 * A Finance list a screen shows a page at a time with Show more (the Documents, Questions and Journal lists, the Bank's
 * lines to book, an account's ledger, a VAT return's lines to review): the pages shown are one chain from the first
 * page, each read from the cursor the page before it gives (`next`). When the books change the whole chain is read
 * again from its first page, each page from the cursor the page before it gives now, and shown at once: a row that
 * moved across a page boundary (a line booked, one backdated near the top) is neither shown twice nor skipped. Show
 * more never interrupts that: while anything of the chain is being read it waits (`busy`) and does nothing, since a
 * next page read meanwhile would cancel the new chain and add a page from a cursor that no longer holds. Another query
 * (a business, a period, a search) is another chain, starting at its first page. Kept under the list's own name, so
 * `finance.changed` reads it again too.
 */
export function useFinancePages<E extends PagedRead>(
  ep: E,
  input: { params: CallInput<E>['params']; query: Omit<CallInput<E>['query'], 'cursor'> } | null,
  next: (page: ResponseData<E>) => string | null | undefined,
  options: { keepPrevious?: boolean } = {},
): FinancePages<ResponseData<E>> {
  const { client } = useWhombat();
  const key = input ? endpointKey(ep, input as never) : endpointKey(ep, { params: {} } as never);
  const query = useInfiniteQuery<
    ResponseData<E>,
    Error,
    InfiniteData<ResponseData<E>, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: [...key, 'pages'],
    enabled: !!input,
    retry: false,
    staleTime: FRESH_MS,
    initialPageParam: undefined,
    // A search typed letter by letter keeps the rows it had in sight until the new ones came.
    ...(options.keepPrevious ? { placeholderData: keepPreviousData } : {}),
    getNextPageParam: (page) => next(page) ?? undefined,
    queryFn: async ({ pageParam, signal }) => {
      const query = { ...(input?.query as object), ...(pageParam ? { cursor: pageParam } : {}) };
      return okOrThrow(await client.request(ep, { ...input, query, signal } as unknown as CallInput<E>));
    },
  });
  const { isFetching, fetchNextPage } = query;
  return {
    pages: query.data?.pages ?? NO_PAGES,
    loaded: query.data !== undefined,
    error: query.error,
    hasMore: query.hasNextPage,
    busy: isFetching,
    // `cancelRefetch: false` as well: a click that lands before the screen knows a read began joins that read.
    more: () => {
      if (!isFetching) void fetchNextPage({ cancelRefetch: false });
    },
  };
}

/** The reads `useFinancePages` pages through. */
type PagedRead =
  | typeof f.bankLines
  | typeof f.reportsLedger
  | typeof f.reportsVat
  | typeof f.dossiersList
  | typeof f.questionsList
  | typeof f.todo
  | typeof f.entriesList
  | typeof f.proposalsList
  | typeof f.archiveList
  | typeof f.bankRuleBooked;
export const useFinanceComparison = read(f.reportsComparison);

/**
 * What the owner's rules booked, newest first, a page at a time with Show more (session minor 107): since a day, or every
 * booking without one.
 */
export function useFinanceRuleBooked(burrow: string, query: { since?: string; administrationId?: string }) {
  return useFinancePages(f.bankRuleBooked, { params: { burrow }, query }, (page) => page.nextCursor);
}

/** One folder of Files → Finance, newest day first, a page at a time with Show more (null waits). */
export function useFinanceArchiveFolder(
  burrow: string,
  at: { administrationId: string | null; year: number; folder: FinanceArchiveFolder } | null,
) {
  return useFinancePages(
    f.archiveList,
    at
      ? {
          params: { burrow },
          query: {
            ...(at.administrationId ? { administrationId: at.administrationId } : { staging: true }),
            year: at.year,
            folder: at.folder,
            limit: 100,
          },
        }
      : null,
    (page) => page.nextCursor,
  );
}
export const useFinanceMailSources = read(f.mailSourcesList);
/** The owner's bank links and where each account stands (session minor 65); changes go through `useFinanceChange`. */
export const useFinanceBankLinks = read(f.bankLinks);
export const useFinanceMailFolders = read(f.mailSourcesFolders);

const useMailTrialQuery = queryHook(f.mailSourcesTrialGet);

/** How often a mailbox's test run is read again while it reads. */
const MAIL_TRIAL_POLL_MS = 1000;

/** A mailbox's test run (session minor 35), read again every moment while it reads, quiet once it ended. */
export function useFinanceMailTrial(burrow: string, trialId: string | null | undefined) {
  return useMailTrialQuery(trialId ? { params: { burrow, trialId } } : null, {
    retry: false,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.trial.status === 'reading' ? MAIL_TRIAL_POLL_MS : false),
  });
}

/**
 * Starts or stops a mailbox's test run. It changes nothing in Finance, so unlike `useFinanceChange` nothing is read
 * again after it.
 */
export function useFinanceMailTrialCall<E extends typeof f.mailSourcesTrial | typeof f.mailSourcesTrialStop>(
  burrow: string,
  ep: E,
) {
  const { client } = useWhombat();
  return useMutation<
    ResponseData<E>,
    Error,
    Omit<CallInput<E>, 'params'> & { params?: Partial<CallInput<E>['params']> }
  >({
    mutationFn: async (input) => {
      const call = { ...input, params: { burrow, ...(input.params ?? {}) } } as unknown as CallInput<E>;
      return okOrThrow(await client.request(ep, call));
    },
  });
}

const useImportQuery = queryHook(f.importsGet);

/** How often a running import is read again while its page is open. */
const IMPORT_POLL_MS = 1500;

/** One import, read again every moment while it runs (its progress), quiet once it is done or failed. */
export function useFinanceImport(burrow: string, importId: string | null | undefined) {
  return useImportQuery(importId ? { params: { burrow, importId } } : null, {
    retry: false,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.import.status === 'running' ? IMPORT_POLL_MS : false),
  });
}

/** The data of an answer; an approval or a block (Finance has neither today) as an error. */
function okOrThrow<T>(result: CommitResult<T>): T {
  if (result.status === 'ok') return result.data;
  throw new Error(result.status === 'blocked' ? result.message : 'That needs an approval first.');
}

/**
 * A stale change's object as the box has it now, put where its page reads it (`details.current`): the dossier, the
 * proposal or the administration. Anything else is simply read again.
 */
export function putFinanceCurrent(
  qc: QueryClient,
  burrow: string,
  endpointId: string,
  current: unknown,
): void {
  if (!current || typeof current !== 'object') return;
  const obj = current as { id?: unknown };
  if (typeof obj.id !== 'string') return;
  if (endpointId.startsWith('finance.dossiers')) {
    qc.setQueryData(endpointKey(f.dossiersGet, { params: { burrow, dossierId: obj.id } }), {
      dossier: current as FinanceDossier,
    });
  } else if (endpointId.startsWith('finance.proposals')) {
    qc.setQueryData(endpointKey(f.proposalsGet, { params: { burrow, proposalId: obj.id } }), {
      proposal: current as FinanceProposal,
    });
  } else if (endpointId === 'finance.administrationsUpdate' || endpointId === 'finance.korEnd') {
    qc.setQueryData(
      endpointKey(f.administrationsGet, { params: { burrow, administrationId: obj.id } }),
      (old: ResponseData<typeof f.administrationsGet> | undefined) =>
        old ? { ...old, administration: current as FinanceAdministration } : old,
    );
  }
}

/** The cached year-end lists of one business, whatever Reports' period. */
const yearEndListsOf =
  (burrow: string, administrationId: string) =>
  (q: { queryKey: readonly unknown[] }): boolean => {
    const key = parseKey(q.queryKey);
    return (
      key?.endpointId === f.yearEnd.id &&
      key.params.burrow === burrow &&
      key.query.administrationId === administrationId
    );
  };

/**
 * A year-end checklist as the box has it now (a save's answer, a stale refusal's), put in every list of its business
 * that holds its year: the card shows it at once instead of the list from before while that is read again. Never over
 * a later version already there: an answer that took long can come after a newer read. A save's answer doesn't replace
 * a copy of its own version either: that version is the save's, so the copy was read after the save and knows as much
 * or more (a legal form changed since, a new posting). A refusal's checklist replaces one of its version, as the newer
 * of the two in all likelihood (the save it answers was sent after that list was read). Gives the checklist the lists
 * hold for the year after it, the newest when they differ, or this one when no list holds the year.
 */
export function putFinanceYearEnd(
  qc: QueryClient,
  burrow: string,
  checklist: FinanceYearEnd,
  from: 'save' | 'refusal',
): FinanceYearEnd {
  let held = checklist;
  qc.setQueriesData<ResponseData<typeof f.yearEnd>>(
    { predicate: yearEndListsOf(burrow, checklist.administrationId) },
    (old) =>
      old && {
        ...old,
        checklists: old.checklists.map((c) => {
          if (c.administrationId !== checklist.administrationId || c.fiscalYear !== checklist.fiscalYear)
            return c;
          const keep = c.version > checklist.version || (from === 'save' && c.version === checklist.version);
          if (keep && c.version >= held.version) held = c;
          return keep ? c : checklist;
        }),
      },
  );
  return held;
}

/**
 * Waits until a business's year-end lists on screen are read again after a change: the read the change started when one
 * is on its way, else one of their own. A handover can take a checklist off a list, and its card with it.
 */
export async function rereadFinanceYearEnd(
  qc: QueryClient,
  burrow: string,
  administrationId: string,
): Promise<void> {
  await qc.refetchQueries(
    { predicate: yearEndListsOf(burrow, administrationId), type: 'active' },
    { cancelRefetch: false },
  );
}

/** The changes a screen makes: any Finance endpoint that changes something. */
type ChangeEndpoint = (typeof f)[keyof typeof f] & { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' };

/**
 * One kind of change (`ep`), with its pending state and error. Done or refused, every Finance read is read again; a
 * stale refusal first puts the object as it is now in the cache (`putFinanceCurrent`), and the error says `stale`
 * (`financeRefusal`).
 */
export function useFinanceChange<E extends ChangeEndpoint>(burrow: string, ep: E) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    ResponseData<E>,
    Error,
    Omit<CallInput<E>, 'params'> & { params?: Partial<CallInput<E>['params']> }
  >({
    mutationFn: async (input) => {
      const call = { ...input, params: { burrow, ...(input.params ?? {}) } } as unknown as CallInput<E>;
      return okOrThrow(await client.request(ep, call));
    },
    onError: (error) => {
      const refusal = financeRefusal(error);
      if (refusal?.code === 'stale' && refusal.current !== undefined)
        putFinanceCurrent(qc, burrow, ep.id, refusal.current);
    },
    onSettled: () => invalidateFinance(qc),
  });
}

/**
 * Approve and book a proposal (`finance.proposalsApprove`). Each attempt has its own key, kept for every try of the
 * same proposal at the same version, so pressing twice or trying again after a lost answer posts once; a new key once it
 * went through or once the proposal changed.
 */
export type ApproveProposalInput = Pick<FinanceProposal, 'id' | 'version'> & {
  /** Sent by *Book all* from the Finance guards minor: one press id per press, re-checking live `look` under lock. */
  bookAll?: { pressId: string } | undefined;
};

export function useApproveProposal(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const keys = useRef(attemptKeys()).current;
  return useMutation<FinanceProposalPosted, Error, ApproveProposalInput>({
    mutationFn: async (proposal) => {
      const idempotencyKey = keys.for(
        `${proposal.id}:${proposal.version}${proposal.bookAll ? `:ba:${proposal.bookAll.pressId}` : ''}`,
      );
      const answer = okOrThrow(
        await client.request(f.proposalsApprove, {
          params: { burrow, proposalId: proposal.id },
          body: {
            expectedVersion: proposal.version,
            idempotencyKey,
            ...(proposal.bookAll ? { bookAll: proposal.bookAll } : {}),
          },
        }),
      );
      keys.done();
      return answer;
    },
    onError: (error) => {
      const refusal = financeRefusal(error);
      if (refusal?.code === 'stale' && refusal.current !== undefined)
        putFinanceCurrent(qc, burrow, f.proposalsApprove.id, refusal.current);
      // A refusal is final for this attempt: the next press is a new attempt.
      if (refusal) keys.done();
    },
    onSettled: () => invalidateFinance(qc),
  });
}

/**
 * Book a payment and the one invoice it pays in one tap (`finance.bookPair`, from session minor 86): the invoice's
 * draft first when it isn't booked, then the payment. A key per attempt, as approving has.
 */
export type BookPairInput = { bankLineId: string } & Pick<FinanceBookPairBody, 'proposal' | 'item'>;

export function useBookPair(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const keys = useRef(attemptKeys()).current;
  return useMutation<ResponseData<typeof f.bookPair>, Error, BookPairInput>({
    mutationFn: async ({ bankLineId, proposal, item }) => {
      const idempotencyKey = keys.for(
        `${bankLineId}:${proposal ? `${proposal.id}:${proposal.expectedVersion}` : `${item?.itemRef}:${item?.open}`}`,
      );
      const answer = okOrThrow(
        await client.request(f.bookPair, {
          params: { burrow, bankLineId },
          body: { proposal, item, idempotencyKey },
        }),
      );
      keys.done();
      return answer;
    },
    onError: (error) => {
      // A refusal is final for this attempt: the next press is a new attempt.
      if (financeRefusal(error)) keys.done();
    },
    onSettled: () => invalidateFinance(qc),
  });
}

/** Undo a posted entry with a reversal (`finance.entriesReverse`), a key per attempt as approving has. */
export function useReverseEntry(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const keys = useRef(attemptKeys()).current;
  return useMutation<
    ResponseData<typeof f.entriesReverse>,
    Error,
    { entryId: string; entryDate: string; reason: string }
  >({
    mutationFn: async ({ entryId, entryDate, reason }) => {
      const idempotencyKey = keys.for(`${entryId}:${entryDate}:${reason}`);
      const answer = okOrThrow(
        await client.request(f.entriesReverse, {
          params: { burrow, entryId },
          body: { entryDate, reason, idempotencyKey },
        }),
      );
      keys.done();
      return answer;
    },
    onError: (error) => {
      if (financeRefusal(error)) keys.done();
    },
    onSettled: () => invalidateFinance(qc),
  });
}

/**
 * The owner's answer to a line the VAT return waits on (`finance.entriesSetVat`): the box reverses the entry and posts
 * its copy with the line's new VAT code. One key per attempt, so pressing twice corrects once.
 */
export function useSetEntryVat(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const keys = useRef(attemptKeys()).current;
  return useMutation<
    ResponseData<typeof f.entriesSetVat>,
    Error,
    { entryId: string; lineId: string; vatCode: Exclude<VatCode, 'review'> }
  >({
    mutationFn: async ({ entryId, lineId, vatCode }) => {
      const idempotencyKey = keys.for(`${entryId}:${lineId}:${vatCode}`);
      const answer = okOrThrow(
        await client.request(f.entriesSetVat, {
          params: { burrow, entryId },
          body: { lineId, vatCode, idempotencyKey },
        }),
      );
      keys.done();
      return answer;
    },
    onError: (error) => {
      if (financeRefusal(error)) keys.done();
    },
    onSettled: () => invalidateFinance(qc),
  });
}

/** What an upload ended as: the document in the archive (null when the box didn't say), and whether it was there already. */
export interface FinanceUploaded {
  uploadId: string;
  documentId: string | null;
  duplicate: boolean;
}

export interface FinanceUploadOptions {
  /** An invoice or receipt (`dossier`), a file for an import (`import`), or a document only to keep (`keep`). */
  purpose: FinanceUploadPurpose;
  /** The business it was added in: a hint for which business it is, never a decision. */
  administrationId?: string | undefined;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
}

/**
 * Uploads one file to the finance archive: reserves it (`finance.documentsUpload`), sends the bytes over the session
 * (a resumable `finance-document` upload stream) and reads the stored document from the stream's end.
 */
export async function uploadFinanceDocument(
  client: ReturnType<typeof useWhombat>['client'],
  burrow: string,
  source: ChunkSource,
  options: FinanceUploadOptions,
): Promise<FinanceUploaded> {
  const { upload } = okOrThrow(
    await client.request(f.documentsUpload, {
      params: { burrow },
      body: {
        name: source.name.slice(0, 255) || 'document',
        size: source.size,
        purpose: options.purpose,
        ...(options.administrationId ? { administrationId: options.administrationId } : {}),
      },
      ...(options.signal && { signal: options.signal }),
    }),
  );
  if (upload.status === 'stored')
    return { uploadId: upload.id, documentId: upload.documentId, duplicate: true };
  const output = await client.session.upload(
    { type: 'finance-document', burrow, uploadId: upload.id },
    source,
    {
      ...(options.signal && { signal: options.signal }),
      ...(options.onProgress && { onProgress: options.onProgress }),
    },
  );
  const stored = FinanceDocumentStored.safeParse(output);
  return stored.success
    ? { uploadId: upload.id, documentId: stored.data.document.id, duplicate: stored.data.duplicate }
    : { uploadId: upload.id, documentId: upload.documentId, duplicate: false };
}

/** Uploading documents from a screen: every Finance read is read again once one is in. */
export function useFinanceUpload(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMemo(
    () => ({
      upload: async (source: ChunkSource, options: FinanceUploadOptions) => {
        try {
          return await uploadFinanceDocument(client, burrow, source, options);
        } finally {
          invalidateFinance(qc);
        }
      },
    }),
    [client, burrow, qc],
  );
}

/**
 * Preview an uploaded file as an import of `kind` (`finance.importsPreview`): nothing changes in the books yet. An
 * audit file goes into the books (its opening balance) or is kept as the accountant's figures, as the person chose; the
 * accountant's VAT return is always kept as their figures, for the period the person names (the file doesn't say).
 */
export function previewBody(input: {
  administrationId: string;
  kind: ImportKind;
  documentId: string;
  target?: 'books' | 'reference';
  period?: string;
}): CallInput<typeof f.importsPreview>['body'] {
  const { target, period, ...rest } = input;
  const reference = input.kind === 'reference_vat_csv' || (input.kind === 'xaf' && target === 'reference');
  return {
    ...rest,
    target: reference ? 'reference' : 'books',
    ...(input.kind === 'reference_vat_csv' && period ? { period } : {}),
  };
}

/** A report as CSV (`finance.exportsCsv`), for the browser to save. */
export function useFinanceCsv(burrow: string) {
  const { client } = useWhombat();
  return useMemo(
    () => async (query: CallInput<typeof f.exportsCsv>['query']) =>
      okOrThrow(await client.request(f.exportsCsv, { params: { burrow }, query })),
    [client, burrow],
  );
}

/** A sink receiving chunks of a streamed Finance period package ZIP. */
export interface FinancePackageSink {
  write(chunk: Uint8Array): Promise<void> | void;
  close(): Promise<void> | void;
  abort(): Promise<void> | void;
}

export interface FinancePackageDownloadResult {
  name: string | null;
  size: number;
  sha256: string | null;
}

/**
 * Streams a period package ZIP (`finance.exportsPackage`, from `FINANCE_PERIOD_PACKAGE_MINOR`) directly into `sink`
 * without buffering the whole archive in memory or hitting the 64 MiB single-call export cap. The sink is saved only
 * once the box said the package is whole (`stream_done`, every byte's hash checked as it came); anything else,
 * opening the stream included, aborts it.
 */
export function useFinancePeriodPackage(burrow: string) {
  const { client } = useWhombat();
  return useMemo(
    () =>
      async (
        query: CallInput<typeof f.exportsPackage>['query'],
        sink: FinancePackageSink,
        options: { signal?: AbortSignal; onProgress?: (bytes: number) => void } = {},
      ): Promise<FinancePackageDownloadResult> => {
        let stream: Awaited<ReturnType<typeof client.session.openResource>> | null = null;
        let total = 0;
        try {
          stream = await client.session.openResource(
            {
              kind: 'export',
              op: f.exportsPackage.id,
              input: { params: { burrow }, query },
            },
            options.signal ? { signal: options.signal } : {},
          );
          for await (const chunk of stream.chunks) {
            await sink.write(chunk);
            total += chunk.byteLength;
            options.onProgress?.(total);
          }
          const done = stream.summary();
          if (!done || done.size !== total) {
            throw new StreamError('integrity', 'The period package wasn’t complete.');
          }
          await sink.close();
          return { name: stream.meta.name, size: total, sha256: done.sha256 };
        } catch (err) {
          stream?.cancel();
          await Promise.resolve(sink.abort()).catch(() => {});
          throw err;
        }
      },
    [client, burrow],
  );
}

/** An original's bytes and type, read through the session (`finance-document` download). */
export function useFinanceOriginal(burrow: string) {
  const { client } = useWhombat();
  return useMemo(
    () =>
      async (documentId: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; type: string }> => {
        const stream = await client.session.openResource(
          { kind: 'finance-document', burrow, documentId },
          signal ? { signal } : {},
        );
        const parts: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of stream.chunks) {
          parts.push(chunk);
          size += chunk.byteLength;
        }
        const bytes = new Uint8Array(size);
        let at = 0;
        for (const p of parts) {
          bytes.set(p, at);
          at += p.byteLength;
        }
        return { bytes, type: stream.meta.contentType };
      },
    [client, burrow],
  );
}
