/**
 * Local tool shape, turn browser access, context, and driver interfaces for Digger's browser tools.
 * Tools use a minimal local contract so the orchestrator can adapt them cleanly into Digger's tool
 * registry without coupling browser code to other in-flight modules.
 */
import type { DiggerToolCategory, DiggerToolPolicy } from '@whombat/core';
import type { ModelContentBlock } from '../model/types.js';
import type { DiggerAskReply, DiggerAskRequest } from '../runner.js';

/** A website login switched on for this turn: metadata only, never a secret. */
export interface BrowserTurnLogin {
  readonly entryId: string;
  readonly name: string;
  /** Exact sign-in page origin (`https://example.com`): the vault fills only on this origin. */
  readonly origin: string;
  readonly username: string;
  /** Whether Whombat holds an authenticator seed and can mint one-time codes automatically. */
  readonly otp: boolean;
}

/** Browser access granted to a turn (mirrors `@whombat/agent-runtime`'s `TurnBrowserAccess`). */
export interface BrowserTurnAccess {
  /** DevTools relay address (e.g. `http://127.0.0.1:47105`). */
  readonly cdpUrl: string;
  /** Allowed site domains (and their subdomains) when restricted; `null` for unrestricted turns. */
  readonly sites: readonly string[] | null;
  /** Website logins switched on for this turn, without secrets. */
  readonly logins?: readonly BrowserTurnLogin[];
  /**
   * Whether private and loopback addresses are allowed when `sites` is `null` (normal pod turns
   * where Chromium runs behind the commands' egress proxy). Cloud metadata endpoints and secrets
   * in URLs stay blocked unconditionally. Defaults to `false` (fail closed).
   */
  readonly allowPrivateUrls?: boolean;
  /** Unix socket path for the pod's or turn's logins service (defaults to `WHOMBAT_LOGINS_SOCKET`). */
  readonly loginsSocket?: string;
  /** Folder where `browser_vision` writes PNG screenshots (optional). */
  readonly screenshotDir?: string;
}

/** Per-call context passed to every browser tool. */
export interface BrowserToolContext {
  /** Aborted on Stop or turn end; cancels any running browser command or logins wait immediately. */
  readonly signal: AbortSignal;
  /** The turn's browser access; absent or null disables browser actions. */
  readonly browser?: BrowserTurnAccess | null;
  /** Keyed ask bridge (`turn.ask` → `turn.ask_answer`) for `browser.use` and `web.browse`. */
  readonly ask?: (request: DiggerAskRequest) => Promise<DiggerAskReply>;
  /** Per-attempt pod routing token bound to this dispatch attempt and revoked on close. */
  readonly attemptRef?: string;
  /** Optional turn tool policy enforced before execution (omit if already checked by the caller). */
  readonly policy?: DiggerToolPolicy;
  /** Optional tool call identifier forwarded with keyed asks. */
  readonly toolCallId?: string;
  /** Secrets held by the turn (tokens, keys) that must be scrubbed from every browser output. */
  readonly turnSecrets?: readonly string[];
}

/** Output of a browser tool call, already redacted for model consumption. */
export interface BrowserToolResult {
  /** Redacted JSON text returned to the model. */
  readonly text: string;
  /** True when the tool failed, was blocked by policy, or was cancelled. */
  readonly isError?: boolean;
  /** Optional multimodal content blocks (such as a screenshot image for vision models). */
  readonly content?: readonly ModelContentBlock[];
  /** Optional non-secret metadata for observability (e.g. saved screenshot path). */
  readonly meta?: Record<string, unknown>;
}

/** Minimal tool definition adapted into Digger's tool registry at integration time. */
export interface BrowserTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnly: boolean;
  readonly category: DiggerToolCategory;
  run(input: Record<string, unknown>, ctx: BrowserToolContext): Promise<BrowserToolResult>;
}

/* Browser driver seam (implemented by direct CDP and by fake drivers in unit tests) -------------------------------- */

export interface DriverCallOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

