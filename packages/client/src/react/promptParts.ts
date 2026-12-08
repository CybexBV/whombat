/**
 * A project's main parts while `/code` is open, for web and the phone (Whombat docs/decisions/prompts.md): when the
 * person picks a project, the Whombat is asked once to have T3 Code look at it (`prompts.lookAtParts`; the Whombat
 * decides whether the list it keeps is fresh enough), then its answer is read every few seconds while a look is under
 * way (`prompts.parts`). A Whombat from before the parts answers `unknown_op`: the launcher then skips the step.
 */
import { useQueryClient } from '@tanstack/react-query';
import { api, type PromptPartsResponse } from '@whombat/core/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { endpointKey } from '../query/keys';
import { useApiMutation } from './mutations';
import { queryHook } from './queries';

const usePartsQuery = queryHook(api.prompts.parts);

/** How often the answer is read again while a look is under way. */
export const PROMPT_PARTS_POLL_MS = 3_000;

export interface PromptPartsState {
  /** The project asked about now; null: none chosen yet. */
  projectId: string | null;
  /** What the Whombat says about its parts; null while nothing is heard yet. */
  data: PromptPartsResponse | null;
  /** False on a Whombat from before the parts (the launcher skips the step); null while not known yet. */
  supported: boolean | null;
}

export interface PromptParts extends PromptPartsState {
  /** The project the launcher is on now; a look is asked for the first time each project is chosen while it's open. */
  select: (projectId: string | null) => void;
  /** The person's “Look again”: a new look even when the list is fresh. */
  lookAgain: () => void;
}

/** A Whombat that doesn't know the op (not a refusal of the project itself, which is `not_found`). */
function opMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; status?: unknown };
  if (e.code === 'unknown_op') return true;
  return e.status === 501 || (e.status === 404 && e.code !== 'not_found');
}

/** A project's parts while `enabled` (the launcher is open); nothing is asked while it's closed. */
export function usePromptParts(burrow: string, enabled: boolean): PromptParts {
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  /** Projects whose look couldn't even be asked for this time: they show that it found nothing. */
  const [refused, setRefused] = useState<ReadonlySet<string>>(() => new Set());
  const asked = useRef(new Set<string>());
  const { mutateAsync } = useApiMutation(api.prompts.lookAtParts);
  const on = enabled && !!projectId && supported !== false;
  const q = usePartsQuery(on && projectId ? { params: { burrow }, query: { projectId } } : null, {
    enabled: on,
    retry: false,
    refetchInterval: (query) => (query.state.data?.looking ? PROMPT_PARTS_POLL_MS : false),
  });

  const lookAt = useCallback(
    async (id: string, again: boolean) => {
      try {
        const res = await mutateAsync({
          params: { burrow },
          body: { projectId: id, ...(again ? { again } : {}) },
        });
        if (res.status !== 'ok') return;
        setSupported(true);
        setRefused((was) => (was.has(id) ? new Set([...was].filter((p) => p !== id)) : was));
        qc.setQueryData(
          endpointKey(api.prompts.parts, { params: { burrow }, query: { projectId: id } }),
          res.data,
        );
      } catch (err) {
        if (opMissing(err)) setSupported(false);
        else setRefused((was) => new Set([...was, id]));
      }
    },
    [burrow, qc, mutateAsync],
  );

  // Closed: the next time it opens, each project is asked about again (the Whombat says whether to look).
  useEffect(() => {
    if (!enabled) asked.current.clear();
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !projectId || supported === false || asked.current.has(projectId)) return;
    asked.current.add(projectId);
    void lookAt(projectId, false);
  }, [enabled, projectId, supported, lookAt]);

  useEffect(() => {
    if (opMissing(q.error)) setSupported(false);
  }, [q.error]);

  const data = useMemo<PromptPartsResponse | null>(() => {
    const heard = q.data ?? null;
    if (!projectId || !refused.has(projectId) || heard?.looking || heard?.parts?.length) return heard;
    return heard
      ? { ...heard, failed: true }
      : { parts: null, lookedAt: null, looking: false, failed: true, t3: 'ready' };
  }, [q.data, projectId, refused]);

  const select = useCallback((id: string | null) => setProjectId(id), []);
  const lookAgain = useCallback(() => {
    if (projectId) void lookAt(projectId, true);
  }, [projectId, lookAt]);

  const shown = on ? data : null;
  return useMemo(
    () => ({ projectId, data: shown, supported, select, lookAgain }),
    [projectId, shown, supported, select, lookAgain],
  );
}
