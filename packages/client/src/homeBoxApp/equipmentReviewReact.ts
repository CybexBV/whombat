/**
 * The equipment review in React (Home API 2.37, `equipment.review`): where the three fixed devices stand, and the
 * owner's preview and confirmation of one device's pin. Works in React DOM and React Native; `equipmentReview.ts` turns
 * what it reads into words.
 *
 * The list is read only for the owner on the home network at 2.37 or later, and only while the session is open. It is
 * never kept: it goes as soon as nothing shows it, and at once when the person stops being the owner or the route
 * stops being the home network. A `changed` of devices, or a session that opened again, reads it again.
 *
 * Each preview and each confirmation is sent once per press and never again by itself. A confirmation is only sent from
 * a preview that answers exactly what was asked, still holds, was made at the revision the list shows now, and whose
 * every part the owner ticked. Whatever the answer (stored, refused, an error, or none at all), the list is read again
 * and shown as it is; after a lost answer the owner sees from the list whether the pin was stored.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EquipmentPinned,
  EquipmentReviewOutput,
  EquipmentReviewPreview,
  EquipmentReviewRefusal,
  EquipmentReviewRequest,
  HomeApiVersion,
  HomeRole,
  HomeRoute,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import type { HomeConnection } from './connection';
import {
  type HomeEquipmentAccess,
  type HomeEquipmentCheckKey,
  homeEquipmentCheckKeys,
  homeEquipmentConfirmInput,
  homeEquipmentPreviewAnswers,
  homeEquipmentReviewAccess,
} from './equipmentReview';
import { homeAppQueryKey } from './reactBase';

export const HOME_EQUIPMENT_REVIEW_KEY = homeAppQueryKey('equipment.review', { action: 'list' });
/** Every read of the review. */
const READS = [QUERY_ROOT, 'homeBox', { call: 'equipment.review' }] as const;

type List = Extract<EquipmentReviewOutput, { status: 'list' }>;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** Whether a send's answer may have been lost on the way: unknown whether it was stored. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

export interface HomeEquipmentOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the last session that opened; null before one did. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  /** The session's live messages: a `changed` of devices, or a session opened again, reads the list again. */
  live?: Pick<HomeConnection, 'onLive'> | null;
  enabled?: boolean;
}

/** Where the three fixed devices stand, for the owner on the home network; nothing for anyone else. */
export function useHomeEquipmentReview(api: HomeAppApi | null, o: HomeEquipmentOptions) {
  const qc = useQueryClient();
  const access: HomeEquipmentAccess = homeEquipmentReviewAccess(o.version, o);
  const shown = access.view === 'shown';
  const read = api !== null && shown && o.connected && o.enabled !== false;
  const query = useQuery({
    queryKey: HOME_EQUIPMENT_REVIEW_KEY,
    queryFn: async (): Promise<EquipmentReviewOutput> => {
      if (!api) throw unreachable();
      return api.call('equipment.review', { action: 'list' });
    },
    enabled: read,
    retry: retryReadOnce,
    // What the owner sees is read when shown, and not kept once nothing shows it.
    staleTime: 0,
    gcTime: 0,
  });
  // Someone who isn't the owner on the home network keeps nothing of it.
  useEffect(() => {
    if (!shown) qc.removeQueries({ queryKey: READS });
  }, [shown, qc]);
  const live = o.live ?? null;
  useEffect(() => {
    if (!read || !live) return;
    return live.onLive((event) => {
      if (
        event.type === 'read_again' ||
        (event.message.kind === 'changed' && (event.message.what as readonly string[]).includes('devices'))
      )
        void qc.invalidateQueries({ queryKey: READS });
    });
  }, [read, live, qc]);
  const data = shown ? (query.data ?? null) : null;
  const list: List | null = data?.status === 'list' ? data : null;
  return {
    access,
    list,
    /** The list was refused (`route`: the session isn't on the home network after all); null otherwise. */
    refused: data?.status === 'refused' ? data.why : null,
    /** The revision the list was read at; null before it. */
    revision: list?.revision ?? null,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: list ? null : query.error,
    reading: query.isFetching,
    readAgain: useCallback(() => void query.refetch(), [query.refetch]),
  };
}

