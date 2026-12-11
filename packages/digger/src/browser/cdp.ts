/**
 * Direct Chrome DevTools Protocol (CDP) `CdpBrowserDriver` for Digger's browser tools.
 *
 * Talks straight to Chromium over the runner's CDP relay (`http://127.0.0.1:47105` in a pod) using
 * Node's built-in `http` and `net` modules (no external binary, no per-task daemon, no HTTP_PROXY
 * interference on loopback). Every tool — navigation, accessibility snapshots, click, type, press,
 * scroll, back, text extraction, console/eval, screenshots, and Vault login fills — shares one
 * pinned CDP WebSocket connection and cancels immediately on Stop (`AbortSignal`).
 */
import { type CdpAxNode, formatAxTree, parseKeyChord } from './ax-tree.js';
import { CDP_CONNECT_TIMEOUT_MS, CdpCancelledError, CdpClient, type CdpEvent } from './cdp-client.js';
import type {
  BrowserDriver,
  ConsoleMessage,
  ConsoleResult,
  DocumentCheck,
  DriverCallOptions,
  EvalResult,
  JsError,
  NavigateOptions,
  NavigateResult,
  RefusedPage,
  ScreenshotResult,
  SnapshotResult,
} from './types.js';
import { normalizeOrigin } from './url-safety.js';

export type { CdpAxNode, FormattedSnapshot, KeyChord } from './ax-tree.js';
export { formatAxTree, parseKeyChord } from './ax-tree.js';
export type { CdpEvent } from './cdp-client.js';
export { CdpCancelledError, CdpClient } from './cdp-client.js';

const MAX_CONSOLE_MESSAGES = 200;
const MAX_JS_ERRORS = 100;
const CONNECT_TIMEOUT_MS = CDP_CONNECT_TIMEOUT_MS;
/** Every document a frame loads, held before Chromium sends the request (redirect hops included). */
const DOCUMENT_REQUESTS = { patterns: [{ resourceType: 'Document', requestStage: 'Request' }] };
/** How long a new window may wait at its start while its requests are put under the check. */
const NEW_WINDOW_HOLD_MS = 10_000;

/** A page target Chromium attached this connection to, as `Target.attachedToTarget` reports it. */
interface AttachedPage {
  readonly sessionId: string;
  readonly targetId: string;
  readonly type: string;
  readonly openerId: string | null;
  /** True for a target that just started and waits for this connection before it loads anything. */
  readonly waiting: boolean;
}

function attachedPage(params: Record<string, unknown>): AttachedPage | null {
  const info =
    params.targetInfo && typeof params.targetInfo === 'object'
      ? (params.targetInfo as Record<string, unknown>)
      : {};
  if (typeof params.sessionId !== 'string' || typeof info.targetId !== 'string') return null;
  return {
    sessionId: params.sessionId,
    targetId: info.targetId,
    type: typeof info.type === 'string' ? info.type : '',
    openerId: typeof info.openerId === 'string' && info.openerId ? info.openerId : null,
    waiting: params.waitingForDebugger === true,
  };
}

/** What `browser_navigate` is waiting on: the check it brought and what the page's own frame did meanwhile. */
interface NavigationWatch {
  readonly sessionId: string;
  readonly check: DocumentCheck | null;
  paused(url: string): void;
  refused(page: RefusedPage): void;
}

/* CdpBrowserDriver ------------------------------------------------------------------------------------------------ */

interface TargetInfo {
  readonly targetId?: string;
  readonly type?: string;
  readonly url?: string;
}

function normalizeRefKey(ref: string): string {
  const trimmed = ref.trim();
  return trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
}

function formatRemoteObject(arg: Record<string, unknown>): string {
  if (typeof arg.value === 'string') return arg.value;
  if (arg.value !== undefined) return String(arg.value);
  if (typeof arg.description === 'string') return arg.description;
  if (typeof arg.type === 'string') return `[${arg.type}]`;
  return '';
}

/**
 * Page targets currently claimed by live drivers in this process (`${cdpUrl}\0${targetId}` -> owning driver), so
 * concurrent turns in the same pod never attach to or release each other's tab.
 */
const claimedTargets = new Map<string, CdpBrowserDriver>();
const targetPickQueues = new Map<string, Promise<void>>();

function claimKey(cdpUrl: string, targetId: string): string {
  return `${cdpUrl}\0${targetId}`;
}

/**
 * Serializes target selection and creation per `cdpUrl` so concurrent turns never race on `Target.getTargets` /
 * `Target.createTarget` and attach to the same freshly created blank tab.
 */
async function withTargetPickLock<T>(cdpUrl: string, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  const prev = targetPickQueues.get(cdpUrl) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => mine);
  targetPickQueues.set(cdpUrl, tail);
  void tail.finally(() => {
    if (targetPickQueues.get(cdpUrl) === tail) targetPickQueues.delete(cdpUrl);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new CdpCancelledError());
        return;
      }
      const onAbort = () => reject(new CdpCancelledError());
      signal.addEventListener('abort', onAbort, { once: true });
      void prev.then(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
    return await fn();
  } finally {
    release();
  }
}

