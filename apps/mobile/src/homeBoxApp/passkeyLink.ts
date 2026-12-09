/**
 * The person's Home boxes in “Use your passkey on all your Whombats” (docs/decisions/home.md, “Your passkey on a Home
 * box”): the ones the list this phone keeps doesn't name yet, and, when the person links, a session with each that opens
 * in time, as a link target beside the Whombats. Each is held only while the link runs.
 */
import type { HomeConnection } from '@whombat/client/home-box-app';
import { homeBoxName, missingHomeBoxes } from '@whombat/client/home-box-app';
import type { PersonalPasskeyHomeTarget, PersonalPasskeyListStore } from '@whombat/client/managed';
import { useMemo, useRef } from 'react';
import { useI18n } from '../i18n';
import { useHomeDevice } from './device';
import { useHomeBoxes } from './entries';
import { holdHomeBox } from './held';
import { connectHomeBox } from './scope';

/** How long a Home box's session may take to open before the link goes on without it. */
const OPEN_WAIT_MS = 10_000;

/** Resolves once the connection is open, or false when it was refused, closed for good, or took too long. */
function opened(connection: HomeConnection, waitMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let off = () => {};
    const timer = setTimeout(() => settle(false), waitMs);
    function settle(ok: boolean) {
      clearTimeout(timer);
      off();
      resolve(ok);
    }
    const check = () => {
      const st = connection.state();
      if (st.phase === 'open') settle(true);
      else if (st.phase === 'refused' || (st.phase === 'closed' && st.retryAt === null)) settle(false);
    };
    off = connection.subscribe(check);
    check();
  });
}

export interface HomeLinkTargets {
  /** The person's Home boxes (ready) that your passkey's kept list doesn't name, by their names. */
  missing: { box: string; name: string }[];
  /** A session with each that opens in time, as link targets, and `release` to let them go once the link is done. */
  open(): Promise<{ targets: PersonalPasskeyHomeTarget[]; release(): void }>;
}

/** `epoch`: a change reads the kept list again (after a link). */
export function useHomeLinkTargets(
  list: PersonalPasskeyListStore | null,
  on: boolean,
  epoch: number,
): HomeLinkTargets {
  const device = useHomeDevice();
  const boxes = useHomeBoxes();
  const { rawLocale } = useI18n();
  const latest = useRef({ boxes, locale: rawLocale });
  latest.current = { boxes, locale: rawLocale };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `epoch` reads the kept list again after a link.
  const missing = useMemo(
    () =>
      on && device && list
        ? missingHomeBoxes(boxes.entries, list.get(), list.unlinked()).map((box) => {
            const entry = boxes.entries.find((e) => e.box === box);
            return { box, name: entry ? homeBoxName(entry) : box };
          })
        : [],
    [on, device, list, boxes.entries, epoch],
  );
  return {
    missing,
    async open() {
      if (!device || missing.length === 0) return { targets: [], release: () => {} };
      const held = missing.map((m) =>
        holdHomeBox(m.box, () =>
          connectHomeBox(m.box, device, {
            get current() {
              const { boxes: b, locale } = latest.current;
              return { entry: b.entries.find((e) => e.box === m.box) ?? null, boxes: b, locale };
            },
          }),
        ),
      );
      const release = () => {
        for (const h of held) h.release();
      };
      const targets = (
        await Promise.all(
          held.map(async (h, i): Promise<PersonalPasskeyHomeTarget | null> => {
            if (!(await opened(h.connection, OPEN_WAIT_MS))) return null;
            const session = h.connection.session();
            return session
              ? { kind: 'homebox', appliance: h.box, home: session, name: missing[i]?.name ?? null }
              : null;
          }),
        )
      ).filter((t) => t !== null);
      return { targets, release };
    },
  };
}
