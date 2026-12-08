/**
 * A shared Home box's automations and scenes in React (Home API 2.1; docs/decisions/home.md): the Automations tab reads
 * every page of `rules` so its groups and counts are whole, a rule's page reads the rule and what its runs sent, the
 * switch acts at once and says it is busy until the Home box answers, and a scene button presses with its own request
 * id. The Home box's live messages (`changed` rules or scenes, `rule_ran`) keep these current (`live.ts`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeCallOutput, HomeError, RuleDetail, RuleRow, RuleRun, SceneRow } from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import { homeAppQueryKey } from './react';
import { dropHomeRule, type HomeRulesAll, patchHomeRule } from './rulesCache';

export type { HomeRulesAll } from './rulesCache';

/** The most pages the tab reads: a Home box keeps at most 400 rules, 100 a page. */
const MOST_PAGES = 8;

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Every rule the Home box runs, or those of one room, read page after page. */
export function useHomeRules(
  api: HomeAppApi | null,
  options: { room?: string | null; enabled?: boolean } = {},
) {
  const room = options.room ?? undefined;
  return useQuery<HomeRulesAll>({
    queryKey: homeAppQueryKey('rules', room ? { room, all: true } : { all: true }),
    queryFn: async () => {
      if (!api) throw unreachable();
      const rules: RuleRow[] = [];
      let total = 0;
      let after: string | undefined;
      for (let page = 0; page < MOST_PAGES; page++) {
        const out = await api.call('rules', {
          ...(room ? { room } : {}),
          ...(after ? { after } : {}),
          limit: 100,
        });
        rules.push(...(out.rules as RuleRow[]));
        total = out.total;
        if (!out.next) break;
        after = out.next;
      }
      return { rules, total };
    },
    enabled: api !== null && (options.enabled ?? true),
    retry: retryReadOnce,
  });
}

/** One rule in full. */
export function useHomeRule(api: HomeAppApi | null, rule: string | null | undefined, enabled = true) {
  return useQuery<RuleDetail>({
    queryKey: homeAppQueryKey('rule', { rule: rule ?? '' }),
    queryFn: async () => {
      if (!api || !rule) throw unreachable();
      return (await api.call('rule', { rule })) as RuleDetail;
    },
    enabled: api !== null && !!rule && enabled,
    retry: retryReadOnce,
  });
}

/** A rule's runs with what each sent: its five newest, or all it keeps (90 days) once the person asks. */
export function useHomeRuleRuns(
  api: HomeAppApi | null,
  rule: string | null | undefined,
  options: { all?: boolean; enabled?: boolean } = {},
) {
  const all = options.all ?? false;
  return useQuery<{ runs: RuleRun[]; more: boolean }>({
    queryKey: homeAppQueryKey('rules.runs', { rule: rule ?? '', all }),
    queryFn: async () => {
      if (!api || !rule) throw unreachable();
      if (!all) {
        const out = await api.call('rules.runs', { rule, limit: 5 });
        return { runs: out.runs as RuleRun[], more: out.next !== null };
      }
      const runs: RuleRun[] = [];
      let after: string | undefined;
      for (let page = 0; page < 40; page++) {
        const out = await api.call('rules.runs', { rule, limit: 50, ...(after ? { after } : {}) });
        runs.push(...(out.runs as RuleRun[]));
        if (!out.next) break;
        after = out.next;
      }
      return { runs, more: false };
    },
    enabled: api !== null && !!rule && (options.enabled ?? true),
    retry: retryReadOnce,
  });
}