export class CdpBrowserDriver implements BrowserDriver {
  readonly #cdpUrl: string;
  #client: CdpClient | null = null;
  #targetId: string | null = null;
  #claimedTargetKey: string | null = null;
  readonly #createdTargetIds = new Set<string>();
  #sessionId: string | null = null;
  #connecting: Promise<void> | null = null;
  #closed = false;
  #refs = new Map<string, number>();
  readonly #consoleMessages: ConsoleMessage[] = [];
  readonly #jsErrors: JsError[] = [];
  #detachEvents: (() => void) | null = null;
  /** The address check for every document the attached page loads, whoever starts it. */
  #documentCheck: DocumentCheck | null = null;
  /** Sessions whose document requests are held for the check. */
  readonly #guardedSessions = new Set<string>();
  /** Each attached session's own (top) frame. */
  readonly #mainFrames = new Map<string, string>();
  #navigation: NavigationWatch | null = null;
  /** A document the page's own frame was refused outside `navigate`, not yet reported. */
  #refusedPage: RefusedPage | null = null;
  /**
   * The turn's pages: the one the tools drive and every window one of them opened. A window opened from one of these
   * is checked like the page itself; any other window is none of this turn's business.
   */
  readonly #ownTargets = new Set<string>();
  /** Sessions held on the turn's other windows (a popup, a page left for a login window), by target. */
  readonly #otherPages = new Map<string, string>();
  /** The connection whose new windows are watched, so the watch starts once per connection. */
  #watchingPagesOf: CdpClient | null = null;
  /** Pages already open when the watch started, collected while it starts. */
  #sweep: AttachedPage[] | null = null;

  constructor(cdpUrl: string) {
    this.#cdpUrl = cdpUrl;
  }

  currentPagePin(): string | null {
    if (this.#closed || !this.#client || this.#client.closed || !this.#targetId || !this.#sessionId) {
      return null;
    }
    return `${this.#targetId}:${this.#sessionId}`;
  }

  /**
   * Checks every document the page loads from now on, for the rest of the session: a link, a key press, a form or
   * the page's own script can't take the page to an address `browser_navigate` would refuse. The check runs before
   * Chromium sends the request; a refused frame inside the page stays empty, and only the page's own frame counts as
   * where the page went (`takeRefusedPage`). A new tab or window the page opens is held at its start and checked the
   * same way before its first request, for as long as it lives; a refused one stays empty.
   */
  guardDocuments(check: DocumentCheck): void {
    this.#documentCheck = check;
  }

  takeRefusedPage(): RefusedPage | null {
    const refused = this.#refusedPage;
    this.#refusedPage = null;
    return refused;
  }

  #forgetPageRefusal(): void {
    if (!this.#refusedPage?.otherWindow) this.#refusedPage = null;
  }

