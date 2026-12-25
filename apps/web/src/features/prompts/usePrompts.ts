/**
 * The person's prompts, read and changed (docs/app/decisions/prompts-web.md): the list, asked once and kept fresh after
 * every change and use; T3 Code's projects, asked when the picker opens; and using a prompt, after which Chat and the
 * thread read again. A box without prompts (`unknown_op`) gives an empty list and `known: false`, never an error.
 */
import { useQueryClient } from '@tanstack/react-query';
import type { CommitResult } from '@whombat/client';
import { queryKeys } from '@whombat/client/query';
import { queryHook, useApiMutation } from '@whombat/client/react';
import type { CouncilProviderOption, Prompt, PromptAi, PromptPart } from '@whombat/core';
import {
  api,
  type DelegationModelsResponse,
  type PromptProject,
  type PromptProjectsResponse,
  type PromptsResponse,
} from '@whombat/core/contracts';
import { useCallback, useMemo } from 'react';
import { promptsMissing } from './promptsModel';

const usePromptList = queryHook(api.prompts.list);
const usePromptProjectsQuery = queryHook(api.prompts.projects);
const useDelegationModelsQuery = queryHook(api.delegations.models);
const NONE: Prompt[] = [];

export interface PromptsState {
  prompts: readonly Prompt[];
  /** Whether T3 Code is connected at Manage; null while unknown or on an older box. */
  t3Connected: boolean | null;
  /** The box takes “Go on with its recommendations” on a run; false on an older one, which refuses it. */
  goOn: boolean;
  /** The box takes “Helpers use the same AI” on a run; false on an older one, which refuses it. */
  sameAi: boolean;
  /** The list has answered (empty on a box without prompts). */
  known: boolean;
  /** The box has prompts; false while unknown or on a box from before. */
  available: boolean;
  loading: boolean;
  /** A real failure (not a box from before). */
  error: unknown;
  refetch: () => void;
}

/** The person's prompts; nothing is asked until `enabled`. */
export function usePrompts(burrow: string, enabled = true): PromptsState {
  const q = usePromptList({ params: { burrow } }, { enabled, retry: false, staleTime: 30_000 });
  const missing = promptsMissing(q.error);
  return {
    prompts: q.data?.prompts ?? NONE,
    t3Connected: q.data?.t3Connected ?? null,
    goOn: q.data?.goOn === true,
    sameAi: q.data?.sameAi === true,
    known: q.data !== undefined || missing,
    available: q.data !== undefined,
    loading: enabled && q.isPending && !q.error,
    error: q.error && !missing ? q.error : null,
    refetch: () => void q.refetch(),
  };
}

export interface PromptProjectsState {
  projects: readonly PromptProject[] | null;
  t3: PromptProjectsResponse['t3'] | null;
  loading: boolean;
}

/** T3 Code's projects, asked only while `enabled` (the `/code` modal is open). An error reads as T3 Code unreachable. */
export function usePromptProjects(burrow: string, enabled: boolean): PromptProjectsState {
  const q = usePromptProjectsQuery({ params: { burrow } }, { enabled, retry: false, staleTime: 30_000 });
  if (q.data) return { projects: q.data.projects, t3: q.data.t3, loading: false };
  if (q.error) return { projects: null, t3: 'unreachable', loading: false };
  return { projects: null, t3: null, loading: enabled };
}

export interface PromptModelsState {
  options: readonly CouncilProviderOption[] | null;
  t3: DelegationModelsResponse['t3'] | null;
  loading: boolean;
}

/** T3 Code's own models and efforts (`delegations.models`), asked only while `/code` is open. */
export function usePromptModels(burrow: string, enabled: boolean): PromptModelsState {
  const q = useDelegationModelsQuery({ params: { burrow } }, { enabled, retry: false, staleTime: 60_000 });
  if (q.data) return { options: q.data.options, t3: q.data.t3, loading: false };
  if (q.error) return { options: null, t3: 'unreachable', loading: false };
  return { options: null, t3: null, loading: enabled };
}

/** A write that didn't go through throws, carrying its outcome so a caller can show the Whombat's own words. */
function okData<T>(result: CommitResult<T>): T {
  if (result.status !== 'ok') throw Object.assign(new Error(result.status), { outcome: result });
  return result.data;
}

