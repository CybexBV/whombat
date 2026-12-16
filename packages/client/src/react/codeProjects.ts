/**
 * The Projects place in React (Whombat docs/decisions/projects-place.md): All projects, one project's page, the list
 * behind a tile, a project's settings, and the person's presses — hand a thread to Dusty or take it back, answer a
 * handed thread, settle quiet threads, star a project, open the project's chat, keep its settings. While a Projects page is open its
 * reads come again about every 20 seconds; each press reads the place again. A Whombat without the ops answers
 * `unknown_op`: `missing`, and the apps show no Projects place. Works in React DOM and React Native.
 */
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  CodeProjectId,
  CodeTile,
  ManageProjectBody,
  ProjectBriefing,
  ProjectMorning,
} from '@whombat/core';
import {
  type AnswerThreadBody,
  api,
  type CodeProjectChatResponse,
  type CodeProjectSettingsResponse,
  type CodeTileQuery,
  type FavoriteCodeProjectBody,
  type HandThreadBody,
  type SaveCodeProjectSettingsBody,
  type SettleThreadsBody,
  type SettleThreadsResponse,
} from '@whombat/core/contracts';
import { useCallback, useContext, useEffect, useRef } from 'react';
import { codeProjectsMissing } from '../codeProjects';
import type { CommitResult } from '../http/types';
import { endpointKey, endpointScope } from '../query/keys';
import { useWhombat } from './context';
import { queryHook } from './queries';
import { ScreenFocusContext } from './screenFocus';

const useListQuery = queryHook(api.codeProjects.list);
const useGetQuery = queryHook(api.codeProjects.get);
const useTileQuery = queryHook(api.codeProjects.tile);
const useSettingsQuery = queryHook(api.codeProjects.settings);

/** How often an open Projects page reads its project or projects again. */
export const CODE_PROJECTS_REFRESH_MS = 20_000;
/** The sidebar's read stays fresh this long: it only names the busy projects. */
const SIDEBAR_FRESH_MS = 60_000;

/** Every read of the place, so a press reads it all again. */
const READS = ['codeProjects.list', 'codeProjects.get', 'codeProjects.tile'] as const;

function readAgain(qc: QueryClient) {
  for (const id of READS) void qc.invalidateQueries({ queryKey: endpointScope(id) });
}

/** Reads the whole place again (after a press elsewhere on the page: an Inbox row, Pause, Go). */
export function useRefreshCodeProjects(): () => void {
  const qc = useQueryClient();
  return useCallback(() => readAgain(qc), [qc]);
}

/**
 * All projects (`codeProjects.list`). `live`: a Projects page is open, so it is read again every 20 seconds; else (the
 * sidebar) it stays fresh a minute and isn't asked on focus. Nothing is asked while `burrow` is null. `shown`: the
 * place shows (software development is on and the Whombat answered); `missing`: a Whombat without it.
 */
export function useCodeProjects(burrow: string | null | undefined, options: { live?: boolean } = {}) {
  const live = options.live === true;
  const query = useListQuery(burrow ? { params: { burrow } } : null, {
    retry: false,
    staleTime: live ? 5_000 : SIDEBAR_FRESH_MS,
    refetchOnWindowFocus: live,
    ...(live ? { refetchInterval: CODE_PROJECTS_REFRESH_MS } : {}),
  });
  const missing = codeProjectsMissing(query.error);
  return { ...query, missing, shown: query.data?.on === true };
}

/** One project's page (`codeProjects.get`), read again every 20 seconds while it is open. */
export function useCodeProject(burrow: string, codeProjectId: string | null | undefined) {
  return useGetQuery(
    codeProjectId ? { params: { burrow, codeProjectId: codeProjectId as CodeProjectId } } : null,
    { retry: false, staleTime: 5_000, refetchInterval: CODE_PROJECTS_REFRESH_MS },
  );
}

/**
 * The list behind a tile (`codeProjects.tile`), for one project (`codeProjectId`) or all of them; null `tile`: none
 * open, nothing asked.
 */
export function useCodeTile(
  burrow: string,
  tile: CodeTile | null,
  query: { codeProjectId?: string | null; range?: CodeTileQuery['range'] } = {},
) {
  const q: CodeTileQuery = {
    ...(query.codeProjectId ? { codeProjectId: query.codeProjectId as CodeProjectId } : {}),
    range: query.range ?? 'today',
  };
  return useTileQuery(tile ? { params: { burrow, tile }, query: q } : null, {
    retry: false,
    staleTime: 30_000,
  });
}

/** A project's own settings (`codeProjects.settings`); null id: none asked. */
export function useCodeProjectSettings(burrow: string, codeProjectId: string | null | undefined) {
  return useSettingsQuery(
    codeProjectId ? { params: { burrow, codeProjectId: codeProjectId as CodeProjectId } } : null,
    { retry: false, staleTime: 10_000 },
  );
}

/** The answer of a press, or an error with the Whombat's own sentence when it didn't go through. */
function okData<T>(result: CommitResult<T>): T {
  if (result.status === 'ok') return result.data;
  throw Object.assign(new Error(result.status), { outcome: result });
}