/** Decides whether the browser may load a document from an address: a refusal to give, or `null` to allow it. */
export type DocumentCheck = (url: string) => Promise<string | null>;

/** A document the page's own frame was refused, and why. */
export interface RefusedPage {
  readonly url: string;
  readonly reason: string;
  /** True when it was another window of the turn's (a new tab or window the page opened), not the page itself. */
  readonly otherWindow?: boolean;
}

export interface NavigateOptions extends DriverCallOptions {
  /**
   * Optional pre-flight check invoked before the browser follows a document request or redirect.
   * Returns a refusal message to block the request, or `null` to allow it.
   */
  readonly checkRedirectUrl?: (url: string) => Promise<string | null>;
}

export interface NavigateResult {
  readonly url: string;
  readonly title: string;
  /** Any intermediate redirect URLs observed during the navigation. */
  readonly redirectChain?: readonly string[];
  /** Refusal message when `checkRedirectUrl` blocked the initial request or a redirect. */
  readonly blockedReason?: string;
}

export interface SnapshotResult {
  readonly snapshot: string;
  readonly elementCount: number;
}

export interface ConsoleMessage {
  readonly type: string;
  readonly text: string;
}

export interface JsError {
  readonly message: string;
}

export interface ConsoleResult {
  readonly consoleMessages: readonly ConsoleMessage[];
  readonly jsErrors: readonly JsError[];
}

export interface ScreenshotResult {
  readonly data: Buffer;
  readonly mediaType: 'image/png';
}

export interface EvalResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

export interface BrowserDriver {
  navigate(url: string, options: NavigateOptions): Promise<NavigateResult>;
  snapshot(options: DriverCallOptions & { readonly full: boolean }): Promise<SnapshotResult>;
  getText(options: DriverCallOptions & { readonly ref?: string }): Promise<string>;
  click(ref: string, options: DriverCallOptions): Promise<void>;
  type(ref: string, text: string, options: DriverCallOptions): Promise<void>;
  press(key: string, options: DriverCallOptions): Promise<void>;
  scroll(direction: 'up' | 'down', pixels: number, options: DriverCallOptions): Promise<void>;
  back(options: NavigateOptions): Promise<{ readonly url: string; readonly blockedReason?: string }>;
  currentUrl(options: DriverCallOptions): Promise<string>;
  console(options: DriverCallOptions & { readonly clear: boolean }): Promise<ConsoleResult>;
  evaluate(
    expression: string,
    options: DriverCallOptions & { readonly secret?: boolean },
  ): Promise<EvalResult>;
  screenshot(options: DriverCallOptions): Promise<ScreenshotResult>;
  /**
   * Trusted browser typing (`Input.insertText`) for non-secret login identifiers so framework-controlled
   * inputs receive native input events. Optional; drivers without it fall back to guarded JS writes.
   */
  insertText?(text: string, options: DriverCallOptions): Promise<void>;
  /**
   * Focuses an open tab whose origin matches `origin` (optionally preferring one where `probeJs`
   * returns truthy). Returns the focused page's normalized origin or `null` when none matched.
   */
  focusOrigin?(
    origin: string,
    probeJs: string | undefined,
    options: DriverCallOptions,
  ): Promise<string | null>;
  /**
   * Opaque identifier for the currently attached page target/session. Vault fills pin this token
   * across inspection, write, and verification so tab switches or reconnects abort safely.
   */
  currentPagePin?(): string | null;
  /**
   * Checks every document the page loads for the rest of the session, before the request is sent, whoever starts it
   * (a click, a key press, the page's own script), and every document of a new tab or window it opens; a refused one
   * is never loaded.
   */
  guardDocuments?(check: DocumentCheck): void;
  /** The last document the page's own frame or another window was refused outside a navigation, once; null when none. */
  takeRefusedPage?(): RefusedPage | null;
  /** Disconnects this turn's browser session and aborts in-flight calls without killing Chromium. */
  close(): Promise<void> | void;
}