/** The scenes of a room, or of the whole home (`room: null`), or every scene (`room` left out). */
export function useHomeScenes(api: HomeAppApi | null, room: string | null | undefined, enabled = true) {
  return useQuery<SceneRow[]>({
    queryKey: homeAppQueryKey('scenes', { room: room === undefined ? '*' : room }),
    queryFn: async () => {
      if (!api) throw unreachable();
      const out: SceneRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < 2; page++) {
        const list = await api.call('scenes', {
          ...(room ? { room } : {}),
          ...(after ? { after } : {}),
          limit: 100,
        });
        out.push(...(list.scenes as SceneRow[]));
        if (!list.next) break;
        after = list.next;
      }
      // The whole home's scenes are those without a room.
      return room === null ? out.filter((s) => s.room === null) : out;
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

export interface HomeRuleSwitching {
  /** The rules whose switch waits for the Home box, and which way. */
  pending: ReadonlyMap<string, 'on' | 'off'>;
  /** The rules whose switching on Home Assistant refused: the note stays until the next try. */
  failed: ReadonlySet<string>;
  /** Another refusal (a role, the session), in the Home box's words. */
  error: HomeError | null;
  set(rule: string, on: boolean): Promise<void>;
}

/**
 * The automation's switch: acts at once both ways, without asking. On switches Home Assistant's version off first; when
 * Home Assistant refuses, the switch goes back off with its note. Off hands it back.
 */
export function useHomeRuleSwitch(api: HomeAppApi | null): HomeRuleSwitching {
  const qc = useQueryClient();
  const [pending, setPending] = useState<ReadonlyMap<string, 'on' | 'off'>>(new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<HomeError | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const set = useCallback(
    async (rule: string, on: boolean) => {
      const current = apiRef.current;
      if (!current) {
        setError({ code: 'unreachable', since: new Date().toISOString() });
        return;
      }
      setError(null);
      setFailed((f) => {
        if (!f.has(rule)) return f;
        const next = new Set(f);
        next.delete(rule);
        return next;
      });
      setPending((p) => new Map(p).set(rule, on ? 'on' : 'off'));
      try {
        const row = (await current.call('rules.switch', { rule, on })) as RuleRow;
        patchHomeRule(qc, row);
      } catch (e) {
        const err = homeAppError(e);
        if (err?.code === 'home_assistant') setFailed((f) => new Set(f).add(rule));
        else setError(err ?? { code: 'unreachable', since: new Date().toISOString() });
      } finally {
        setPending((p) => {
          const next = new Map(p);
          next.delete(rule);
          return next;
        });
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rules' }] });
      }
    },
    [qc],
  );
  return { pending, failed, error, set };
}

/** Deleting a rule: the one thing about automations that asks first (the screen asks; this deletes). */
export function useHomeRuleDelete(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (rule: string) => {
      if (!api) throw unreachable();
      return api.call('rules.delete', { rule });
    },
    onSuccess: (_out, rule) => {
      dropHomeRule(qc, rule);
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rules' }] });
    },
  });
}

/** How a press went, for the line under the buttons. */
export type HomeScenePress =
  | { scene: string; state: 'sending' }
  | { scene: string; state: 'done'; output: HomeCallOutput<'scenes.apply'> }
  | { scene: string; state: 'paused' }
  | { scene: string; state: 'failed'; error: HomeError | null };

/**
 * Pressing a scene: `scenes.apply` with a new request id, sent once more with the same id after a lost answer (the Home
 * box then sends nothing again and answers as before). The last press is kept until the next.
 */
export function useHomeSceneApply(api: HomeAppApi | null) {
  const [press, setPress] = useState<HomeScenePress | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const mounted = useRef(true);
  // Set again on every mount: React's development mode mounts twice, and a press must still say how it went.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const apply = useCallback(async (scene: string) => {
    const current = apiRef.current;
    setPress({ scene, state: 'sending' });
    const request = newControlRequest();
    const send = async () => {
      if (!current) throw unreachable();
      return current.call('scenes.apply', { scene, request });
    };
    try {
      let output: HomeCallOutput<'scenes.apply'>;
      try {
        output = (await send()) as HomeCallOutput<'scenes.apply'>;
      } catch (e) {
        if (homeAppError(e) && homeAppError(e)?.code !== 'unreachable') throw e;
        output = (await send()) as HomeCallOutput<'scenes.apply'>;
      }
      if (mounted.current) setPress({ scene, state: 'done', output });
    } catch (e) {
      const err = homeAppError(e);
      if (!mounted.current) return;
      if (err?.code === 'paused') setPress({ scene, state: 'paused' });
      else setPress({ scene, state: 'failed', error: err });
    }
  }, []);
  const clear = useCallback(() => setPress(null), []);
  return { press, apply, clear };
}