  async #ensureConnected(options: DriverCallOptions): Promise<{ client: CdpClient; sessionId: string }> {
    if (this.#closed) throw new Error('The browser session is closed.');
    if (options.signal.aborted) throw new CdpCancelledError();
    if (this.#client && !this.#client.closed && this.#sessionId && this.#targetId) {
      if (
        this.#documentCheck &&
        (!this.#guardedSessions.has(this.#sessionId) || this.#watchingPagesOf !== this.#client)
      ) {
        await this.#guardPage(this.#client, this.#sessionId, this.#targetId, options);
      }
      return { client: this.#client, sessionId: this.#sessionId };
    }
    if (!this.#connecting) {
      this.#connecting = this.#connect(options).finally(() => {
        this.#connecting = null;
      });
    }
    await this.#connecting;
    if (!this.#client || this.#client.closed || !this.#sessionId) {
      throw new Error('Could not attach to a browser page.');
    }
    return { client: this.#client, sessionId: this.#sessionId };
  }

  async #connect(options: DriverCallOptions): Promise<void> {
    // A connection that lost its page goes first: left open, it would keep holding new windows nobody lets go of, and
    // the turn's other windows it holds would wait for checks nobody answers.
    this.#dropConnection();
    const client = await CdpClient.open(
      this.#cdpUrl,
      options.signal,
      Math.max(options.timeoutMs, CONNECT_TIMEOUT_MS),
    );
    if (this.#closed) {
      client.close();
      throw new Error('The browser session is closed.');
    }
    try {
      const targetId = await withTargetPickLock(this.#cdpUrl, options.signal, async () => {
        if (this.#closed) throw new Error('The browser session is closed.');
        const { targetInfos = [] } = await client.send<{ targetInfos?: TargetInfo[] }>(
          'Target.getTargets',
          {},
          undefined,
          options,
        );
        const pages = targetInfos.filter(
          (t): t is TargetInfo & { targetId: string } =>
            t.type === 'page' &&
            typeof t.targetId === 'string' &&
            !String(t.url ?? '').startsWith('devtools://') &&
            !String(t.url ?? '').startsWith('chrome-extension://'),
        );
        // A blank page nobody else in this pod holds, and never one of the turn's own windows: the watch on new windows
        // holds those for the check again, or closes one it can't hold. Chromium can list a window that has just loaded
        // with no address yet, so it looks blank here.
        const isFree = (id: string) => {
          const owner = claimedTargets.get(claimKey(this.#cdpUrl, id));
          return !owner || owner === this;
        };
        let picked = pages.find(
          (p) =>
            (!p.url || p.url === 'about:blank') && !this.#ownTargets.has(p.targetId) && isFree(p.targetId),
        )?.targetId;
        let createdTarget = false;
        if (!picked) {
          try {
            const created = await client.send<{ targetId?: string }>(
              'Target.createTarget',
              { url: 'about:blank' },
              undefined,
              options,
            );
            picked = created.targetId;
            if (picked) createdTarget = true;
          } catch {
            // Never steal a tab claimed by another concurrent turn; fail instead if none is free.
            picked = pages.find((p) => isFree(p.targetId))?.targetId;
          }
        }
        if (!picked) throw new Error('No browser page target is available.');
        const key = claimKey(this.#cdpUrl, picked);
        claimedTargets.set(key, this);
        this.#claimedTargetKey = key;
        if (createdTarget) this.#createdTargetIds.add(picked);
        return picked;
      });
      this.#client = client;
      this.#attachEventListeners(client);
      await this.#attachToTarget(client, targetId, options);
    } catch (err) {
      this.#releaseClaim();
      client.close();
      if (this.#client === client) this.#client = null;
      throw err;
    }
  }

  #attachEventListeners(client: CdpClient): void {
    this.#detachEvents?.();
    this.#detachEvents = client.on((event) => {
      if (event.method === 'Target.attachedToTarget') {
        // Only the browser-wide watch matters here; this connection watches nothing inside a page.
        if (!event.sessionId) this.#onPageAttached(client, event.params);
        return;
      }
      if (event.method === 'Target.detachedFromTarget') {
        const detached = typeof event.params.sessionId === 'string' ? event.params.sessionId : '';
        this.#guardedSessions.delete(detached);
        this.#mainFrames.delete(detached);
        for (const [targetId, sessionId] of this.#otherPages) {
          if (sessionId === detached) this.#otherPages.delete(targetId);
        }
        if (detached && detached === this.#sessionId) {
          this.#releaseClaim();
          this.#sessionId = null;
          this.#targetId = null;
          this.#refs.clear();
        }
        return;
      }
      if (event.method === 'Fetch.requestPaused') {
        this.#onDocumentPaused(client, event);
        return;
      }
      if (
        event.method === 'Page.javascriptDialogOpening' &&
        event.sessionId &&
        event.sessionId !== this.#sessionId &&
        this.#guardedSessions.has(event.sessionId)
      ) {
        // A page the tools left for a login window still reports its dialogs here; one left open would freeze it.
        void client.send('Page.handleJavaScriptDialog', { accept: false }, event.sessionId).catch(() => {});
        return;
      }
      if (event.sessionId !== this.#sessionId) return;
      if (event.method === 'Runtime.consoleAPICalled') {
        const type = typeof event.params.type === 'string' ? event.params.type : 'log';
        const args = Array.isArray(event.params.args) ? event.params.args : [];
        const text = args
          .map((a) =>
            a && typeof a === 'object' ? formatRemoteObject(a as Record<string, unknown>) : String(a),
          )
          .join(' ');
        this.#consoleMessages.push({ type, text });
        if (this.#consoleMessages.length > MAX_CONSOLE_MESSAGES) this.#consoleMessages.shift();
      } else if (event.method === 'Runtime.exceptionThrown') {
        const details =
          event.params.exceptionDetails && typeof event.params.exceptionDetails === 'object'
            ? (event.params.exceptionDetails as Record<string, unknown>)
            : {};
        const excObj =
          details.exception && typeof details.exception === 'object'
            ? (details.exception as Record<string, unknown>)
            : null;
        const message =
          (excObj && typeof excObj.description === 'string' && excObj.description) ||
          (typeof details.text === 'string' && details.text) ||
          'Uncaught exception';
        this.#jsErrors.push({ message });
        if (this.#jsErrors.length > MAX_JS_ERRORS) this.#jsErrors.shift();
      } else if (event.method === 'Page.javascriptDialogOpening' && this.#sessionId) {
        const msg = typeof event.params.message === 'string' ? event.params.message : '';
        const type = typeof event.params.type === 'string' ? event.params.type : 'dialog';
        this.#consoleMessages.push({ type: 'dialog', text: `Auto-dismissed ${type}: ${msg}` });
        if (this.#consoleMessages.length > MAX_CONSOLE_MESSAGES) this.#consoleMessages.shift();
        void client.send('Page.handleJavaScriptDialog', { accept: false }, this.#sessionId).catch(() => {});
      }
    });
  }

  async #attachToTarget(client: CdpClient, targetId: string, options: DriverCallOptions): Promise<void> {
    const previous =
      this.#sessionId && this.#targetId && this.#targetId !== targetId
        ? { sessionId: this.#sessionId, targetId: this.#targetId }
        : null;
    // A window of the turn's is already held for the check; the tools take over that session.
    let sessionId = this.#otherPages.get(targetId);
    if (sessionId) {
      this.#otherPages.delete(targetId);
    } else {
      const attached = await client.send<{ sessionId?: string }>(
        'Target.attachToTarget',
        { targetId, flatten: true },
        undefined,
        options,
      );
      sessionId = attached.sessionId;
    }
    if (!sessionId) throw new Error('Could not attach to browser tab.');
    if (previous) {
      if (this.#guardedSessions.has(previous.sessionId)) {
        // The page left behind is still the turn's: where it goes next is checked too.
        this.#otherPages.set(previous.targetId, previous.sessionId);
      } else {
        await client.send('Target.detachFromTarget', { sessionId: previous.sessionId }).catch(() => {});
      }
    }
    this.#targetId = targetId;
    this.#sessionId = sessionId;
    this.#refs.clear();
    await Promise.all([
      client.send('Page.enable', {}, sessionId, options),
      client.send('Runtime.enable', {}, sessionId, options),
      client.send('DOM.enable', {}, sessionId, options),
      client.send('Accessibility.enable', {}, sessionId, options),
    ]);
    if (this.#documentCheck) await this.#guardPage(client, sessionId, targetId, options);
  }

  /**
   * Holds every document request of the page the tools drive for the address check, from now until its session ends,
   * and watches for new windows so the ones it opens are checked too.
   */
  async #guardPage(
    client: CdpClient,
    sessionId: string,
    targetId: string,
    options: DriverCallOptions,
  ): Promise<void> {
    this.#ownTargets.add(targetId);
    if (!this.#guardedSessions.has(sessionId)) {
      await this.#rememberMainFrame(client, sessionId, options);
      await client.send('Fetch.enable', DOCUMENT_REQUESTS, sessionId, options);
      this.#guardedSessions.add(sessionId);
    }
    await this.#watchNewPages(client, options);
  }

  /**
   * Holds every new tab or window at its start until this connection lets it go, so one the turn's pages opened (a
   * link to a new tab, the page's script opening a window) is checked like the page before its first request. Only a
   * browser-wide watch sees new windows: a page's own watch sees its frames and workers, not the windows it opens.
   */
  async #watchNewPages(client: CdpClient, options: DriverCallOptions): Promise<void> {
    if (this.#watchingPagesOf === client) return;
    // Starting the watch also attaches to every page already open; Chromium reports those before it answers.
    const alreadyOpen: AttachedPage[] = [];
    this.#sweep = alreadyOpen;
    try {
      await client.send(
        'Target.setAutoAttach',
        { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }] },
        undefined,
        options,
      );
    } finally {
      this.#sweep = null;
    }
    this.#watchingPagesOf = client;
    for (const page of alreadyOpen) {
      // The turn's other windows (after a reconnect) are checked again from now on; everything else is let go.
      const ours =
        page.targetId !== this.#targetId &&
        (this.#ownTargets.has(page.targetId) ||
          (page.openerId !== null && this.#ownTargets.has(page.openerId)));
      if (!ours) {
        await client.send('Target.detachFromTarget', { sessionId: page.sessionId }).catch(() => {});
        continue;
      }
      const held = await this.#holdWindow(client, page).then(
        () => true,
        () => false,
      );
      // One of the turn's windows that can't be checked any more must not stay open unchecked.
      if (!held) await client.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
    }
  }

  #onPageAttached(client: CdpClient, params: Record<string, unknown>): void {
    const page = attachedPage(params);
    if (!page) return;
    // Pages already open (and ones this driver attaches to itself) don't wait; the watch's start sorts out the first.
    if (!page.waiting) {
      this.#sweep?.push(page);
      return;
    }
    void this.#admitNewPage(client, page);
  }

  /** A new tab or window, held at its start: the turn's own is checked from its first request on, any other let go. */
  async #admitNewPage(client: CdpClient, page: AttachedPage): Promise<void> {
    const ours =
      this.#documentCheck !== null &&
      page.type === 'page' &&
      page.openerId !== null &&
      this.#ownTargets.has(page.openerId);
    if (!ours) {
      await client.send('Runtime.runIfWaitingForDebugger', {}, page.sessionId).catch(() => {});
      await client.send('Target.detachFromTarget', { sessionId: page.sessionId }).catch(() => {});
      return;
    }
    try {
      await this.#holdWindow(client, page);
    } catch {
      // Its requests can't be held for the check, so it must not load at all.
      await client.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
      return;
    }
    await client.send('Runtime.runIfWaitingForDebugger', {}, page.sessionId).catch(() => {});
  }

  /** Holds every document request of one of the turn's other windows for the check, until its session ends. */
  async #holdWindow(client: CdpClient, page: AttachedPage): Promise<void> {
    this.#ownTargets.add(page.targetId);
    // A page's own frame has the page's id. Asking the page instead would wait on a window still held at its start.
    this.#mainFrames.set(page.sessionId, page.targetId);
    await client.send('Fetch.enable', DOCUMENT_REQUESTS, page.sessionId, { timeoutMs: NEW_WINDOW_HOLD_MS });
    this.#guardedSessions.add(page.sessionId);
    this.#otherPages.set(page.targetId, page.sessionId);
  }

  async #rememberMainFrame(client: CdpClient, sessionId: string, options: DriverCallOptions): Promise<void> {
    const id = await client
      .send<{ frameTree?: { frame?: { id?: unknown } } }>('Page.getFrameTree', {}, sessionId, options)
      .then((tree) => (typeof tree.frameTree?.frame?.id === 'string' ? tree.frameTree.frame.id : null))
      .catch(() => null);
    if (id) this.#mainFrames.set(sessionId, id);
  }

  /**
   * One document request held before Chromium sends it: continued when its address passes the check, failed
   * otherwise. Frames inside the page load documents too; only the page's own frame says where the page went, so a
   * refused frame just stays empty.
   */
  #onDocumentPaused(client: CdpClient, event: CdpEvent): void {
    const sessionId = event.sessionId;
    const requestId = typeof event.params.requestId === 'string' ? event.params.requestId : '';
    if (!sessionId || !requestId) return;
    const reqObj =
      event.params.request && typeof event.params.request === 'object'
        ? (event.params.request as Record<string, unknown>)
        : {};
    const reqUrl = typeof reqObj.url === 'string' ? reqObj.url : '';
    const frameId = typeof event.params.frameId === 'string' ? event.params.frameId : null;
    const mainFrameId = this.#mainFrames.get(sessionId) ?? null;
    // Unknown either way counts as the page itself, so a check is never skipped.
    const isPage = !mainFrameId || !frameId || frameId === mainFrameId;
    const watch = this.#navigation?.sessionId === sessionId ? this.#navigation : null;
    if (isPage && reqUrl) watch?.paused(reqUrl);
    const check = watch?.check ?? this.#documentCheck;

    const proceed = () => client.send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
    const refuse = (reason: string) => {
      if (isPage) {
        const page: RefusedPage =
          sessionId === this.#sessionId
            ? { url: reqUrl, reason }
            : { url: reqUrl, reason, otherWindow: true };
        // A navigation still waiting reports it itself; anything else waits for the next browser tool.
        if (watch && this.#navigation === watch) watch.refused(page);
        else this.#refusedPage = page;
      }
      return client
        .send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId)
        .catch(() => {});
    };
    if (!check) {
      void proceed();
      return;
    }
    void check(reqUrl).then(
      (refusal) => (refusal ? refuse(refusal) : proceed()),
      () => refuse('Could not verify the address.'),
    );
  }

