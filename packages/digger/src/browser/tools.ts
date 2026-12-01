/**
 * Digger's browser tool set at parity with what Hermes provides Dusty under Whombat:
 * `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_press`,
 * `browser_scroll`, `browser_back`, `browser_get_text`, `browser_console`, `browser_vision`,
 * `browser_vault`, and `browser_keep_site`.
 *
 * Every tool enforces:
 * - turn policy & keyed asks (`browser.use` / `web.browse`) via `ctx.ask`;
 * - URL safety before navigation, on redirects, on `browser_back`, and in `browser_console` eval;
 * - deep secret redaction across every output, error, snapshot, text, and screenshot caption;
 * - immediate Stop cancellation (`ctx.signal`) and session-end cleanup (`session.close()`).
 */
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelContentBlock } from '../model/types.js';
import { CdpCancelledError } from './cdp.js';
import { KEEP_SITE_DEFAULT_HOURS, KEEP_SITE_MAX_HOURS, runKeepSite } from './kept-sites.js';
import { authorizeKeyedTool, decideToolPolicy, POLICY_CANCELLED, POLICY_REFUSED } from './policy.js';
import type { BrowserSession } from './session.js';
import type { BrowserTool, BrowserToolContext, BrowserToolResult, BrowserTurnAccess } from './types.js';
import { checkExpressionUrlLiterals, checkUrlSafety, type UrlSafetyOptions } from './url-safety.js';
import { runBrowserVault } from './vault.js';

export const OPEN_TIMEOUT_MS = 60_000;
export const COMMAND_TIMEOUT_MS = 30_000;
export const SNAPSHOT_MAX_CHARS = 15_000;
export const TEXT_MAX_CHARS = 15_000;
export const SCROLL_PIXELS = 500;
const SCREENSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const REF_RE = /^@?e[0-9]{1,6}$/;
const KEY_RE = /^[A-Za-z0-9]+(\+[A-Za-z0-9]+){0,3}$|^[!-~]$/;

function normalizeRef(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!REF_RE.test(trimmed)) return null;
  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

function cutText(text: string, maxChars: number, hint: string): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const nl = text.lastIndexOf('\n', maxChars);
  const cut = nl > 0 ? nl : maxChars;
  return {
    text: `${text.slice(0, cut)}\n… (cut at ${maxChars} characters: ${hint})`,
    truncated: true,
  };
}

function jsonReply(
  session: BrowserSession,
  payload: Record<string, unknown>,
  options: { isError?: boolean; content?: readonly ModelContentBlock[]; meta?: Record<string, unknown> } = {},
): BrowserToolResult {
  const safePayload = session.redactor.redactValue(payload);
  const text = JSON.stringify(safePayload);
  return {
    text,
    ...(options.isError ? { isError: true } : {}),
    ...(options.content ? { content: options.content } : {}),
    ...(options.meta ? { meta: session.redactor.redactValue(options.meta) } : {}),
  };
}

function errorReply(session: BrowserSession, message: string): BrowserToolResult {
  return jsonReply(session, { success: false, error: message }, { isError: true });
}

function urlOptionsFor(
  session: BrowserSession,
  access: BrowserTurnAccess,
  signal: AbortSignal,
): UrlSafetyOptions {
  return session.urlSafetyOptions(access, signal);
}

/** The scheme and host of an address (`https://example.com`), or null when it has none. */
function siteOf(url: string): string | null {
  try {
    const { protocol, host } = new URL(url);
    return host ? `${protocol}//${host}` : null;
  } catch {
    return null;
  }
}

/**
 * Tells the model when the page tried to go somewhere the turn doesn't allow since the last tool (a link it clicked,
 * a form it sent, the page's own script, a new tab or window it opened): the browser didn't load it, and the page (or
 * that window) now shows Chromium's error. The note goes into every form the result reaches the model in: a result
 * with content blocks (a screenshot) reaches it only as those blocks.
 */