/** Keep, change, remove and bring back prompts; the list is read again after each. */
export function usePromptWrites(burrow: string) {
  const qc = useQueryClient();
  const listKey = queryKeys.endpoint(api.prompts.list, { params: { burrow } });
  const dropOne = (id: string) =>
    qc.setQueryData<PromptsResponse>(
      listKey,
      (was) => was && { ...was, prompts: was.prompts.filter((p) => p.id !== id) },
    );
  const putOne = (prompt: Prompt) =>
    qc.setQueryData<PromptsResponse>(listKey, (was) =>
      was
        ? {
            ...was,
            prompts: was.prompts.some((p) => p.id === prompt.id)
              ? was.prompts.map((p) => (p.id === prompt.id ? prompt : p))
              : [...was.prompts, prompt],
          }
        : was,
    );
  const settle = () => void qc.invalidateQueries({ queryKey: listKey });
  const create = useApiMutation(api.prompts.create, {
    onSuccess: (r) => r.status === 'ok' && putOne(r.data.prompt),
    onSettled: settle,
  });
  const save = useApiMutation(api.prompts.save, {
    onSuccess: (r) => r.status === 'ok' && putOne(r.data.prompt),
    onSettled: settle,
  });
  const remove = useApiMutation(api.prompts.remove, {
    onSuccess: (r, sent) => r.status === 'ok' && dropOne(sent.params.promptId),
    onSettled: settle,
  });
  const restore = useApiMutation(api.prompts.restore, {
    // Busy until the list is read again: the answer doesn't carry it.
    onSettled: () => qc.invalidateQueries({ queryKey: listKey }),
  });
  return useMemo(
    () => ({
      /** Keep a new prompt, or change `id`'s. */
      save: async (id: string | null, body: Parameters<typeof create.mutateAsync>[0]['body']) =>
        okData(
          id
            ? await save.mutateAsync({ params: { burrow, promptId: id as never }, body })
            : await create.mutateAsync({ params: { burrow }, body }),
        ).prompt,
      remove: async (id: string) =>
        okData(await remove.mutateAsync({ params: { burrow, promptId: id as never } })),
      restore: async () => okData(await restore.mutateAsync({ params: { burrow }, body: {} })),
      saving: create.isPending || save.isPending,
      removing: remove.isPending,
      restoring: restore.isPending,
    }),
    [burrow, create, save, remove, restore],
  );
}

export interface UsePromptOverrides {
  ai?: PromptAi | null;
  ownIt?: boolean;
  merge?: boolean;
  /** The person's answer to the prompt's question (`Prompt.ask`); the server refuses one that asks without it. */
  answer?: string;
  /** The parts of the repository the run is pointed at; absent or empty: the whole project. */
  focus?: PromptPart[];
  /** “Go on with its recommendations”: sent only when on (a box from before it refuses the field). */
  goOn?: boolean;
  /** “Helpers use the same AI”: sent only when on (a box from before it refuses the field). */
  sameAi?: boolean;
}

/**
 * Use a prompt on a project in a Chat room (as a new thread, or with `rootId` a reply there), with optional per-run
 * overrides from `/code`. Resolves with where the message is; the list (its runs) and the room's messages are read
 * again.
 */
export function useUsePrompt(burrow: string) {
  const qc = useQueryClient();
  const use = useApiMutation(api.prompts.use);
  const run = useCallback(
    async (
      prompt: Pick<Prompt, 'id'>,
      where: { conversationId: string; rootId?: string | null },
      project: Pick<PromptProject, 'id' | 'title'>,
      overrides?: UsePromptOverrides,
    ) => {
      const result = okData(
        await use.mutateAsync({
          params: { burrow, promptId: prompt.id as never },
          body: {
            conversationId: where.conversationId as never,
            ...(where.rootId ? { rootId: where.rootId as never } : {}),
            project: { id: project.id, title: project.title.trim() || project.id },
            ...(overrides?.ai !== undefined ? { ai: overrides.ai } : {}),
            ...(overrides?.ownIt !== undefined ? { ownIt: overrides.ownIt } : {}),
            ...(overrides?.merge !== undefined ? { merge: overrides.merge } : {}),
            ...(overrides?.answer?.trim() ? { answer: overrides.answer.trim() } : {}),
            ...(overrides?.focus?.length ? { focus: overrides.focus } : {}),
            ...(overrides?.goOn ? { goOn: true } : {}),
            ...(overrides?.sameAi ? { sameAi: true } : {}),
          },
        }),
      );
      for (const id of ['prompts.list', 'messages.list', 'messages.thread', 'chats.threads'])
        void qc.invalidateQueries({ queryKey: queryKeys.scope(id) });
      return result;
    },
    [burrow, qc, use],
  );
  return { run, pending: use.isPending };
}

/** Run custom words on a T3 Code project from `/code`. */
export function useRunCodePrompt(burrow: string) {
  const qc = useQueryClient();
  const runMutation = useApiMutation(api.prompts.run);
  const run = useCallback(
    async (
      where: { conversationId: string; rootId?: string | null },
      input: {
        project: Pick<PromptProject, 'id' | 'title'>;
        text: string;
        title?: string;
        ai?: PromptAi | null;
        ownIt?: boolean;
        merge?: boolean;
        focus?: PromptPart[];
        goOn?: boolean;
        sameAi?: boolean;
      },
    ) => {
      const result = okData(
        await runMutation.mutateAsync({
          params: { burrow },
          body: {
            conversationId: where.conversationId as never,
            ...(where.rootId ? { rootId: where.rootId as never } : {}),
            project: { id: input.project.id, title: input.project.title.trim() || input.project.id },
            ...(input.title?.trim() ? { title: input.title.trim() } : {}),
            text: input.text.trim(),
            ...(input.ownIt !== undefined ? { ownIt: input.ownIt } : {}),
            ...(input.merge !== undefined ? { merge: input.merge } : {}),
            ...(input.ai !== undefined ? { ai: input.ai } : {}),
            ...(input.focus?.length ? { focus: input.focus } : {}),
            ...(input.goOn ? { goOn: true } : {}),
            ...(input.sameAi ? { sameAi: true } : {}),
          },
        }),
      );
      for (const id of ['messages.list', 'messages.thread', 'chats.threads'])
        void qc.invalidateQueries({ queryKey: queryKeys.scope(id) });
      return result;
    },
    [burrow, qc, runMutation],
  );
  return { run, pending: runMutation.isPending };
}