  async navigate(url: string, options: NavigateOptions): Promise<NavigateResult> {
    const { client, sessionId } = await this.#ensureConnected(options);
    const redirectChain: string[] = [];
    let blocked: RefusedPage | null = null;
    // Read through a call: the check settles the refusal while `Page.navigate` and the load are awaited.
    const blockedResult = (): NavigateResult | null =>
      blocked ? { url: blocked.url, title: '', redirectChain, blockedReason: blocked.reason } : null;
    let watch: NavigationWatch | null = null;
    let fetchEnabledHere = false;
    let unsubNav: (() => void) | null = null;
    // Whatever the page was refused before this navigation belongs to the page being left; another window's stays.
    this.#forgetPageRefusal();

    try {
      // Hold the document requests (the address itself and every redirect) so a refused one is never sent. A session
      // guarded for its whole life already holds them; otherwise only this navigation does.
      const guarded = this.#guardedSessions.has(sessionId);
      if ((options.checkRedirectUrl || guarded) && url !== 'about:blank') {
        await this.#rememberMainFrame(client, sessionId, options);
        watch = {
          sessionId,
          check: options.checkRedirectUrl ?? null,
          paused: (reqUrl) => {
            if (reqUrl !== url) redirectChain.push(reqUrl);
          },
          refused: (page) => {
            blocked = page;
          },
        };
        this.#navigation = watch;
        if (!guarded) {
          await client.send('Fetch.enable', DOCUMENT_REQUESTS, sessionId, options);
          fetchEnabledHere = true;
        }
      }

      let loadResolve: (() => void) | null = null;
      let loaded = false;
      let navFrameId: string | null = null;
      const loadDone = new Promise<void>((resolve) => {
        loadResolve = resolve;
      });
      const markLoaded = () => {
        if (loaded) return;
        loaded = true;
        loadResolve?.();
      };
      unsubNav = client.on((event) => {
        if (event.sessionId !== sessionId) return;
        if (event.method === 'Page.loadEventFired') {
          markLoaded();
        } else if (
          event.method === 'Page.frameStoppedLoading' &&
          (!navFrameId || event.params.frameId === navFrameId)
        ) {
          markLoaded();
        }
      });

      const nav = await client.send<{ frameId?: string; loaderId?: string; errorText?: string }>(
        'Page.navigate',
        { url },
        sessionId,
        options,
      );
      navFrameId = nav.frameId ?? null;

      const blockedEarly = blockedResult();
      if (blockedEarly) {
        this.#refs.clear();
        return blockedEarly;
      }
      if (nav.errorText && nav.errorText !== 'net::ERR_ABORTED') {
        throw new Error(`Navigation failed: ${nav.errorText}`);
      }
      // Wait for load only when Chromium actually started a new document load (not same-document hash nav).
      if (nav.loaderId && url !== 'about:blank' && !loaded) {
        await waitWithAbortAndTimeout(loadDone, options.signal, options.timeoutMs);
      }

      this.#refs.clear();
      const blockedLate = blockedResult();
      if (blockedLate) return blockedLate;

      const info = await this.evaluate('JSON.stringify({ url: location.href, title: document.title })', {
        signal: options.signal,
        timeoutMs: Math.min(options.timeoutMs, 10_000),
      });
      let finalUrl = url;
      let title = '';
      if (info.ok && typeof info.value === 'string') {
        try {
          const parsed = JSON.parse(info.value) as { url?: unknown; title?: unknown };
          if (typeof parsed.url === 'string' && parsed.url) finalUrl = parsed.url;
          if (typeof parsed.title === 'string') title = parsed.title;
        } catch {
          // Keep defaults if page serialization failed.
        }
      }
      return { url: finalUrl, title, ...(redirectChain.length ? { redirectChain } : {}) };
    } finally {
      unsubNav?.();
      if (watch && this.#navigation === watch) this.#navigation = null;
      if (fetchEnabledHere && !client.closed) {
        await client.send('Fetch.disable', {}, sessionId).catch(() => {});
      }
    }
  }

  async snapshot(options: DriverCallOptions & { readonly full: boolean }): Promise<SnapshotResult> {
    const { client, sessionId } = await this.#ensureConnected(options);
    const { nodes = [] } = await client.send<{ nodes?: CdpAxNode[] }>(
      'Accessibility.getFullAXTree',
      {},
      sessionId,
      options,
    );
    const formatted = formatAxTree(nodes, options.full);
    this.#refs = formatted.refs;
    return { snapshot: formatted.snapshot, elementCount: formatted.elementCount };
  }

  #lookupRef(ref: string): number {
    const key = normalizeRefKey(ref);
    const backendNodeId = this.#refs.get(key);
    if (backendNodeId === undefined) {
      throw new Error(`Element not found: @${key}. Take a fresh browser_snapshot first.`);
    }
    return backendNodeId;
  }