function withRefusedPage(session: BrowserSession, result: BrowserToolResult): BrowserToolResult {
  const refused = session.takeRefusedPage();
  if (!refused) return result;
  // Only the site: the rest of a refused address can carry a sign-in code or a token nothing knows is a secret.
  const site = siteOf(refused.url);
  const where = site ? `an address on ${site}, which isn’t allowed` : 'an address that isn’t allowed';
  const note = refused.otherWindow
    ? `The page tried to open ${where} in another window, so the browser stopped it. ${refused.reason}`
    : `The page tried to go on to ${where}, so the browser stopped it. ${refused.reason}`;
  const content: readonly ModelContentBlock[] | undefined = result.content?.length
    ? [
        ...result.content,
        { type: 'text', text: JSON.stringify(session.redactor.redactValue({ blocked_page: note })) },
      ]
    : result.content;
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(result.text);
    payload =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { result: parsed };
  } catch {
    payload = { result: result.text };
  }
  return {
    ...result,
    text: JSON.stringify(session.redactor.redactValue({ ...payload, blocked_page: note })),
    ...(content ? { content } : {}),
  };
}

async function saveScreenshotFile(dir: string, data: Buffer): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const cutoff = Date.now() - SCREENSHOT_MAX_AGE_MS;
  const entries = await readdir(dir).catch(() => [] as string[]);
  for (const name of entries) {
    if (!name.endsWith('.png')) continue;
    const p = join(dir, name);
    const st = await stat(p).catch(() => null);
    if (st && st.mtimeMs < cutoff) {
      await unlink(p).catch(() => {});
    }
  }
  const target = join(dir, `digger-${Date.now()}-${Math.random().toString(16).slice(2, 10)}.png`);
  await writeFile(target, data, { mode: 0o600 });
  return target;
}

type ToolHandler = (
  input: Record<string, unknown>,
  ctx: BrowserToolContext,
  access: BrowserTurnAccess,
  signal: AbortSignal,
) => Promise<BrowserToolResult>;

interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnly: boolean;
  /** Optional pre-ask check (such as URL safety) so unsafe targets fail before prompting the person. */
  readonly preAskCheck?: (
    input: Record<string, unknown>,
    access: BrowserTurnAccess,
    signal: AbortSignal,
  ) => Promise<string | null>;
  readonly execute: ToolHandler;
}

function buildTool(session: BrowserSession, spec: ToolSpec): BrowserTool {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    readOnly: spec.readOnly,
    category: 'web',
    async run(input: Record<string, unknown>, ctx: BrowserToolContext): Promise<BrowserToolResult> {
      if (session.closed) {
        return errorReply(session, 'The browser session is closed.');
      }
      if (ctx.turnSecrets?.length) session.redactor.registerTurnSecrets(ctx.turnSecrets);
      if (ctx.attemptRef) session.redactor.registerSecret(ctx.attemptRef, { blockInUrls: true });

      const linked = session.linkSignal(ctx.signal);
      try {
        if (linked.signal.aborted) {
          return errorReply(session, POLICY_CANCELLED);
        }

        const access = ctx.browser !== undefined ? ctx.browser : session.access;
        if (!access) {
          return errorReply(session, 'This turn has no browser.');
        }

        // 1. Refuse policy-blocked tools immediately without running URL/DNS checks or prompting.
        if (ctx.policy) {
          const decision = decideToolPolicy(ctx.policy, spec.name);
          if (decision.action === 'block') {
            return errorReply(session, decision.message || POLICY_REFUSED);
          }
        }

        // 2. Validate safety checks (e.g. URL allowlist, IMDS/SSRF, secrets in URL) before asking a person.
        if (spec.preAskCheck) {
          const preErr = await spec.preAskCheck(input, access, linked.signal);
          if (linked.signal.aborted) return errorReply(session, POLICY_CANCELLED);
          if (preErr) return errorReply(session, preErr);
        }

        // 3. Enforce keyed asks (`browser.use`, `web.browse`) when policy requires approval.
        if (ctx.policy) {
          const auth = await authorizeKeyedTool(spec.name, input, {
            policy: ctx.policy,
            ask: ctx.ask,
            signal: linked.signal,
            toolCallId: ctx.toolCallId,
            redactor: session.redactor,
          });
          if (!auth.allowed) {
            return errorReply(session, auth.message);
          }
        }

        if (linked.signal.aborted) return errorReply(session, POLICY_CANCELLED);
        return withRefusedPage(session, await spec.execute(input, ctx, access, linked.signal));
      } catch (err) {
        if (linked.signal.aborted || err instanceof CdpCancelledError) {
          return errorReply(session, POLICY_CANCELLED);
        }
        return errorReply(session, session.redactor.redactError(err, 'The browser command failed.'));
      } finally {
        linked.dispose();
      }
    },
  };
}