export type HomeEquipmentStep =
  | { status: 'idle' }
  | { status: 'previewing'; asked: EquipmentReviewRequest }
  /** The exact review, waiting for the owner to tick every part and confirm. */
  | { status: 'preview'; asked: EquipmentReviewRequest; preview: EquipmentReviewPreview }
  | { status: 'confirming'; asked: EquipmentReviewRequest; preview: EquipmentReviewPreview }
  /** Stored and read back as reviewed. */
  | { status: 'saved'; entry: EquipmentPinned }
  /** The Home box refused: nothing changed. */
  | { status: 'refused'; at: 'preview' | 'confirm'; why: EquipmentReviewRefusal; device: string }
  /** The list moved on since the preview (`revision`), or the session dropped (`offline`): nothing was sent. */
  | { status: 'changed'; why: 'revision' | 'offline' }
  /** The preview's time passed: nothing was sent. */
  | { status: 'expired' }
  /** The Home box answered a review other than the one asked: nothing was sent. */
  | { status: 'unmatched' }
  /** No answer came: unknown whether a confirmation was stored. The list is read again; nothing is sent again. */
  | { status: 'lost'; at: 'preview' | 'confirm' }
  /** The Home box answered with an error: nothing changed. */
  | { status: 'failed'; at: 'preview' | 'confirm'; error: unknown };

export interface HomeEquipmentStepsOptions {
  /** The Home box: switching it forgets every step. */
  box: string;
  /** Whether the owner is offered the review now (`access.view === 'shown'`). */
  shown: boolean;
  connected: boolean;
  /** The revision of the list as it shows now; null before it is read. */
  revision: number | null;
  /** Whether the list is being read now. */
  reading: boolean;
}

/**
 * One device's preview and confirmation at a time. A preview's parts start unticked; Confirm is offered only once the
 * owner ticked them all, while connected, at the revision the list shows, before the preview's time passes.
 */