  async getText(options: DriverCallOptions & { readonly ref?: string }): Promise<string> {
    const { client, sessionId } = await this.#ensureConnected(options);
    if (options.ref) {
      const backendNodeId = this.#lookupRef(options.ref);
      const { object } = await client.send<{ object?: { objectId?: string } }>(
        'DOM.resolveNode',
        { backendNodeId },
        sessionId,
        options,
      );
      const objectId = object?.objectId;
      if (!objectId) throw new Error(`Element not found: @${normalizeRefKey(options.ref)}`);
      const res = await client.send<{ result?: { value?: unknown } }>(
        'Runtime.callFunctionOn',
        {
          objectId,
          functionDeclaration: 'function() { return String(this.innerText ?? this.textContent ?? ""); }',
          returnByValue: true,
        },
        sessionId,
        options,
      );
      return typeof res.result?.value === 'string' ? res.result.value : '';
    }
    const evaluated = await this.evaluate(
      'document.body ? String(document.body.innerText || document.body.textContent || "") : ""',
      options,
    );
    if (!evaluated.ok) throw new Error(evaluated.error || 'Could not read page text.');
    return typeof evaluated.value === 'string' ? evaluated.value : '';
  }

  async click(ref: string, options: DriverCallOptions): Promise<void> {
    const { client, sessionId } = await this.#ensureConnected(options);
    const backendNodeId = this.#lookupRef(ref);
    await client.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, sessionId, options).catch(() => {});