/** Creates the complete suite of Digger browser tools bound to `session`. */
export function createBrowserTools(session: BrowserSession): BrowserTool[] {
  const navigateTool = buildTool(session, {
    name: 'browser_navigate',
    description:
      'Open a URL in your web browser. Returns the page’s title and a compact snapshot of its interactive elements with refs (@e1, @e2…) for browser_click and browser_type. For plain text, JSON or files, fetching them with a command is faster.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The address to open, http:// or https://' },
      },
      required: ['url'],
    },
    readOnly: false,
    preAskCheck: async (input, access, signal) => {
      const url = String(input.url ?? '').trim();
      return checkUrlSafety(url, urlOptionsFor(session, access, signal));
    },
    execute: async (input, _ctx, access, signal) => {
      const url = String(input.url ?? '').trim();
      const urlOpts = urlOptionsFor(session, access, signal);
      const driver = session.getDriver(access);
      const nav = await driver.navigate(url, {
        signal,
        timeoutMs: OPEN_TIMEOUT_MS,
        checkRedirectUrl: (targetUrl) => checkUrlSafety(targetUrl, urlOpts),
      });
      if (signal.aborted) return errorReply(session, POLICY_CANCELLED);

      if (nav.blockedReason) {
        const resetCtrl = new AbortController();
        await driver.navigate('about:blank', { signal: resetCtrl.signal, timeoutMs: 10_000 }).catch(() => {});
        return errorReply(session, `The page went on to an address that isn’t allowed. ${nav.blockedReason}`);
      }

      // Defense in depth: verify every redirect target AND the final landed URL.
      const toCheck = [...(nav.redirectChain ?? []), nav.url].filter(Boolean);
      for (const candidate of toCheck) {
        if (candidate === url) continue;
        const refused = await checkUrlSafety(candidate, urlOpts);
        if (refused) {
          const resetCtrl = new AbortController();
          await driver
            .navigate('about:blank', { signal: resetCtrl.signal, timeoutMs: 10_000 })
            .catch(() => {});
          return errorReply(session, `The page went on to an address that isn’t allowed. ${refused}`);
        }
      }

      const response: Record<string, unknown> = {
        success: true,
        url: nav.url || url,
        title: nav.title || '',
      };
      try {
        const snap = await driver.snapshot({ full: false, signal, timeoutMs: COMMAND_TIMEOUT_MS });
        const scrubbed = session.redactor.redactText(snap.snapshot);
        const bounded = cutText(
          scrubbed,
          SNAPSHOT_MAX_CHARS,
          'scroll and take another snapshot for the rest',
        );
        response.snapshot = bounded.text;
        response.element_count = snap.elementCount;
      } catch (err) {
        if (signal.aborted || err instanceof CdpCancelledError) return errorReply(session, POLICY_CANCELLED);
        // Navigation succeeded; return URL/title even if snapshot timed out.
      }
      return jsonReply(session, response);
    },
  });

  const snapshotTool = buildTool(session, {
    name: 'browser_snapshot',
    description:
      'A text snapshot of the current page’s accessibility tree, with refs for browser_click and browser_type. Compact (interactive elements) by default; full=true for all the page’s content.',
    inputSchema: {
      type: 'object',
      properties: {
        full: {
          type: 'boolean',
          default: false,
          description: 'The whole page, not only what you can interact with',
        },
      },
      required: [],
    },
    readOnly: true,
    execute: async (input, _ctx, access, signal) => {
      const full = Boolean(input.full);
      const driver = session.getDriver(access);
      const snap = await driver.snapshot({ full, signal, timeoutMs: COMMAND_TIMEOUT_MS });
      const scrubbed = session.redactor.redactText(snap.snapshot);
      const bounded = cutText(scrubbed, SNAPSHOT_MAX_CHARS, 'scroll and take another snapshot for the rest');
      return jsonReply(session, {
        success: true,
        snapshot: bounded.text,
        element_count: snap.elementCount,
      });
    },
  });

  const clickTool = buildTool(session, {
    name: 'browser_click',
    description: 'Click an element by its ref from the snapshot (e.g. @e5).',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'The element’s ref, like @e5' },
      },
      required: ['ref'],
    },
    readOnly: false,
    execute: async (input, _ctx, access, signal) => {
      const ref = normalizeRef(input.ref);
      if (!ref) return errorReply(session, 'Give a ref from the snapshot, like @e5.');
      const driver = session.getDriver(access);
      await driver.click(ref, { signal, timeoutMs: COMMAND_TIMEOUT_MS });
      return jsonReply(session, { success: true, clicked: ref });
    },
  });

  const typeTool = buildTool(session, {
    name: 'browser_type',
    description: 'Clear an input field (by its ref from the snapshot) and type text into it.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'The field’s ref, like @e3' },
        text: { type: 'string', description: 'The text to type' },
      },
      required: ['ref', 'text'],
    },
    readOnly: false,
    execute: async (input, _ctx, access, signal) => {
      const ref = normalizeRef(input.ref);
      if (!ref) return errorReply(session, 'Give a ref from the snapshot, like @e3.');
      if (typeof input.text !== 'string') return errorReply(session, 'Give the text to type.');
      const driver = session.getDriver(access);
      await driver.type(ref, input.text, { signal, timeoutMs: COMMAND_TIMEOUT_MS });
      // Never repeat typed text back in the tool result.
      return jsonReply(session, { success: true, typed_into: ref });
    },
  });

  const pressTool = buildTool(session, {
    name: 'browser_press',
    description: 'Press a key on the page: Enter to submit, Tab, Escape, ArrowDown, Control+a.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'The key, as Enter, Tab or Control+a' },
      },
      required: ['key'],
    },
    readOnly: false,
    execute: async (input, _ctx, access, signal) => {
      const key = typeof input.key === 'string' ? input.key : '';
      if (!KEY_RE.test(key)) return errorReply(session, 'Name one key, like Enter, Tab or Control+a.');
      const driver = session.getDriver(access);
      await driver.press(key, { signal, timeoutMs: COMMAND_TIMEOUT_MS });
      return jsonReply(session, { success: true, pressed: key });
    },
  });

  const scrollTool = buildTool(session, {
    name: 'browser_scroll',
    description: 'Scroll the page up or down by about half a screen.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'] },
      },
      required: ['direction'],
    },
    readOnly: false,
    execute: async (input, _ctx, access, signal) => {
      const direction = input.direction;
      if (direction !== 'up' && direction !== 'down') {
        return errorReply(session, 'Scroll up or down.');
      }
      const driver = session.getDriver(access);
      await driver.scroll(direction, SCROLL_PIXELS, { signal, timeoutMs: COMMAND_TIMEOUT_MS });
      return jsonReply(session, { success: true, scrolled: direction });
    },
  });

  const backTool = buildTool(session, {
    name: 'browser_back',
    description: 'Go back to the previous page.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    readOnly: false,
    execute: async (_input, _ctx, access, signal) => {
      const driver = session.getDriver(access);
      const urlOpts = urlOptionsFor(session, access, signal);
      const { url, blockedReason } = await driver.back({
        signal,
        timeoutMs: COMMAND_TIMEOUT_MS,
        checkRedirectUrl: (targetUrl) => checkUrlSafety(targetUrl, urlOpts),
      });
      if (blockedReason) {
        return errorReply(session, `The previous page is at an address that isn’t allowed. ${blockedReason}`);
      }
      if (url && url !== 'about:blank') {
        const refused = await checkUrlSafety(url, urlOpts);
        if (refused) {
          const resetCtrl = new AbortController();
          await driver
            .navigate('about:blank', { signal: resetCtrl.signal, timeoutMs: 10_000 })
            .catch(() => {});
          return errorReply(session, `The previous page is at an address that isn’t allowed. ${refused}`);
        }
      }
      return jsonReply(session, { success: true, url });
    },
  });

  const getTextTool = buildTool(session, {
    name: 'browser_get_text',
    description: 'Read the visible text of the current page, or of one element by its ref from the snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Optional element ref from the snapshot, like @e4' },
      },
      required: [],
    },
    readOnly: true,
    execute: async (input, _ctx, access, signal) => {
      let ref: string | undefined;
      if (input.ref !== undefined && input.ref !== '') {
        const parsed = normalizeRef(input.ref);
        if (!parsed) return errorReply(session, 'Give a ref from the snapshot, like @e4.');
        ref = parsed;
      }
      const driver = session.getDriver(access);
      const raw = await driver.getText({ ...(ref ? { ref } : {}), signal, timeoutMs: COMMAND_TIMEOUT_MS });
      const scrubbed = session.redactor.redactText(raw);
      const bounded = cutText(scrubbed, TEXT_MAX_CHARS, 'scroll or read a specific ref for the rest');
      return jsonReply(session, {
        success: true,
        text: bounded.text,
        ...(bounded.truncated ? { truncated: true } : {}),
      });
    },
  });

  const consoleTool = buildTool(session, {
    name: 'browser_console',
    description:
      'The page’s console messages and JavaScript errors; with expression, evaluate JavaScript in the page and return its value (DOM inspection, reading the page’s state).',
    inputSchema: {
      type: 'object',
      properties: {
        clear: { type: 'boolean', default: false, description: 'Clear the messages after reading' },
        expression: { type: 'string', description: 'JavaScript to evaluate in the page' },
      },
      required: [],
    },
    readOnly: false,
    preAskCheck: async (input, access, signal) => {
      if (input.expression === undefined || input.expression === null) return null;
      if (typeof input.expression !== 'string' || !input.expression.trim()) {
        return 'Give a JavaScript expression.';
      }
      return checkExpressionUrlLiterals(input.expression, urlOptionsFor(session, access, signal));
    },
    execute: async (input, _ctx, access, signal) => {
      const driver = session.getDriver(access);
      if (input.expression !== undefined && input.expression !== null) {
        const expr = String(input.expression);
        const evaluated = await driver.evaluate(expr, { signal, timeoutMs: COMMAND_TIMEOUT_MS });
        if (!evaluated.ok) {
          return errorReply(session, evaluated.error || 'The expression failed.');
        }
        let value = evaluated.value;
        if (typeof value === 'string') {
          try {
            value = JSON.parse(value);
          } catch {
            // Keep string value as-is when not JSON.
          }
        }
        return jsonReply(session, { success: true, result: value });
      }
      const clear = Boolean(input.clear);
      const got = await driver.console({ clear, signal, timeoutMs: COMMAND_TIMEOUT_MS });
      return jsonReply(session, {
        success: true,
        console_messages: got.consoleMessages.map((m) => ({ type: m.type, text: m.text })),
        js_errors: got.jsErrors.map((e) => ({ message: e.message })),
      });
    },
  });

  const visionTool = buildTool(session, {
    name: 'browser_vision',
    description:
      'Take a screenshot of the current page to look at it: layouts, images, charts, what the text snapshot misses.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'What you want to see on the page' },
      },
      required: ['question'],
    },
    readOnly: true,
    execute: async (input, _ctx, access, signal) => {
      const question = String(input.question ?? '');
      const driver = session.getDriver(access);
      const shot = await driver.screenshot({ signal, timeoutMs: COMMAND_TIMEOUT_MS });
      const screenshotPath = access.screenshotDir
        ? await saveScreenshotFile(access.screenshotDir, shot.data).catch(() => undefined)
        : undefined;
      const payload: Record<string, unknown> = {
        success: true,
        question,
        ...(screenshotPath ? { screenshot_path: screenshotPath } : {}),
      };
      const safePayload = session.redactor.redactValue(payload);
      const caption = `${JSON.stringify(safePayload)}\n\nThe screenshot from this call is attached — inspect it with your vision.`;
      const content: ModelContentBlock[] = [
        { type: 'text', text: caption },
        { type: 'image', mediaType: shot.mediaType, data: shot.data.toString('base64') },
      ];
      return {
        text: JSON.stringify(safePayload),
        content,
        meta: session.redactor.redactValue({
          ...(screenshotPath ? { screenshot_path: screenshotPath } : {}),
          mediaType: shot.mediaType,
          bytes: shot.data.length,
        }),
      };
    },
  });

  const vaultTool = buildTool(session, {
    name: 'browser_vault',
    description:
      'Fill saved Vault logins and 2FA codes on the CURRENT browser page. Secrets never enter the conversation. Actions: list (saved logins as wb:<entryId> handles), fill (handle: writes the identifier and password on the exact saved origin), save_login (ask the person on a card to save a login for this origin and fill it), enter_code (fill a 2FA code from a saved authenticator key or ask the person). Never type, ask for or repeat a password or code yourself.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'fill', 'save_login', 'enter_code', 'unlock'] },
        handle: {
          type: 'string',
          description: 'fill / enter_code: a handle from list (wb:<entryId> or <entryId>).',
        },
        label: { type: 'string', description: 'save_login only: short site name (default: the host).' },
        target: { type: 'string', enum: ['browser'], description: 'Default "browser".' },
      },
      required: ['action'],
    },
    readOnly: false,
    execute: async (input, ctx, access, signal) => {
      const result = await runBrowserVault(input, {
        session,
        access,
        attemptRef: ctx.attemptRef,
        signal,
      });
      return jsonReply(session, result.payload, { isError: !result.ok });
    },
  });

  const keepSiteTool = buildTool(session, {
    name: 'browser_keep_site',
    description:
      'Keep a website signed in between chats, or stop keeping it. Your browser starts fresh in a new chat, so sign-ins are lost. Use this only when the person needs the site to stay signed in between chats, e.g. a site with two-factor sign-in that will be used again soon: sign in first, then keep it; forget it when the work is done. Whombat keeps only that site’s sign-in, for the hours given (default 4, at most 24) from its last use.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['keep', 'forget', 'list'],
          description: 'keep (after signing in), forget (when done) or list',
        },
        site: {
          type: 'string',
          description:
            'The site’s https address or origin, e.g. https://accounts.example.com/login (for keep and forget)',
        },
        also: {
          type: 'array',
          items: { type: 'string' },
          description: 'More https addresses of the same site that the sign-in is for',
        },
        hours: {
          type: 'integer',
          minimum: 1,
          maximum: KEEP_SITE_MAX_HOURS,
          default: KEEP_SITE_DEFAULT_HOURS,
          description: 'How long it stays signed in after its last use (1 to 24)',
        },
      },
      required: ['action'],
    },
    readOnly: false,
    execute: async (input, ctx, access, signal) => {
      const result = await runKeepSite(input, {
        socketPath: access.loginsSocket,
        attemptRef: ctx.attemptRef ?? session.attemptRef,
        signal,
        env: session.env,
      });
      return jsonReply(session, result.payload, { isError: !result.ok });
    },
  });

  return [
    navigateTool,
    snapshotTool,
    clickTool,
    typeTool,
    pressTool,
    scrollTool,
    backTool,
    getTextTool,
    consoleTool,
    visionTool,
    vaultTool,
    keepSiteTool,
  ];
}