export function useHomeEquipmentSteps(api: HomeAppApi | null, o: HomeEquipmentStepsOptions) {
  const qc = useQueryClient();
  const [step, setStep] = useState<HomeEquipmentStep>({ status: 'idle' });
  const [ticked, setTicked] = useState<ReadonlySet<HomeEquipmentCheckKey>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const inFlight = useRef(false);
  const boxRef = useRef(o.box);
  const generation = useRef(0);

  // Another Home box, or the person no longer offered it (another role or route): every step and tick goes.
  useEffect(() => {
    if (boxRef.current === o.box && o.shown) return;
    // Answers from an earlier visit must not bring a serial or confirmation back when access returns.
    generation.current++;
    inFlight.current = false;
    boxRef.current = o.box;
    setStep({ status: 'idle' });
    setTicked(new Set());
  }, [o.box, o.shown]);

  const preview = step.status === 'preview' || step.status === 'confirming' ? step.preview : null;
  // A new preview starts with nothing ticked.
  const previewToken = preview?.confirm ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new preview, by its token, starts unticked
  useEffect(() => setTicked(new Set()), [previewToken]);

  // The list moved on, or the session dropped, while a preview waits: nothing is sent, the owner previews again.
  const held = step.status === 'preview' ? step.preview : null;
  useEffect(() => {
    if (!held) return;
    if (!o.connected) setStep({ status: 'changed', why: 'offline' });
    else if (o.revision !== null && o.revision !== held.revision)
      setStep({ status: 'changed', why: 'revision' });
  }, [held, o.connected, o.revision]);

  // The preview's time passes on the clock: Confirm stops being offered then.
  useEffect(() => {
    if (!held) return;
    const left = Date.parse(held.expires) - Date.now();
    if (!(left > 0)) {
      setStep({ status: 'expired' });
      return;
    }
    const id = setTimeout(() => {
      setNow(Date.now());
      setStep((s) => (s.status === 'preview' && s.preview === held ? { status: 'expired' } : s));
    }, left + 50);
    return () => clearTimeout(id);
  }, [held]);

  const readListAgain = useCallback(() => void qc.invalidateQueries({ queryKey: READS }), [qc]);

  const askPreview = useCallback(
    async (asked: EquipmentReviewRequest): Promise<HomeEquipmentStep> => {
      if (!api || inFlight.current || !o.shown || !o.connected) return step;
      const from = generation.current;
      inFlight.current = true;
      setStep({ status: 'previewing', asked });
      let next: HomeEquipmentStep;
      try {
        const out = await api.call('equipment.review', { action: 'preview', ...asked });
        if (out.status === 'preview')
          next = homeEquipmentPreviewAnswers(asked, out)
            ? { status: 'preview', asked, preview: out }
            : { status: 'unmatched' };
        else if (out.status === 'refused')
          next = { status: 'refused', at: 'preview', why: out.why, device: asked.device };
        else next = { status: 'unmatched' };
      } catch (error) {
        next = answerLost(error)
          ? { status: 'lost', at: 'preview' }
          : { status: 'failed', at: 'preview', error };
      } finally {
        if (generation.current === from) inFlight.current = false;
      }
      if (generation.current !== from) return { status: 'idle' };
      setNow(Date.now());
      if (next.status !== 'preview') readListAgain();
      setStep(next);
      return next;
    },
    [api, o.shown, o.connected, readListAgain, step],
  );

  const checks = useMemo(() => (preview ? homeEquipmentCheckKeys(preview) : []), [preview]);
  const left = checks.filter((k) => !ticked.has(k)).length;
  const fresh = !!held && o.revision === held.revision && now < Date.parse(held.expires);
  const mayConfirm = !!held && left === 0 && fresh && o.connected && o.shown && !o.reading;

  const confirm = useCallback(async (): Promise<HomeEquipmentStep> => {
    if (!api || inFlight.current || !o.shown || o.reading || step.status !== 'preview') return step;
    const { asked, preview: shownPreview } = step;
    // Nothing that may be stale is sent: the owner previews again.
    if (!o.connected || o.revision !== shownPreview.revision) {
      const next: HomeEquipmentStep = { status: 'changed', why: o.connected ? 'revision' : 'offline' };
      setStep(next);
      return next;
    }
    if (checks.some((k) => !ticked.has(k))) return step;
    const input = homeEquipmentConfirmInput(asked, shownPreview, Date.now());
    if (!input) {
      const next: HomeEquipmentStep = { status: 'expired' };
      setStep(next);
      return next;
    }
    const from = generation.current;
    inFlight.current = true;
    setStep({ status: 'confirming', asked, preview: shownPreview });
    let next: HomeEquipmentStep;
    try {
      const out = await api.call('equipment.review', input);
      if (out.status === 'saved') next = { status: 'saved', entry: out.entry };
      else if (out.status === 'refused')
        next = { status: 'refused', at: 'confirm', why: out.why, device: asked.device };
      else next = { status: 'lost', at: 'confirm' };
    } catch (error) {
      next = answerLost(error)
        ? { status: 'lost', at: 'confirm' }
        : { status: 'failed', at: 'confirm', error };
    } finally {
      if (generation.current === from) inFlight.current = false;
    }
    if (generation.current !== from) return { status: 'idle' };
    readListAgain();
    setStep(next);
    return next;
  }, [api, step, o.shown, o.reading, o.connected, o.revision, checks, ticked, readListAgain]);

  return {
    step,
    /** The preview shown now; null without one. */
    preview,
    askPreview,
    confirm,
    /** Back to the form, or closed: any preview is dropped. */
    reset: useCallback(() => {
      if (!inFlight.current) setStep({ status: 'idle' });
    }, []),
    /** Every part to tick, in order, and those ticked. */
    checks,
    ticked,
    tick: useCallback((key: HomeEquipmentCheckKey, on: boolean) => {
      setTicked((was) => {
        const next = new Set(was);
        if (on) next.add(key);
        else next.delete(key);
        return next;
      });
    }, []),
    /** Parts left to tick. */
    left,
    mayConfirm,
    busy: step.status === 'previewing' || step.status === 'confirming',
  };
}