    let point: { x: number; y: number } | null = null;
    try {
      const { quads = [] } = await client.send<{ quads?: number[][] }>(
        'DOM.getContentQuads',
        { backendNodeId },
        sessionId,
        options,
      );
      const quad = quads[0];
      if (quad && quad.length >= 8) {
        const x = ((quad[0] as number) + (quad[2] as number) + (quad[4] as number) + (quad[6] as number)) / 4;
        const y = ((quad[1] as number) + (quad[3] as number) + (quad[5] as number) + (quad[7] as number)) / 4;
        if (Number.isFinite(x) && Number.isFinite(y)) point = { x, y };
      }
    } catch {
      // Fall back to DOM click if box quads are unavailable (e.g. shadow DOM / inline SVG).
    }

    if (point) {
      await client.send(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x: point.x, y: point.y },
        sessionId,
        options,
      );
      await client.send(
        'Input.dispatchMouseEvent',
        { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 },
        sessionId,
        options,
      );
      await client.send(
        'Input.dispatchMouseEvent',
        { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 },
        sessionId,
        options,
      );
      return;
    }

    const { object } = await client.send<{ object?: { objectId?: string } }>(
      'DOM.resolveNode',
      { backendNodeId },
      sessionId,
      options,
    );
    if (!object?.objectId) throw new Error(`Element not found: @${normalizeRefKey(ref)}`);
    await client.send(
      'Runtime.callFunctionOn',
      {
        objectId: object.objectId,
        functionDeclaration: 'function() { this.click(); }',
        returnByValue: true,
      },
      sessionId,
      options,
    );
  }

  async type(ref: string, text: string, options: DriverCallOptions): Promise<void> {
    const { client, sessionId } = await this.#ensureConnected(options);
    const backendNodeId = this.#lookupRef(ref);
    await client.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, sessionId, options).catch(() => {});
    const { object } = await client.send<{ object?: { objectId?: string } }>(
      'DOM.resolveNode',
      { backendNodeId },
      sessionId,
      options,
    );
    if (!object?.objectId) throw new Error(`Element not found: @${normalizeRefKey(ref)}`);

    // Focus and clear the field first so `Input.insertText` replaces existing text cleanly.
    await client.send(
      'Runtime.callFunctionOn',
      {
        objectId: object.objectId,
        functionDeclaration: `function() {
          this.focus();
          if (this.tagName === 'INPUT' || this.tagName === 'TEXTAREA') {
            const proto = this.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(this, ''); else this.value = '';
            this.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: '', inputType: 'deleteContentBackward' }));
          } else if (this.isContentEditable) {
            this.textContent = '';
          }
        }`,
        returnByValue: true,
      },
      sessionId,
      options,
    );

    if (text.length > 0) {
      await client.send('Input.insertText', { text }, sessionId, options);
    }
    await client
      .send(
        'Runtime.callFunctionOn',
        {
          objectId: object.objectId,
          functionDeclaration:
            "function() { this.dispatchEvent(new Event('change', { bubbles: true, composed: true })); }",
          returnByValue: true,
        },
        sessionId,
        options,
      )
      .catch(() => {});
  }

  async press(key: string, options: DriverCallOptions): Promise<void> {
    const { client, sessionId } = await this.#ensureConnected(options);
    const chord = parseKeyChord(key);
    await client.send(
      'Input.dispatchKeyEvent',
      {
        type: 'rawKeyDown',
        modifiers: chord.modifiers,
        key: chord.key,
        code: chord.code,
        windowsVirtualKeyCode: chord.windowsVirtualKeyCode,
        nativeVirtualKeyCode: chord.windowsVirtualKeyCode,
      },
      sessionId,
      options,
    );
    if (chord.text) {
      await client.send(
        'Input.dispatchKeyEvent',
        {
          type: 'char',
          modifiers: chord.modifiers,
          text: chord.text,
          unmodifiedText: chord.text,
          key: chord.key,
          code: chord.code,
          windowsVirtualKeyCode: chord.windowsVirtualKeyCode,
        },
        sessionId,
        options,
      );
    }
    await client.send(
      'Input.dispatchKeyEvent',
      {
        type: 'keyUp',
        modifiers: chord.modifiers,
        key: chord.key,
        code: chord.code,
        windowsVirtualKeyCode: chord.windowsVirtualKeyCode,
        nativeVirtualKeyCode: chord.windowsVirtualKeyCode,
      },
      sessionId,
      options,
    );
  }

  async scroll(direction: 'up' | 'down', pixels: number, options: DriverCallOptions): Promise<void> {
    const delta = direction === 'down' ? Math.abs(pixels) : -Math.abs(pixels);
    const res = await this.evaluate(`window.scrollBy(0, ${delta}); true`, options);
    if (!res.ok) throw new Error(res.error || 'The page didn’t scroll.');
  }

  async back(options: NavigateOptions): Promise<{ readonly url: string; readonly blockedReason?: string }> {
    const { client, sessionId } = await this.#ensureConnected(options);
    const history = await client.send<{
      currentIndex?: number;
      entries?: { id: number; url?: string }[];
    }>('Page.getNavigationHistory', {}, sessionId, options);
    const idx = history.currentIndex ?? 0;
    const entries = history.entries ?? [];
    if (idx <= 0 || !entries[idx - 1]) {
      throw new Error('There is no previous page to go back to.');
    }
    const prev = entries[idx - 1] as { id: number; url?: string };
    if (options.checkRedirectUrl && prev.url && prev.url !== 'about:blank') {
      const refusal = await options.checkRedirectUrl(prev.url);
      if (refusal) {
        return { url: prev.url, blockedReason: refusal };
      }
    }
    this.#forgetPageRefusal();

    let loaded = false;
    let loadResolve: (() => void) | null = null;
    const loadDone = new Promise<void>((resolve) => {
      loadResolve = resolve;
    });
    const unsub = client.on((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.method === 'Page.loadEventFired' || event.method === 'Page.frameStoppedLoading') {
        if (!loaded) {
          loaded = true;
          loadResolve?.();
        }
      }
    });
    try {
      await client.send('Page.navigateToHistoryEntry', { entryId: prev.id }, sessionId, options);
      if (!loaded) {
        await waitWithAbortAndTimeout(loadDone, options.signal, Math.min(options.timeoutMs, 15_000)).catch(
          () => {},
        );
      }
    } finally {
      unsub();
    }
    this.#refs.clear();
    // The page loaded again from the network may have gone on somewhere the guard refused. Another window's refusal
    // isn't going back's: it stays for the tool's note.
    const refused = this.#refusedPage?.otherWindow ? null : this.takeRefusedPage();
    if (refused) return { url: refused.url, blockedReason: refused.reason };
    const url = await this.currentUrl(options).catch(() => prev.url ?? '');
    return { url };
  }

  async currentUrl(options: DriverCallOptions): Promise<string> {
    const res = await this.evaluate('window.location.href', options);
    return res.ok && typeof res.value === 'string' ? res.value : '';
  }

  async console(options: DriverCallOptions & { readonly clear: boolean }): Promise<ConsoleResult> {
    await this.#ensureConnected(options);
    const consoleMessages = [...this.#consoleMessages];
    const jsErrors = [...this.#jsErrors];
    if (options.clear) {
      this.#consoleMessages.length = 0;
      this.#jsErrors.length = 0;
    }
    return { consoleMessages, jsErrors };
  }

  async evaluate(
    expression: string,
    options: DriverCallOptions & { readonly secret?: boolean },
  ): Promise<EvalResult> {
    const { client, sessionId } = await this.#ensureConnected(options);
    try {
      const res = await client.send<{
        result?: { value?: unknown; description?: string };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>(
        'Runtime.evaluate',
        {
          expression,
          returnByValue: true,
          // Never await a page-controlled promise on secret-bearing vault scripts.
          awaitPromise: !options.secret,
        },
        sessionId,
        options,
      );
      if (res.exceptionDetails) {
        if (options.secret) {
          return { ok: false, error: 'The browser could not run the vault script.' };
        }
        const msg =
          res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'JavaScript evaluation failed.';
        return { ok: false, error: msg };
      }
      return { ok: true, value: res.result?.value };
    } catch (err) {
      if (err instanceof CdpCancelledError) throw err;
      if (options.secret) {
        return { ok: false, error: 'The browser could not run the vault script.' };
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async screenshot(options: DriverCallOptions): Promise<ScreenshotResult> {
    const { client, sessionId } = await this.#ensureConnected(options);
    const { data } = await client.send<{ data?: string }>(
      'Page.captureScreenshot',
      { format: 'png' },
      sessionId,
      options,
    );
    if (typeof data !== 'string' || !data) {
      throw new Error('No screenshot data returned by the browser.');
    }
    return { data: Buffer.from(data, 'base64'), mediaType: 'image/png' };
  }

  async insertText(text: string, options: DriverCallOptions): Promise<void> {
    const { client, sessionId } = await this.#ensureConnected(options);
    await client.send('Input.insertText', { text }, sessionId, options);
  }

  async focusOrigin(
    origin: string,
    probeJs: string | undefined,
    options: DriverCallOptions,
  ): Promise<string | null> {
    const { client } = await this.#ensureConnected(options);
    // Check currently attached tab first.
    const current = normalizeOrigin(await this.currentUrl(options).catch(() => ''));
    if (current && (!origin || current === origin)) {
      if (!probeJs) return current;
      const probed = await this.evaluate(probeJs, options);
      if (probed.ok && probed.value === true) return current;
    }

    // Scan other open page targets (e.g. popup login window or tab opened before this turn).
    const { targetInfos = [] } = await client.send<{ targetInfos?: TargetInfo[] }>(
      'Target.getTargets',
      {},
      undefined,
      options,
    );
    const candidates = targetInfos.filter((t): t is TargetInfo & { targetId: string; url: string } => {
      if (t.type !== 'page' || typeof t.targetId !== 'string' || typeof t.url !== 'string') return false;
      const owner = claimedTargets.get(claimKey(this.#cdpUrl, t.targetId));
      if (owner && owner !== this) return false;
      const candidateOrigin = normalizeOrigin(t.url);
      if (!candidateOrigin) return false;
      return !origin || candidateOrigin === origin;
    });

    for (const candidate of candidates) {
      const candidateOrigin = normalizeOrigin(candidate.url);
      if (!candidateOrigin) continue;
      if (candidate.targetId === this.#targetId) {
        if (!probeJs) return candidateOrigin;
        continue;
      }
      const nextKey = claimKey(this.#cdpUrl, candidate.targetId);
      const existingOwner = claimedTargets.get(nextKey);
      if (existingOwner && existingOwner !== this) continue;
      // Atomically reserve before probing/attaching so a concurrent turn cannot pick the same tab mid-probe.
      claimedTargets.set(nextKey, this);
      let switched = false;
      try {
        if (probeJs) {
          let probeSessionId: string | undefined;
          try {
            const attached = await client.send<{ sessionId?: string }>(
              'Target.attachToTarget',
              { targetId: candidate.targetId, flatten: true },
              undefined,
              options,
            );
            probeSessionId = attached.sessionId;
            if (!probeSessionId) continue;
            const res = await client.send<{ result?: { value?: unknown } }>(
              'Runtime.evaluate',
              { expression: probeJs, returnByValue: true, awaitPromise: false },
              probeSessionId,
              options,
            );
            if (res.result?.value !== true) continue;
          } catch {
            continue;
          } finally {
            if (probeSessionId) {
              await client.send('Target.detachFromTarget', { sessionId: probeSessionId }).catch(() => {});
            }
          }
        }
        await this.#attachToTarget(client, candidate.targetId, options);
        this.#releaseClaim();
        claimedTargets.set(nextKey, this);
        this.#claimedTargetKey = nextKey;
        switched = true;
        return candidateOrigin;
      } finally {
        if (!switched && claimedTargets.get(nextKey) === this && this.#claimedTargetKey !== nextKey) {
          claimedTargets.delete(nextKey);
        }
      }
    }
    return current && (!origin || current === origin) ? current : null;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#consoleMessages.length = 0;
    this.#jsErrors.length = 0;
    this.#documentCheck = null;
    this.#navigation = null;
    this.#refusedPage = null;
    this.#ownTargets.clear();
    const client = this.#client;
    const sessionId = this.#sessionId;
    const createdTargetIds = [...this.#createdTargetIds];
    this.#createdTargetIds.clear();
    if (client && !client.closed && createdTargetIds.length > 0) {
      const cleanupOps: Promise<unknown>[] = [];
      if (sessionId) {
        cleanupOps.push(
          client
            .send('Target.detachFromTarget', { sessionId }, undefined, { timeoutMs: 1_000 })
            .catch(() => {}),
        );
      }
      for (const createdTargetId of createdTargetIds) {
        cleanupOps.push(
          client
            .send('Target.closeTarget', { targetId: createdTargetId }, undefined, { timeoutMs: 1_000 })
            .catch(() => {}),
        );
      }
      this.#dropConnection({ closeClient: false });
      void Promise.allSettled(cleanupOps).finally(() => {
        if (!client.closed) client.close();
      });
      return;
    }
    if (client && !client.closed && sessionId) {
      void client.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
    this.#dropConnection();
  }

  #releaseClaim(): void {
    if (!this.#claimedTargetKey) return;
    if (claimedTargets.get(this.#claimedTargetKey) === this) {
      claimedTargets.delete(this.#claimedTargetKey);
    }
    this.#claimedTargetKey = null;
  }

  /**
   * Lets go of the connection and everything held on it: closing it ends the watch on new windows and every session,
   * so Chromium lets the pages go. The turn's pages stay known by their targets, for the next connection's watch.
   */
  #dropConnection(options: { closeClient?: boolean } = {}): void {
    const client = this.#client;
    this.#client = null;
    this.#releaseClaim();
    this.#detachEvents?.();
    this.#detachEvents = null;
    this.#sessionId = null;
    this.#targetId = null;
    this.#refs.clear();
    this.#guardedSessions.clear();
    this.#mainFrames.clear();
    this.#otherPages.clear();
    this.#watchingPagesOf = null;
    this.#sweep = null;
    if (options.closeClient !== false && client && !client.closed) client.close();
  }
}

function waitWithAbortAndTimeout(
  promise: Promise<void>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<void> {
  if (signal.aborted) return Promise.reject(new CdpCancelledError());
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new CdpCancelledError());
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        cleanup();
        resolve();
      },
      (err: unknown) => {
        cleanup();
        reject(err);
      },
    );
  });
}
