/**
 * The Security page (`things.security`, Whombat security-watch.md): the page's read, asked only of a Whombat that has it,
 * Ignore with Bring it back (`things.ignoreSecurity`), whose answer is the whole page as it is then, and Update
 * (`things.updateSecurity`), on the page and on a problem's card in the chat. Works in React DOM and React Native.
 */
import { useQueryClient } from '@tanstack/react-query';
import { chatThreadHref, type SecurityFinding, type SecurityView } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { protocolAtLeast, SECURITY_MINOR } from '@whombat/protocol/session';
import { useCallback, useRef, useState } from 'react';
import { commitOutcomeText, hostErrorInfo } from '../hosts/errors';
import { patchEndpoint } from '../query/cache';
import { queryKeys } from '../query/keys';
import { useSessionProtocol, useWhombat } from './context';
import { queryHook } from './queries';

const useSecurityQuery = queryHook(api.things.security);

/** The box compares once an hour and answers from its last pass. */
const SECURITY_STALE_MS = 60_000;
/** How often the page is read again while the first comparison or the assistant's look is still going on. */
const SECURITY_POLL_MS = 20_000;

/** Whether the page is about to change by itself: before the first comparison, or while the assistant looks or updates. */
function securityBusy(view: SecurityView | undefined): boolean {
  return !!view && (view.readAt === null || view.findings.some((f) => f.checking || f.update === 'doing'));
}

/** Known security problems in what the person runs; `supported` false on an older Whombat, which is asked nothing. */
export function useSecurityProblems(burrow: string) {
  const supported = protocolAtLeast(useSessionProtocol(), SECURITY_MINOR);
  const query = useSecurityQuery(supported ? { params: { burrow } } : null, {
    retry: false,
    staleTime: SECURITY_STALE_MS,
    refetchInterval: (q) => (securityBusy(q.state.data) ? SECURITY_POLL_MS : false),
  });
  return { supported, ...query };
}

/** How a press went: the toast's words, Undo when it can be taken back, and whether it failed. */
export type SecurityNote = (message: string, options?: { undo?: () => void; failed?: boolean }) => void;

export interface SecurityIgnoreWords {
  ignoredDone: (title: string) => string;
  backDone: (title: string) => string;
  failedPress: string;
}

export interface SecurityIgnore {
  /** Ignore (`ignored` true) or Bring it back (false). */
  set(finding: Pick<SecurityFinding, 'id' | 'title'>, ignored: boolean): void;
  /** Whether a press on this finding is still waiting for the box. */
  busy(id: string): boolean;
}

/** Ignore and Bring it back, each with Undo in the toast. */
export function useSecurityIgnore(
  burrow: string,
  words: SecurityIgnoreWords,
  note: SecurityNote,
): SecurityIgnore {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set());
  const ref = useRef({ words, note });
  ref.current = { words, note };
  // Each answer is the whole page, so one that comes in after a later press's answer is older than what is shown.
  const order = useRef({ sent: 0, shown: 0 });

  const press = useCallback(
    async (finding: Pick<SecurityFinding, 'id' | 'title'>, ignored: boolean, toast: boolean) => {
      const turn = ++order.current.sent;
      setRunning((s) => new Set(s).add(finding.id));
      try {
        const result = await client.request(api.things.ignoreSecurity, {
          params: { burrow, finding: finding.id },
          body: { ignored },
        });
        const w = ref.current.words;
        if (result.status !== 'ok') {
          ref.current.note(commitOutcomeText(result) ?? w.failedPress, { failed: true });
          return;
        }
        // A read already on its way may still hold the page from before the press.
        await qc.cancelQueries({ queryKey: queryKeys.scope('things.security', { burrow }) });
        if (turn > order.current.shown) {
          order.current.shown = turn;
          patchEndpoint<SecurityView>(qc, 'things.security', () => result.data, { burrow });
        }
        if (toast)
          ref.current.note(ignored ? w.ignoredDone(finding.title) : w.backDone(finding.title), {
            undo: () => void press(finding, !ignored, false),
          });
      } catch (error) {
        ref.current.note(hostErrorInfo(error).message || ref.current.words.failedPress, { failed: true });
      } finally {
        setRunning((s) => {
          const next = new Set(s);
          next.delete(finding.id);
          return next;
        });
      }
    },
    [client, qc, burrow],
  );

  const set = useCallback(
    (finding: Pick<SecurityFinding, 'id' | 'title'>, ignored: boolean) => void press(finding, ignored, true),
    [press],
  );
  const busy = useCallback((id: string) => running.has(id), [running]);
  return { set, busy };
}

/**
 * *Update* on a security card or the Security page (`things.updateSecurity`): the person's yes to updating what these
 * findings name. The card and the page follow by themselves; `note` hears it started, or why it didn't, and gets the
 * thread that says how it goes.
 */
export function useSecurityUpdate(
  burrow: string,
  words: Pick<SecurityIgnoreWords, 'failedPress'> & { started: string },
  note: (message: string, options: { failed: boolean; thread: string | null }) => void,
) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const pressed = useRef(false);
  const ref = useRef({ words, note });
  ref.current = { words, note };
  const update = useCallback(
    async (findingIds: readonly string[]) => {
      // Two quick taps are one press.
      if (pressed.current || !findingIds.length) return;
      pressed.current = true;
      setBusy(true);
      try {
        const result = await client.request(api.things.updateSecurity, {
          params: { burrow },
          body: { findingIds: [...findingIds] },
        });
        const w = ref.current.words;
        if (result.status === 'ok')
          ref.current.note(w.started, {
            failed: false,
            thread: chatThreadHref('chat', result.data.threadRootId),
          });
        else ref.current.note(commitOutcomeText(result) ?? w.failedPress, { failed: true, thread: null });
      } catch (error) {
        ref.current.note(hostErrorInfo(error).message || ref.current.words.failedPress, {
          failed: true,
          thread: null,
        });
      } finally {
        pressed.current = false;
        setBusy(false);
        void qc.invalidateQueries({ queryKey: queryKeys.scope('things.security', { burrow }) });
      }
    },
    [client, qc, burrow],
  );
  return { update: (ids: readonly string[]) => void update(ids), busy };
}