/**
 * Keep a project's settings (`codeProjects.saveSettings`, as the person changes them: saved as they go). The answer is
 * the settings page as it is now; the project's page and the list read again (Project settings shows there).
 */
export function useSaveCodeProjectSettings(burrow: string, codeProjectId: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const params = { burrow, codeProjectId: codeProjectId as CodeProjectId };
  return useMutation<CodeProjectSettingsResponse, Error, SaveCodeProjectSettingsBody>({
    mutationFn: async (body) => okData(await client.request(api.codeProjects.saveSettings, { params, body })),
    onSuccess: (data) => {
      qc.setQueryData(endpointKey(api.codeProjects.settings, { params }), data);
      readAgain(qc);
    },
  });
}

/**
 * Star a project so All projects always shows it, or take the star off (`codeProjects.favorite`). The cards show the
 * new star at once; the place reads again after.
 */
export function useFavoriteCodeProject(burrow: string, codeProjectId: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<unknown, Error, FavoriteCodeProjectBody>({
    mutationFn: async (body) =>
      okData(
        await client.request(api.codeProjects.favorite, {
          params: { burrow, codeProjectId: codeProjectId as CodeProjectId },
          body,
        }),
      ),
    onSettled: () => readAgain(qc),
  });
}

/** Hand one of the person's own threads to Dusty (`handed: true`) or take it back (`codeProjects.hand`). */
export function useHandThread(burrow: string, codeProjectId: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<unknown, Error, HandThreadBody>({
    mutationFn: async (body) =>
      okData(
        await client.request(api.codeProjects.hand, {
          params: { burrow, codeProjectId: codeProjectId as CodeProjectId },
          body,
        }),
      ),
    onSettled: () => readAgain(qc),
  });
}

/**
 * Answer what a handed thread waits on (`codeProjects.answer`): one of its own options, or the person's words. A 409
 * (it no longer waits on it) rejects with the Whombat's sentence.
 */
export function useAnswerThread(burrow: string, codeProjectId: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<unknown, Error, AnswerThreadBody>({
    mutationFn: async (body) =>
      okData(
        await client.request(api.codeProjects.answer, {
          params: { burrow, codeProjectId: codeProjectId as CodeProjectId },
          body,
        }),
      ),
    onSettled: () => readAgain(qc),
  });
}

/** Settle quiet threads the person picked (`codeProjects.settle`); the answer says which it left, with why. */
export function useSettleThreads(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<SettleThreadsResponse, Error, SettleThreadsBody>({
    mutationFn: async (body) =>
      okData(await client.request(api.codeProjects.settle, { params: { burrow }, body })),
    onSettled: () => readAgain(qc),
  });
}

/**
 * The project's chat with Dusty (`codeProjects.chat`), made on first use: its conversation id goes into the project's
 * page at once, so the chat shows there.
 */
export function useCodeProjectChat(burrow: string, codeProjectId: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const params = { burrow, codeProjectId: codeProjectId as CodeProjectId };
  return useMutation<CodeProjectChatResponse, Error, void>({
    mutationFn: async () => okData(await client.request(api.codeProjects.chat, { params, body: {} })),
    onSuccess: ({ conversationId }) => {
      qc.setQueryData(endpointKey(api.codeProjects.get, { params }), (page) =>
        page ? { ...page, chat: { conversationId } } : page,
      );
    },
  });
}

export function useSaveProjectMorning(burrow: string) {
  const { client } = useWhombat();
  const refresh = useRefreshCodeProjects();
  return useMutation<ProjectMorning, Error, ProjectMorning>({
    mutationFn: async (body) =>
      okData(await client.request(api.codeProjects.morning, { params: { burrow }, body })),
    onSettled: refresh,
  });
}

export function useManageProject(burrow: string, codeProjectId: string) {
  const { client } = useWhombat();
  const refresh = useRefreshCodeProjects();
  return useMutation<unknown, Error, ManageProjectBody>({
    mutationFn: async (body) =>
      okData(
        await client.request(api.codeProjects.manage, {
          params: { burrow, codeProjectId: codeProjectId as CodeProjectId },
          body,
        }),
      ),
    onSettled: refresh,
  });
}

/** Only an open overview marks a visit. Polls, remounting effects and the sidebar leave it alone. */
export function useProjectBriefing(burrow: string, enabled: boolean) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const visit = useMutation<ProjectBriefing, Error, string>({
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: endpointScope('codeProjects.list') });
    },
    mutationFn: async (slug) =>
      okData(await client.request(api.codeProjects.visit, { params: { burrow: slug }, body: {} })),
  });
  const focus = useContext(ScreenFocusContext);
  const opened = useRef<string | null>(null);
  const { mutate } = visit;
  useEffect(() => {
    // A cached result can be present even when the phone restores a different tab.
    function onVisibilityChange() {
      if (!enabled || (focus && !focus.shown())) {
        opened.current = null;
      } else if (opened.current !== burrow) {
        opened.current = burrow;
        mutate(burrow);
      }
    }
    onVisibilityChange();
    return focus?.subscribe(onVisibilityChange);
  }, [enabled, burrow, mutate, focus]);
  return enabled && visit.variables === burrow ? visit.data : undefined;
}
