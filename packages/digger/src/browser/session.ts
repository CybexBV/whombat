/**
 * Per-turn `BrowserSession`: owns the browser driver connection, secret redactor, turn login list,
 * and lifecycle teardown. Closing the session at turn end immediately aborts any running browser
 * call, closes the CDP WebSocket without killing Chromium, and wipes registered secrets from memory.
 */
import { CdpBrowserDriver } from './cdp.js';
import { BrowserRedactor } from './redaction.js';
import type { BrowserDriver, BrowserTurnAccess, BrowserTurnLogin, RefusedPage } from './types.js';
import { checkUrlSafety, type HostResolver, type UrlSafetyOptions } from './url-safety.js';

export interface VaultVerifyTiming {
  readonly intervalMs?: number;
  readonly ceilingMs?: number;
  readonly stableMs?: number;
}

export interface BrowserSessionOptions {
  /** Turn browser access (`cdpUrl`, `sites`, `logins`, `allowPrivateUrls`, `loginsSocket`, `screenshotDir`). */
  readonly access?: BrowserTurnAccess | null;
  /** Optional custom driver (for tests with a fake browser driver). */
  readonly driver?: BrowserDriver;
  /** Per-attempt pod routing reference (`digger-att-...`). */
  readonly attemptRef?: string;
  /** Turn secrets (tokens, keys) scrubbed from every browser tool output. */
  readonly turnSecrets?: readonly string[];
  /** Injectable DNS resolver for URL safety checks (tests). */
  readonly resolveHost?: HostResolver;
  /** Environment override for `WHOMBAT_LOGINS_SOCKET` and proxy checks. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Configurable read-back verification timings for `browser_vault` fills. */
  readonly verifyTiming?: VaultVerifyTiming;
}

export class BrowserSession {
  readonly redactor: BrowserRedactor;
  readonly resolveHost: HostResolver | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly verifyTiming: VaultVerifyTiming;
  readonly #access: BrowserTurnAccess | null;
  readonly #attemptRef: string | undefined;
  readonly #logins: BrowserTurnLogin[];
  readonly #abort = new AbortController();
  #driver: BrowserDriver | null;
  #guarded = false;
  #closed = false;

  constructor(options: BrowserSessionOptions = {}) {
    this.#access = options.access ?? null;
    this.#driver = options.driver ?? null;
    this.#attemptRef = options.attemptRef;
    this.resolveHost = options.resolveHost;
    this.env = options.env ?? process.env;
    this.verifyTiming = options.verifyTiming ?? {};
    this.redactor = new BrowserRedactor(options.turnSecrets);
    if (options.attemptRef) {
      this.redactor.registerSecret(options.attemptRef, { blockInUrls: true });
    }
    this.#logins = [...(options.access?.logins ?? [])];
  }

  get access(): BrowserTurnAccess | null {
    return this.#access;
  }

  get attemptRef(): string | undefined {
    return this.#attemptRef;
  }

  get closed(): boolean {
    return this.#closed;
  }

  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  /** Returns the turn's login metadata (including any login saved via `save_login` this turn). */
  listLogins(override?: readonly BrowserTurnLogin[]): readonly BrowserTurnLogin[] {
    if (!override || override.length === 0) return this.#logins;
    const seen = new Set(this.#logins.map((l) => l.entryId));
    const merged = [...this.#logins];
    for (const item of override) {
      if (!seen.has(item.entryId)) {
        seen.add(item.entryId);
        merged.push(item);
      }
    }
    return merged;
  }

  /** Looks up a turn login by `wb:<entryId>` handle or bare `<entryId>`. */
  findLogin(handleOrId: string, override?: readonly BrowserTurnLogin[]): BrowserTurnLogin | null {
    const trimmed = handleOrId.trim();
    if (!trimmed) return null;
    const entryId = trimmed.startsWith('wb:') ? trimmed.slice(3) : trimmed;
    if (!entryId) return null;
    return this.listLogins(override).find((l) => l.entryId === entryId) ?? null;
  }

  /** Records a login saved by the person during this turn (memory only; cleared on close). */
  addLogin(login: BrowserTurnLogin): void {
    const idx = this.#logins.findIndex((l) => l.entryId === login.entryId);
    if (idx >= 0) this.#logins[idx] = login;
    else this.#logins.push(login);
  }

  /** How the turn's access checks an address (`checkUrlSafety`), cancelled by `signal`. */
  urlSafetyOptions(access: BrowserTurnAccess, signal: AbortSignal): UrlSafetyOptions {
    return {
      sites: access.sites,
      allowPrivateUrls: access.allowPrivateUrls,
      redactor: this.redactor,
      resolveHost: this.resolveHost,
      env: this.env,
      signal,
    };
  }

  /**
   * Returns the active browser driver, creating a `CdpBrowserDriver` lazily from `cdpUrl` when needed. The driver
   * checks every page the browser loads against the turn's access from then on, not only the ones
   * `browser_navigate` opens, so a click can't take the page where navigating there would be refused.
   */
  getDriver(access: BrowserTurnAccess): BrowserDriver {
    if (this.#closed) throw new Error('The browser session is closed.');
    if (!this.#driver) {
      if (!access.cdpUrl) throw new Error('This turn has no browser.');
      this.#driver = new CdpBrowserDriver(access.cdpUrl);
    }
    if (!this.#guarded) {
      this.#guarded = true;
      const options = this.urlSafetyOptions(access, this.#abort.signal);
      this.#driver.guardDocuments?.((url) => checkUrlSafety(url, options));
    }
    return this.#driver;
  }

  /** A page the browser was stopped from going to since the last browser tool, once; null when none. */
  takeRefusedPage(): RefusedPage | null {
    return this.#driver?.takeRefusedPage?.() ?? null;
  }

  /** Combines a tool call's abort signal with the session's teardown signal. */
  linkSignal(callSignal: AbortSignal): { signal: AbortSignal; dispose: () => void } {
    if (this.#abort.signal.aborted || callSignal.aborted) {
      const ctrl = new AbortController();
      ctrl.abort(callSignal.aborted ? callSignal.reason : this.#abort.signal.reason);
      return { signal: ctrl.signal, dispose: () => {} };
    }
    const ctrl = new AbortController();
    const onCallAbort = () => ctrl.abort(callSignal.reason);
    const onSessionAbort = () => ctrl.abort(this.#abort.signal.reason);
    callSignal.addEventListener('abort', onCallAbort, { once: true });
    this.#abort.signal.addEventListener('abort', onSessionAbort, { once: true });
    return {
      signal: ctrl.signal,
      dispose: () => {
        callSignal.removeEventListener('abort', onCallAbort);
        this.#abort.signal.removeEventListener('abort', onSessionAbort);
      },
    };
  }

  /**
   * Closes the turn's browser session: aborts in-flight calls immediately, disconnects the CDP
   * session (without stopping Chromium), and clears all registered secrets and login metadata.
   */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#abort.abort(new Error('Browser session closed.'));
    const driver = this.#driver;
    this.#driver = null;
    this.#logins.length = 0;
    this.redactor.clear();
    if (driver) {
      await Promise.resolve(driver.close()).catch(() => {});
    }
  }
}
