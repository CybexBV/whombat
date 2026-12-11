/**
 * Telling the Whombat what is on screen (`viewing.set`, session minor 27; Whombat notifications.md): the box keeps back
 * the push for a message the person is reading already and sends every other one.
 *
 * The app says what is in front of the person (`set`): a conversation and the thread open in it, or null when nothing
 * is (another page, the app or tab in the background, the window without focus, nobody at it). The reporter sends it
 * only over an open session to a box that knows the op, never dials for it, sends only a change, and tells a new
 * connection again (the box forgets with every closed connection). A failure waits for the next change or connection:
 * the worst a missed one does is a push the person didn't need.
 */
import { protocolAtLeast, VIEWING_MINOR } from '@whombat/protocol/session';
import { sessionOps } from './managed-ops';
import type { ApplianceSession } from './types';

/** What is on screen: a conversation, and the thread open in it (null for its main list). */
export interface ScreenView {
  conversationId: string;
  threadRootId: string | null;
}

export function sameView(a: ScreenView | null, b: ScreenView | null): boolean {
  if (a === null || b === null) return a === b;
  return a.conversationId === b.conversationId && a.threadRootId === b.threadRootId;
}

/** Changes closer together than this go as one (a page that redirects, a tab that blurs and focuses). */
export const VIEWING_SETTLE_MS = 150;

export class ViewingReporter {
  private wanted: ScreenView | null = null;
  /** What the box behind this connection knows; null after every (re)connection, as the box's is. */
  private told: ScreenView | null = null;
  /** Counts lost connections, so an answer from before one doesn't count for the next. */
  private epoch = 0;
  private sending = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly offState: () => void;
  private closed = false;

  constructor(
    private readonly session: ApplianceSession,
    private readonly settleMs = VIEWING_SETTLE_MS,
  ) {
    this.offState = session.onState((state) => {
      if (state.status !== 'open') {
        this.epoch += 1;
        this.told = null;
        return;
      }
      this.schedule();
    });
  }

  /** What is on screen now. Leaving the view flushes at once so background suspension does not hold it up. */
  set(view: ScreenView | null): void {
    if (this.closed || sameView(view, this.wanted)) return;
    this.wanted = view ? { conversationId: view.conversationId, threadRootId: view.threadRootId } : null;
    if (this.wanted === null) {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      void this.flush();
      return;
    }
    this.schedule();
  }

  close(): void {
    this.closed = true;
    this.offState();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.settleMs);
  }

  private async flush(): Promise<void> {
    if (this.closed || this.sending) return;
    const state = this.session.state();
    if (state.status !== 'open' || !protocolAtLeast(state.info.protocol, VIEWING_MINOR)) return;
    if (sameView(this.wanted, this.told)) return;
    const view = this.wanted;
    const epoch = this.epoch;
    this.sending = true;
    let sent = false;
    try {
      await sessionOps.viewingSet(this.session, view);
      sent = epoch === this.epoch && this.session.state().status === 'open';
    } catch {
      // The next change or connection tries again.
    } finally {
      this.sending = false;
    }
    if (!sent) return;
    this.told = view;
    if (!sameView(this.wanted, this.told)) {
      if (this.wanted === null) void this.flush();
      else this.schedule();
    }
  }
}
