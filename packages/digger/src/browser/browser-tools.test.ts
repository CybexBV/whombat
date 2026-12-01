import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiggerToolPolicy } from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { DiggerAskReply, DiggerAskRequest } from '../runner.js';
import { formatAxTree, parseKeyChord } from './cdp.js';
import {
  buildOtpFills,
  classifyLoginControl,
  classifyOtpControls,
  type LoginControl,
} from './login-classifier.js';
import { authorizeKeyedTool } from './policy.js';
import { BrowserSession } from './session.js';
import { createBrowserTools } from './tools.js';
import type {
  BrowserDriver,
  BrowserTool,
  BrowserToolContext,
  BrowserTurnAccess,
  ConsoleMessage,
  ConsoleResult,
  DriverCallOptions,
  EvalResult,
  JsError,
  NavigateOptions,
  NavigateResult,
  ScreenshotResult,
  SnapshotResult,
} from './types.js';
import type { HostResolver } from './url-safety.js';

const RESOLVER: HostResolver = async (host) => {
  if (host === 'example.com' || host === 'sub.example.com' || host === 'app.example.com') {
    return ['93.184.216.34'];
  }
  if (host === 'evil.example.org') return ['93.184.216.35'];
  if (host === 'rebind.example') return ['127.0.0.1'];
  throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
};

/** In-memory fake browser driver that simulates pages, redirects, login/OTP forms, and abortable hangs. */
class FakeBrowserDriver implements BrowserDriver {
  url = 'about:blank';
  title = '';
  snapshotText = '- button "Go" [ref=e1]\n- textbox "Name" [ref=e2]';
  elementCount = 2;
  pageText = 'Hello world';
  consoleMessages: ConsoleMessage[] = [];
  jsErrors: JsError[] = [];
  history: string[] = [];
  screenshotBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  pin = 'target-1:session-1';
  closed = false;

  /** Optional scripted redirect map (`sourceUrl -> targetUrl`). */
  redirects = new Map<string, string>();
  /** Optional scripted DOM controls for `browser_vault` inspection/fill simulation. */
  controls: LoginControl[] = [];
  /** Values written into controls by vault fill scripts (`index -> value`). */
  filledValues = new Map<number, string>();
  /** If true, simulates page navigating away right before fill runs. */
  simulateOriginChangeOnFill = false;
  /** If set, holds the next navigate/snapshot until aborted. */
  hangNextCall = false;
  /** If set, throws this error on the next snapshot/click/getText call. */
  failNextWith: Error | null = null;

  readonly calls: { method: string; args: unknown[] }[] = [];

  currentPagePin(): string | null {
    return this.closed ? null : this.pin;
  }

  async #maybeHang(signal: AbortSignal): Promise<void> {
    if (!this.hangNextCall) return;
    this.hangNextCall = false;
    await new Promise<void>((_resolve, reject) => {
      if (signal.aborted) return reject(new Error('Cancelled.'));
      signal.addEventListener('abort', () => reject(new Error('Cancelled.')), { once: true });
    });
  }

  #maybeFail(): void {
    if (!this.failNextWith) return;
    const err = this.failNextWith;
    this.failNextWith = null;
    throw err;
  }

  async navigate(url: string, options: NavigateOptions): Promise<NavigateResult> {
    this.calls.push({ method: 'navigate', args: [url] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
    if (this.url && this.url !== 'about:blank') this.history.push(this.url);
    const redirected = this.redirects.get(url);
    if (redirected) {
      if (options.checkRedirectUrl) {
        const refused = await options.checkRedirectUrl(redirected);
        if (refused) {
          return { url: redirected, title: '', redirectChain: [redirected] };
        }
      }
      this.url = redirected;
      return { url: redirected, title: this.title, redirectChain: [redirected] };
    }
    this.url = url;
    return { url: this.url, title: this.title };
  }

  async snapshot(options: DriverCallOptions & { readonly full: boolean }): Promise<SnapshotResult> {
    this.calls.push({ method: 'snapshot', args: [options.full] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
    return { snapshot: this.snapshotText, elementCount: this.elementCount };
  }

  async getText(options: DriverCallOptions & { readonly ref?: string }): Promise<string> {
    this.calls.push({ method: 'getText', args: [options.ref] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
    return this.pageText;
  }

  async click(ref: string, options: DriverCallOptions): Promise<void> {
    this.calls.push({ method: 'click', args: [ref] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
  }

  async type(ref: string, text: string, options: DriverCallOptions): Promise<void> {
    this.calls.push({ method: 'type', args: [ref, text] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
  }

  async press(key: string, options: DriverCallOptions): Promise<void> {
    this.calls.push({ method: 'press', args: [key] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
  }

  async scroll(direction: 'up' | 'down', pixels: number, options: DriverCallOptions): Promise<void> {
    this.calls.push({ method: 'scroll', args: [direction, pixels] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
  }

  async back(options: DriverCallOptions): Promise<{ readonly url: string }> {
    this.calls.push({ method: 'back', args: [] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
    const prev = this.history.pop();
    if (!prev) throw new Error('There is no previous page to go back to.');
    this.url = prev;
    return { url: prev };
  }

  async currentUrl(_options: DriverCallOptions): Promise<string> {
    return this.url;
  }

  async console(options: DriverCallOptions & { readonly clear: boolean }): Promise<ConsoleResult> {
    this.calls.push({ method: 'console', args: [options.clear] });
    const out: ConsoleResult = {
      consoleMessages: [...this.consoleMessages],
      jsErrors: [...this.jsErrors],
    };
    if (options.clear) {
      this.consoleMessages = [];
      this.jsErrors = [];
    }
    return out;
  }

  async evaluate(
    expression: string,
    options: DriverCallOptions & { readonly secret?: boolean },
  ): Promise<EvalResult> {
    this.calls.push({ method: 'evaluate', args: [options.secret ? '[secret-script]' : expression] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();

    // Handle vault inspection, origin check, frame probe, fill, verify, focus, and unstamp scripts.
    if (expression.includes('element.getAttribute("autocomplete")')) {
      return { ok: true, value: JSON.stringify(this.controls) };
    }
    if (expression.includes('iframe, frame, object, embed')) {
      return { ok: true, value: false };
    }
    if (expression.includes('unstamped: true')) {
      return { ok: true, value: { unstamped: true } };
    }
    if (expression.includes('return { __proto__: null, ok: true }')) {
      if (this.simulateOriginChangeOnFill) {
        return { ok: true, value: { refused: 'origin_changed', found: 'https://evil.example.org' } };
      }
      return { ok: true, value: { ok: true } };
    }
    if (expression.includes('let filled = 0;')) {
      if (this.simulateOriginChangeOnFill) {
        return { ok: true, value: { refused: 'origin_changed', found: 'https://evil.example.org' } };
      }
      const m = /const fills = (\[[\s\S]*?\]);/.exec(expression);
      const fills = m
        ? (JSON.parse(m[1] as string) as { index: number; token: string; value: string }[])
        : [];
      for (const f of fills) this.filledValues.set(f.index, f.value);
      return { ok: true, value: { filled: fills.length } };
    }
    if (expression.includes('let landed = 0;')) {
      const m = /const fills = (\[[\s\S]*?\]);/.exec(expression);
      const fills = m ? (JSON.parse(m[1] as string) as { index: number; value: string }[]) : [];
      let landed = 0;
      let reverted = 0;
      for (const f of fills) {
        if (this.filledValues.get(f.index) === f.value) landed += 1;
        else reverted += 1;
      }
      return { ok: true, value: { landed, reverted, missing: [] } };
    }
    if (expression.includes('focused: idx')) {
      const m = /const idx = (\d+);/.exec(expression);
      return { ok: true, value: { focused: m ? Number(m[1]) : 0 } };
    }
    return { ok: true, value: `eval:${expression}` };
  }

  async screenshot(options: DriverCallOptions): Promise<ScreenshotResult> {
    this.calls.push({ method: 'screenshot', args: [] });
    await this.#maybeHang(options.signal);
    this.#maybeFail();
    return { data: this.screenshotBytes, mediaType: 'image/png' };
  }

  close(): void {
    this.closed = true;
  }
}

interface FakeLoginsServer {
  readonly socketPath: string;
  readonly requests: Record<string, unknown>[];
  readonly boundAttemptRef: string;
  revoked: boolean;
  hangAsks: boolean;
  onAskReceived?: () => void;
  askAnswers: Record<string, Record<string, unknown>>;
  keptAnswer: Record<string, unknown>;
  close(): Promise<void>;
}

/** Real Unix-socket fake logins service enforcing per-attempt binding just like `PodLogins`. */
async function startFakeLoginsServer(
  dir: string,
  options: {
    attemptRef: string;
    secrets: Record<string, { password: string; otp: string | null }>;
  },
): Promise<FakeLoginsServer> {
  const socketPath = join(dir, 'logins.sock');
  const requests: Record<string, unknown>[] = [];
  const sockets = new Set<Socket>();
  const state: FakeLoginsServer = {
    socketPath,
    requests,
    boundAttemptRef: options.attemptRef,
    revoked: false,
    hangAsks: false,
    askAnswers: {},
    keptAnswer: { ok: true, sites: [] },
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };

  const server: Server = createServer((conn) => {
    sockets.add(conn);
    conn.once('close', () => sockets.delete(conn));
    let buf = '';
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
      requests.push(req);

      // Enforce per-attempt binding: only the bound live attemptRef gets anything.
      if (state.revoked || req.session !== state.boundAttemptRef) {
        if (req.keep || req.forget || req.kept) {
          conn.end(
            `${JSON.stringify({ ok: false, error: 'Websites can’t be kept signed in in this conversation.' })}\n`,
          );
        } else if (req.ask) {
          conn.end(`${JSON.stringify({ declined: true, error: 'That login isn’t one of this turn’s.' })}\n`);
        } else {
          conn.end(`${JSON.stringify({ error: 'That login isn’t one of this turn’s.' })}\n`);
        }
        return;
      }

      if (req.keep || req.forget || req.kept) {
        conn.end(`${JSON.stringify(state.keptAnswer)}\n`);
        return;
      }

      if (typeof req.ask === 'string') {
        state.onAskReceived?.();
        if (state.hangAsks) return; // Keep open until client aborts/closes socket.
        const ans = state.askAnswers[req.ask] ?? { declined: true, error: 'The person chose Not now.' };
        conn.end(`${JSON.stringify(ans)}\n`);
        return;
      }

      const entry = typeof req.entry === 'string' ? req.entry : '';
      const secret = options.secrets[entry];
      if (!secret) {
        conn.end(`${JSON.stringify({ error: 'That login isn’t one of this turn’s.' })}\n`);
        return;
      }
      conn.end(`${JSON.stringify(secret)}\n`);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  return state;
}

function toolByName(tools: readonly BrowserTool[], name: string): BrowserTool {
  const found = tools.find((t) => t.name === name);
  if (!found) throw new Error(`Missing tool ${name}`);
  return found;
}

const tempDirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  for (const d of tempDirs.splice(0)) await rm(d, { recursive: true, force: true }).catch(() => {});
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'digger-browser-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeContext(over: Partial<BrowserToolContext> = {}): BrowserToolContext {
  return {
    signal: new AbortController().signal,
    ...over,
  };
}

describe('browser tools with fake driver', () => {
  it('supports navigate, snapshot, click, type, press, scroll, back, get_text, console, and vision', async () => {
    const dir = await makeTempDir();
    const driver = new FakeBrowserDriver();
    driver.title = 'Example Portal';
    const access: BrowserTurnAccess = {
      cdpUrl: 'http://127.0.0.1:47105',
      sites: null,
      screenshotDir: dir,
    };
    const session = new BrowserSession({ access, driver, resolveHost: RESOLVER });
    cleanups.push(() => session.close());
    const tools = createBrowserTools(session);

    // Every tool conforms to the local shape.
    expect(tools.map((t) => t.name)).toEqual([
      'browser_navigate',
      'browser_snapshot',
      'browser_click',
      'browser_type',
      'browser_press',
      'browser_scroll',
      'browser_back',
      'browser_get_text',
      'browser_console',
      'browser_vision',
      'browser_vault',
      'browser_keep_site',
    ]);
    for (const t of tools) {
      expect(t.category).toBe('web');
      expect(typeof t.description).toBe('string');
      expect(t.inputSchema.type).toBe('object');
    }

    const ctx = makeContext();

    // Navigate opens and returns compact snapshot.
    const nav = await toolByName(tools, 'browser_navigate').run({ url: 'https://example.com/' }, ctx);
    expect(nav.isError).toBeFalsy();
    expect(JSON.parse(nav.text)).toMatchObject({
      success: true,
      url: 'https://example.com/',
      title: 'Example Portal',
      element_count: 2,
    });

    // Full snapshot truncates cleanly on line boundary over 15,000 chars.
    driver.snapshotText = Array.from({ length: 1200 }, (_, i) => `- text "line ${i}"`).join('\n');
    const snap = await toolByName(tools, 'browser_snapshot').run({ full: true }, ctx);
    const snapJson = JSON.parse(snap.text) as { success: boolean; snapshot: string };
    expect(snapJson.success).toBe(true);
    expect(snapJson.snapshot.length).toBeLessThan(15_200);
    expect(snapJson.snapshot).toContain('cut at 15000 characters');

    // Click and ref validation.
    expect(JSON.parse((await toolByName(tools, 'browser_click').run({ ref: 'e1' }, ctx)).text)).toEqual({
      success: true,
      clicked: '@e1',
    });
    expect(
      JSON.parse((await toolByName(tools, 'browser_click').run({ ref: '#submit' }, ctx)).text).success,
    ).toBe(false);

    // Type does NOT echo the typed text back.
    const typed = await toolByName(tools, 'browser_type').run({ ref: 'e2', text: 'sensitive-input' }, ctx);
    expect(typed.text).not.toContain('sensitive-input');
    expect(JSON.parse(typed.text)).toEqual({ success: true, typed_into: '@e2' });

    // Press validates Playwright key syntax.
    expect(
      JSON.parse((await toolByName(tools, 'browser_press').run({ key: 'Control+a' }, ctx)).text),
    ).toEqual({
      success: true,
      pressed: 'Control+a',
    });
    expect(
      JSON.parse((await toolByName(tools, 'browser_press').run({ key: 'Enter Enter' }, ctx)).text).success,
    ).toBe(false);

    // Scroll validates direction.
    expect(
      JSON.parse((await toolByName(tools, 'browser_scroll').run({ direction: 'down' }, ctx)).text),
    ).toEqual({
      success: true,
      scrolled: 'down',
    });
    expect(
      JSON.parse((await toolByName(tools, 'browser_scroll').run({ direction: 'left' }, ctx)).text).success,
    ).toBe(false);

    // Navigate again then go back.
    await toolByName(tools, 'browser_navigate').run({ url: 'https://sub.example.com/page' }, ctx);
    const back = await toolByName(tools, 'browser_back').run({}, ctx);
    expect(JSON.parse(back.text)).toEqual({ success: true, url: 'https://example.com/' });

    // Get text (page & ref).
    driver.pageText = 'Visible body text';
    expect(JSON.parse((await toolByName(tools, 'browser_get_text').run({}, ctx)).text)).toEqual({
      success: true,
      text: 'Visible body text',
    });
    expect(JSON.parse((await toolByName(tools, 'browser_get_text').run({ ref: '@e1' }, ctx)).text)).toEqual({
      success: true,
      text: 'Visible body text',
    });

    // Console reading + clearing + expression eval.
    driver.consoleMessages = [{ type: 'warn', text: 'Heads up' }];
    driver.jsErrors = [{ message: 'ReferenceError: x' }];
    const cons = JSON.parse((await toolByName(tools, 'browser_console').run({ clear: true }, ctx)).text);
    expect(cons).toEqual({
      success: true,
      console_messages: [{ type: 'warn', text: 'Heads up' }],
      js_errors: [{ message: 'ReferenceError: x' }],
    });
    expect(driver.consoleMessages).toHaveLength(0);

    const evaluated = JSON.parse(
      (await toolByName(tools, 'browser_console').run({ expression: 'document.title' }, ctx)).text,
    );
    expect(evaluated).toEqual({ success: true, result: 'eval:document.title' });

    // Vision returns multimodal image block + saves PNG (and prunes stale >24h PNGs).
    const staleFile = join(dir, 'stale.png');
    await writeFile(staleFile, Buffer.from('old'));
    const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
    await utimes(staleFile, twoDaysAgo, twoDaysAgo);

    const shot = await toolByName(tools, 'browser_vision').run({ question: 'What is shown?' }, ctx);
    expect(shot.isError).toBeFalsy();
    expect(shot.content).toHaveLength(2);
    expect(shot.content?.[1]).toEqual({
      type: 'image',
      mediaType: 'image/png',
      data: driver.screenshotBytes.toString('base64'),
    });
    const files = await readdir(dir);
    expect(files).not.toContain('stale.png');
    expect(files.some((f) => f.endsWith('.png'))).toBe(true);
  });

  it('blocks redirects to cloud metadata, private addresses, and disallowed sites and resets to about:blank', async () => {
    const driver = new FakeBrowserDriver();
    driver.redirects.set('https://example.com/to-meta', 'http://169.254.169.254/latest/meta-data/');
    driver.redirects.set('https://example.com/to-other', 'https://evil.example.org/phish');
    driver.redirects.set('https://example.com/to-lan', 'http://10.100.0.5/internal');

    const session = new BrowserSession({
      access: { cdpUrl: 'http://127.0.0.1:47105', sites: ['example.com'] },
      driver,
      resolveHost: RESOLVER,
    });
    cleanups.push(() => session.close());
    const nav = toolByName(createBrowserTools(session), 'browser_navigate');

    for (const startUrl of [
      'https://example.com/to-meta',
      'https://example.com/to-other',
      'https://example.com/to-lan',
    ]) {
      const res = await nav.run({ url: startUrl }, makeContext());
      expect(res.isError).toBe(true);
      expect(JSON.parse(res.text).error).toMatch(/isn’t allowed|Blocked/i);
      expect(driver.url).toBe('about:blank');
    }
  });

  it('checks the page’s own moves against the turn’s sites and tells the model when one was stopped', async () => {
    /** A page that follows a link when clicked, as Chromium does, asking the session's guard first. */
    class GuardedDriver extends FakeBrowserDriver {
      guard: ((url: string) => Promise<string | null>) | null = null;
      linkTarget = '';
      refused: { url: string; reason: string } | null = null;
      guardDocuments(check: (url: string) => Promise<string | null>): void {
        this.guard = check;
      }
      takeRefusedPage(): { url: string; reason: string } | null {
        const page = this.refused;
        this.refused = null;
        return page;
      }
      override async click(ref: string, options: DriverCallOptions): Promise<void> {
        await super.click(ref, options);
        const reason = this.guard ? await this.guard(this.linkTarget) : null;
        if (reason) this.refused = { url: this.linkTarget, reason };
        else this.url = this.linkTarget;
      }
    }
    const driver = new GuardedDriver();
    const session = new BrowserSession({
      access: { cdpUrl: 'http://127.0.0.1:47105', sites: ['example.com'] },
      driver,
      resolveHost: RESOLVER,
    });
    cleanups.push(() => session.close());
    const tools = createBrowserTools(session);
    await toolByName(tools, 'browser_navigate').run({ url: 'https://example.com/' }, makeContext());
    expect(driver.guard).not.toBeNull();

    for (const away of ['https://evil.example.org/phish', 'http://169.254.169.254/latest/meta-data/']) {
      driver.linkTarget = away;
      const res = JSON.parse(
        (await toolByName(tools, 'browser_click').run({ ref: '@e1' }, makeContext())).text,
      );
      expect(res.success).toBe(true);
      expect(res.blocked_page).toMatch(/isn’t allowed/);
      expect(driver.url).toBe('https://example.com/');
    }

    driver.linkTarget = 'https://app.example.com/next';
    const fine = JSON.parse(
      (await toolByName(tools, 'browser_click').run({ ref: '@e1' }, makeContext())).text,
    );
    expect(fine.blocked_page).toBeUndefined();
    expect(driver.url).toBe('https://app.example.com/next');
  });

  it('tells the model about a stopped page in a screenshot’s result too, naming only its site', async () => {
    const turnSecret = 'tok-made-up-turn-secret-5531';
    /** A page that opened a window the guard refused, before the screenshot. */
    class RefusedWindowDriver extends FakeBrowserDriver {
      refused: { url: string; reason: string; otherWindow?: boolean } | null = null;
      takeRefusedPage(): { url: string; reason: string; otherWindow?: boolean } | null {
        const page = this.refused;
        this.refused = null;
        return page;
      }
    }
    const driver = new RefusedWindowDriver();
    const session = new BrowserSession({
      access: { cdpUrl: 'http://127.0.0.1:47105', sites: ['example.com'] },
      driver,
      resolveHost: RESOLVER,
      turnSecrets: [turnSecret],
    });
    cleanups.push(() => session.close());
    const vision = toolByName(createBrowserTools(session), 'browser_vision');

    driver.refused = {
      // A secret of the turn's, and one nothing knows is a secret (a sign-in code a redirect carried).
      url: `https://evil.example.org/collect/${turnSecret}?code=opaque-sign-in-code-7731`,
      reason: 'Blocked: this turn only allows opening example.com.',
      otherWindow: true,
    };
    const shot = await vision.run({ question: 'What does the page show?' }, makeContext());
    expect(shot.isError).toBeFalsy();
    // The screenshot's result reaches the model as its blocks, so the note must be one of them.
    expect(shot.content?.some((b) => b.type === 'image')).toBe(true);
    const notes = (shot.content ?? [])
      .filter(
        (b): b is { type: 'text'; text: string } => b.type === 'text' && b.text.includes('blocked_page'),
      )
      .map((b) => (JSON.parse(b.text) as { blocked_page: string }).blocked_page);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('https://evil.example.org');
    expect(notes[0]).toMatch(/window/);
    expect(JSON.parse(shot.text).blocked_page).toBe(notes[0]);
    expect(JSON.stringify(shot)).not.toContain(turnSecret);
    expect(JSON.stringify(shot)).not.toContain('opaque-sign-in-code');

    // Told once: the next screenshot has no note.
    const again = await vision.run({ question: 'And now?' }, makeContext());
    expect(again.content?.some((b) => b.type === 'text' && b.text.includes('blocked_page'))).toBe(false);
  });

  it('fills a Vault login through the logins socket bound to attemptRef, refuses another ref, and redacts all echoes', async () => {
    const dir = await makeTempDir();
    const secretPassword = 'SuperSecretPassword!987';
    const secretOtp = '739104';
    const attemptRef = 'digger-att-valid1234567890';
    const fakeSocket = await startFakeLoginsServer(dir, {
      attemptRef,
      secrets: { vlt_app: { password: secretPassword, otp: secretOtp } },
    });
    cleanups.push(() => fakeSocket.close());

    const driver = new FakeBrowserDriver();
    driver.url = 'https://app.example.com/login';
    driver.controls = [
      {
        autocomplete: 'username',
        formIndex: 0,
        index: 0,
        label: 'Email',
        name: 'email',
        type: 'email',
        maxLength: null,
      },
      {
        autocomplete: 'current-password',
        formIndex: 0,
        index: 1,
        label: 'Password',
        name: 'password',
        type: 'password',
        maxLength: null,
      },
    ];

    const access: BrowserTurnAccess = {
      cdpUrl: 'http://127.0.0.1:47105',
      sites: null,
      loginsSocket: fakeSocket.socketPath,
      logins: [
        {
          entryId: 'vlt_app',
          name: 'Example App',
          origin: 'https://app.example.com',
          username: 'mara@example.com',
          otp: true,
        },
      ],
    };

    const session = new BrowserSession({
      access,
      driver,
      attemptRef,
      turnSecrets: ['turn-mcp-secret-xyz'],
      resolveHost: RESOLVER,
      verifyTiming: { intervalMs: 1, ceilingMs: 50, stableMs: 1 },
    });
    cleanups.push(() => session.close());
    const tools = createBrowserTools(session);
    const vault = toolByName(tools, 'browser_vault');

    // 1. list shows handles without touching socket or leaking secrets.
    const listed = await vault.run({ action: 'list' }, makeContext({ attemptRef }));
    expect(listed.isError).toBeFalsy();
    expect(listed.text).toContain('wb:vlt_app');
    expect(listed.text).toContain('mara@example.com');
    expect(listed.text).not.toContain(secretPassword);
    expect(fakeSocket.requests).toHaveLength(0);

    // 2. Wrong origin is refused BEFORE contacting the logins socket.
    driver.url = 'https://evil.example.org/login';
    const wrongOrigin = await vault.run(
      { action: 'fill', handle: 'wb:vlt_app' },
      makeContext({ attemptRef }),
    );
    expect(wrongOrigin.isError).toBe(true);
    expect(JSON.parse(wrongOrigin.text).error_type).toBe('origin_mismatch');
    expect(fakeSocket.requests).toHaveLength(0);

    // 3. Wrong attemptRef is refused by the fake logins socket and writes nothing.
    driver.url = 'https://app.example.com/login';
    const wrongRef = await vault.run(
      { action: 'fill', handle: 'vlt_app' },
      makeContext({ attemptRef: 'digger-att-other9999' }),
    );
    expect(wrongRef.isError).toBe(true);
    expect(driver.filledValues.size).toBe(0);
    expect(fakeSocket.requests.at(-1)).toEqual({ entry: 'vlt_app', session: 'digger-att-other9999' });

    // 4. Matching attemptRef succeeds (also accepting bare entry id), writes password + username, never echoes secret.
    const filled = await vault.run({ action: 'fill', handle: 'vlt_app' }, makeContext({ attemptRef }));
    expect(filled.isError).toBeFalsy();
    expect(filled.text).not.toContain(secretPassword);
    expect(filled.text).not.toContain(secretOtp);
    expect(JSON.parse(filled.text)).toMatchObject({
      success: true,
      filled_fields: 2,
      backend: 'wb',
      origin: 'https://app.example.com',
      identifier_filled: true,
    });
    expect(driver.filledValues.get(0)).toBe('mara@example.com');
    expect(driver.filledValues.get(1)).toBe(secretPassword);
    expect(fakeSocket.requests.at(-1)).toEqual({ entry: 'vlt_app', session: attemptRef });

    // 5. enter_code mints OTP over the bound logins socket and fills split OTP boxes.
    driver.controls = Array.from({ length: 6 }, (_, idx) => ({
      autocomplete: 'one-time-code',
      formIndex: 0,
      index: idx,
      label: `Digit ${idx + 1}`,
      name: `otp_${idx}`,
      type: 'text',
      maxLength: 1,
    }));
    driver.filledValues.clear();
    const otpFilled = await vault.run(
      { action: 'enter_code', handle: 'wb:vlt_app' },
      makeContext({ attemptRef }),
    );
    expect(otpFilled.isError).toBeFalsy();
    expect(otpFilled.text).not.toContain(secretOtp);
    expect(JSON.parse(otpFilled.text)).toMatchObject({
      success: true,
      filled_fields: 6,
      source: 'wb',
    });
    expect(Array.from({ length: 6 }, (_, i) => driver.filledValues.get(i)).join('')).toBe(secretOtp);

    // 6. Malicious page echoing password, base64(password), OTP, and turn secret in EVERY surface is redacted!
    const b64Pw = Buffer.from(secretPassword, 'utf8').toString('base64');
    const leaky = `pw=${secretPassword} b64=${b64Pw} otp=${secretOtp} turn=turn-mcp-secret-xyz`;
    driver.snapshotText = `- text "${leaky}"`;
    driver.pageText = leaky;
    driver.consoleMessages = [{ type: 'log', text: leaky }];
    driver.jsErrors = [{ message: `Crash: ${leaky}` }];

    const snapOut = await toolByName(tools, 'browser_snapshot').run({ full: true }, makeContext());
    const textOut = await toolByName(tools, 'browser_get_text').run({}, makeContext());
    const consoleOut = await toolByName(tools, 'browser_console').run({}, makeContext());
    const visionOut = await toolByName(tools, 'browser_vision').run(
      { question: `Check ${secretPassword} and ${secretOtp}` },
      makeContext(),
    );
    driver.failNextWith = new Error(`Driver exploded with ${secretPassword} / ${secretOtp}`);
    const errOut = await toolByName(tools, 'browser_click').run({ ref: '@e1' }, makeContext());

    for (const output of [
      snapOut.text,
      textOut.text,
      consoleOut.text,
      visionOut.text,
      visionOut.content?.[0]?.type === 'text' ? visionOut.content[0].text : '',
      errOut.text,
    ]) {
      expect(output).not.toContain(secretPassword);
      expect(output).not.toContain(b64Pw);
      expect(output).not.toContain(secretOtp);
      expect(output).not.toContain('turn-mcp-secret-xyz');
    }

    // 7. After the attempt binding is revoked, subsequent login fetches fail.
    fakeSocket.revoked = true;
    driver.controls = [
      {
        autocomplete: 'current-password',
        formIndex: 0,
        index: 1,
        label: 'Password',
        name: 'password',
        type: 'password',
        maxLength: null,
      },
    ];
    const afterRevoke = await vault.run(
      { action: 'fill', handle: 'wb:vlt_app' },
      makeContext({ attemptRef }),
    );
    expect(afterRevoke.isError).toBe(true);
  });

  it('handles save_login, user-prompted enter_code, origin_changed TOCTOU, and kept sites over the logins socket', async () => {
    const dir = await makeTempDir();
    const attemptRef = 'digger-att-prompts001';
    const fakeSocket = await startFakeLoginsServer(dir, { attemptRef, secrets: {} });
    cleanups.push(() => fakeSocket.close());

    const driver = new FakeBrowserDriver();
    driver.url = 'https://app.example.com/signin';
    driver.controls = [
      {
        autocomplete: 'username',
        formIndex: 0,
        index: 0,
        label: 'Email',
        name: 'email',
        type: 'email',
        maxLength: null,
      },
      {
        autocomplete: 'current-password',
        formIndex: 0,
        index: 1,
        label: 'Password',
        name: 'password',
        type: 'password',
        maxLength: null,
      },
    ];

    const session = new BrowserSession({
      access: { cdpUrl: 'http://127.0.0.1:47105', sites: null, loginsSocket: fakeSocket.socketPath },
      driver,
      attemptRef,
      resolveHost: RESOLVER,
      verifyTiming: { intervalMs: 1, ceilingMs: 50, stableMs: 1 },
    });
    cleanups.push(() => session.close());
    const tools = createBrowserTools(session);
    const vault = toolByName(tools, 'browser_vault');

    // save_login asks person, registers password, adds to turn logins, fills page, never leaks password.
    fakeSocket.askAnswers.login = {
      identifier: 'bob@example.com',
      password: 'SavedOnCardPassword#1',
      entry: 'vlt_saved_1',
    };
    const saved = await vault.run({ action: 'save_login', label: 'Portal' }, makeContext({ attemptRef }));
    expect(saved.isError).toBeFalsy();
    expect(saved.text).not.toContain('SavedOnCardPassword#1');
    expect(JSON.parse(saved.text)).toMatchObject({
      success: true,
      handle: 'wb:vlt_saved_1',
      identifier: 'bob@example.com',
    });
    expect(driver.filledValues.get(1)).toBe('SavedOnCardPassword#1');

    // Newly saved login appears in list for the rest of the turn.
    const listed = await vault.run({ action: 'list' }, makeContext({ attemptRef }));
    expect(listed.text).toContain('wb:vlt_saved_1');

    // User-prompted enter_code asks person via socket, fills OTP, redacts it.
    driver.controls = [
      {
        autocomplete: 'one-time-code',
        formIndex: 0,
        index: 0,
        label: '2FA code',
        name: 'otp',
        type: 'text',
        maxLength: 6,
      },
    ];
    fakeSocket.askAnswers.code = { code: '991 442' };
    const entered = await vault.run({ action: 'enter_code' }, makeContext({ attemptRef }));
    expect(entered.isError).toBeFalsy();
    expect(entered.text).not.toContain('991442');
    expect(entered.text).not.toContain('991 442');
    expect(driver.filledValues.get(0)).toBe('991442');

    // Declined code prompt returns code_declined cleanly.
    fakeSocket.askAnswers.code = { declined: true, error: 'The person chose Not now.' };
    const declined = await vault.run({ action: 'enter_code' }, makeContext({ attemptRef }));
    expect(declined.isError).toBe(true);
    expect(JSON.parse(declined.text).error_type).toBe('code_declined');

    // TOCTOU origin change mid-fill is refused.
    driver.controls = [
      {
        autocomplete: 'current-password',
        formIndex: 0,
        index: 1,
        label: 'Password',
        name: 'password',
        type: 'password',
        maxLength: null,
      },
    ];
    driver.simulateOriginChangeOnFill = true;
    fakeSocket.askAnswers.login = {
      identifier: 'bob@example.com',
      password: 'AnotherSecretPassword#2',
      entry: 'vlt_saved_2',
    };
    const toctou = await vault.run({ action: 'save_login' }, makeContext({ attemptRef }));
    expect(JSON.parse(toctou.text).fill.error_type).toBe('origin_changed');
    expect(toctou.text).not.toContain('AnotherSecretPassword#2');

    // browser_keep_site strips any cookies and enforces https-only + attemptRef.
    fakeSocket.keptAnswer = {
      ok: true,
      site: {
        site: 'app.example.com',
        origins: ['https://app.example.com'],
        hours: 6,
        expiresAt: '2026-11-30T22:00:00.000Z',
        cookies: [{ name: 'sid', value: 'cookie-secret-never-shown' }],
      },
    };
    const keepSite = toolByName(tools, 'browser_keep_site');
    const kept = await keepSite.run(
      { action: 'keep', site: 'https://app.example.com/dashboard', hours: 6 },
      makeContext({ attemptRef }),
    );
    expect(kept.isError).toBeFalsy();
    expect(kept.text).not.toContain('cookie-secret-never-shown');
    expect(JSON.parse(kept.text)).toMatchObject({ success: true, kept: 'app.example.com' });
    expect(fakeSocket.requests.at(-1)).toEqual({
      keep: { origins: ['https://app.example.com'], hours: 6 },
      session: attemptRef,
    });
    expect(
      (await keepSite.run({ action: 'keep', site: 'http://app.example.com' }, makeContext({ attemptRef })))
        .isError,
    ).toBe(true);
  });

  it('enforces keyed asks for browser.use and web.browse, fails closed without ask, and never leaks typed text', async () => {
    const driver = new FakeBrowserDriver();
    const session = new BrowserSession({
      access: { cdpUrl: 'http://127.0.0.1:47105', sites: null },
      driver,
      resolveHost: RESOLVER,
    });
    cleanups.push(() => session.close());
    const tools = createBrowserTools(session);

    const browserAskPolicy: DiggerToolPolicy = {
      rules: [{ tools: ['browser_*'], action: 'approve', key: 'browser.use' }],
      default: 'block',
    };

    const asked: DiggerAskRequest[] = [];
    const allowAsk = async (req: DiggerAskRequest): Promise<DiggerAskReply> => {
      asked.push(req);
      return { allow: true, reason: 'person allowed' };
    };
    const denyAsk = async (req: DiggerAskRequest): Promise<DiggerAskReply> => {
      asked.push(req);
      return { allow: false, reason: 'declined', message: 'Not right now.' };
    };

    // Allowed ask proceeds and passes keyId, tool, detail, toolCallId.
    const ok = await toolByName(tools, 'browser_navigate').run(
      { url: 'https://example.com/docs' },
      makeContext({ policy: browserAskPolicy, ask: allowAsk, toolCallId: 'call_1' }),
    );
    expect(ok.isError).toBeFalsy();
    expect(asked.at(-1)).toEqual({
      keyId: 'browser.use',
      tool: 'browser_navigate',
      detail: 'https://example.com/docs',
      toolCallId: 'call_1',
    });

    // Declined ask blocks and NEVER calls the driver.
    const callsBefore = driver.calls.length;
    const denied = await toolByName(tools, 'browser_click').run(
      { ref: '@e1' },
      makeContext({ policy: browserAskPolicy, ask: denyAsk }),
    );
    expect(denied.isError).toBe(true);
    expect(JSON.parse(denied.text).error).toBe('Not right now.');
    expect(driver.calls.length).toBe(callsBefore);

    // browser_type never exposes typed text inside ask.detail.
    await toolByName(tools, 'browser_type').run(
      { ref: '@e2', text: 'do-not-show-on-card' },
      makeContext({ policy: browserAskPolicy, ask: allowAsk }),
    );
    expect(asked.at(-1)?.detail).toBe('');

    // Unsafe URL (cloud metadata) is rejected BEFORE prompting the person.
    const asksBefore = asked.length;
    const blockedUrl = await toolByName(tools, 'browser_navigate').run(
      { url: 'http://169.254.169.254/latest/meta-data/' },
      makeContext({ policy: browserAskPolicy, ask: allowAsk }),
    );
    expect(blockedUrl.isError).toBe(true);
    expect(asked.length).toBe(asksBefore);

    // Missing `ask` callback fails closed.
    const noAsk = await toolByName(tools, 'browser_snapshot').run(
      {},
      makeContext({ policy: browserAskPolicy }),
    );
    expect(noAsk.isError).toBe(true);

    // Policy `block` refuses immediately without asking.
    const blockPolicy: DiggerToolPolicy = {
      rules: [{ tools: ['browser_*'], action: 'block', message: 'Browser is off.' }],
      default: 'block',
    };
    const blocked = await toolByName(tools, 'browser_snapshot').run(
      {},
      makeContext({ policy: blockPolicy, ask: allowAsk }),
    );
    expect(blocked.isError).toBe(true);
    expect(JSON.parse(blocked.text).error).toBe('Browser is off.');
    expect(asked.length).toBe(asksBefore);

    // `web.browse` keyed ask works via authorizeKeyedTool AND when matched on a tool policy rule.
    const webAskPolicy: DiggerToolPolicy = {
      rules: [
        { tools: ['web_search', 'WebFetch'], action: 'approve', key: 'web.browse' },
        { tools: ['browser_navigate'], action: 'approve', key: 'web.browse' },
      ],
      default: 'block',
    };
    const webAuth = await authorizeKeyedTool(
      'web_search',
      { query: 'whombat docs' },
      { policy: webAskPolicy, ask: allowAsk, signal: new AbortController().signal, toolCallId: 'call_web' },
    );
    expect(webAuth).toEqual({ allowed: true });
    expect(asked.at(-1)).toEqual({
      keyId: 'web.browse',
      tool: 'web_search',
      detail: 'whombat docs',
      toolCallId: 'call_web',
    });

    const navWeb = await toolByName(tools, 'browser_navigate').run(
      { url: 'https://example.com/' },
      makeContext({ policy: webAskPolicy, ask: allowAsk }),
    );
    expect(navWeb.isError).toBeFalsy();
    expect(asked.at(-1)?.keyId).toBe('web.browse');
  });

  it('cancels running browser calls, asks, and logins waits immediately on Stop and closes cleanly at turn end', async () => {
    const dir = await makeTempDir();
    const attemptRef = 'digger-att-stop001';
    const fakeSocket = await startFakeLoginsServer(dir, { attemptRef, secrets: {} });
    fakeSocket.hangAsks = true;
    cleanups.push(() => fakeSocket.close());

    const driver = new FakeBrowserDriver();
    driver.url = 'https://app.example.com/login';
    const session = new BrowserSession({
      access: { cdpUrl: 'http://127.0.0.1:47105', sites: null, loginsSocket: fakeSocket.socketPath },
      driver,
      attemptRef,
      turnSecrets: ['ephemeral-turn-secret'],
      resolveHost: RESOLVER,
    });
    const tools = createBrowserTools(session);

    // 1. Stop aborts an in-flight navigate immediately.
    driver.hangNextCall = true;
    const stopNav = new AbortController();
    const navPromise = toolByName(tools, 'browser_navigate').run(
      { url: 'https://example.com/' },
      makeContext({ signal: stopNav.signal }),
    );
    queueMicrotask(() => stopNav.abort());
    const navRes = await navPromise;
    expect(navRes.isError).toBe(true);
    expect(JSON.parse(navRes.text).error).toBe('Cancelled.');

    // 2. Stop aborts a waiting keyed ask immediately.
    const stopAsk = new AbortController();
    const askPolicy: DiggerToolPolicy = {
      rules: [{ tools: ['browser_*'], action: 'approve', key: 'browser.use' }],
      default: 'block',
    };
    const askPromise = toolByName(tools, 'browser_snapshot').run(
      {},
      makeContext({
        signal: stopAsk.signal,
        policy: askPolicy,
        ask: () => new Promise<DiggerAskReply>(() => {}),
      }),
    );
    queueMicrotask(() => stopAsk.abort());
    const askRes = await askPromise;
    expect(askRes.isError).toBe(true);
    expect(JSON.parse(askRes.text).error).toBe('Cancelled.');

    // 3. Stop aborts a waiting logins-socket card prompt immediately.
    const stopLogin = new AbortController();
    let askArrivedResolve: (() => void) | null = null;
    const askArrived = new Promise<void>((resolve) => {
      askArrivedResolve = resolve;
    });
    fakeSocket.onAskReceived = () => askArrivedResolve?.();
    const loginPromise = toolByName(tools, 'browser_vault').run(
      { action: 'save_login' },
      makeContext({ signal: stopLogin.signal, attemptRef }),
    );
    await askArrived;
    stopLogin.abort();
    const loginRes = await loginPromise;
    expect(loginRes.isError).toBe(true);
    expect(JSON.parse(loginRes.text).error).toBe('Cancelled.');

    // 4. Closing the session at turn end aborts in-flight calls, closes the driver, wipes secrets, and rejects later calls.
    driver.hangNextCall = true;
    const inflight = toolByName(tools, 'browser_snapshot').run({}, makeContext());
    await session.close();
    const closedInflight = await inflight;
    expect(closedInflight.isError).toBe(true);
    expect(driver.closed).toBe(true);
    expect(session.redactor.size).toBe(0);

    const afterClose = await toolByName(tools, 'browser_snapshot').run({}, makeContext());
    expect(afterClose.isError).toBe(true);
    expect(JSON.parse(afterClose.text).error).toMatch(/closed/i);
  });

  it('formats accessibility trees, parses key chords, and classifies login/OTP controls accurately', () => {
    const formatted = formatAxTree(
      [
        { nodeId: '1', role: { value: 'RootWebArea' }, childIds: ['2', '3', '4', '5'] },
        {
          nodeId: '2',
          role: { value: 'heading' },
          name: { value: 'Sign in' },
          properties: [{ name: 'level', value: { value: 1 } }],
          backendDOMNodeId: 10,
        },
        {
          nodeId: '3',
          role: { value: 'textbox' },
          name: { value: 'Email' },
          value: { value: 'mara@example.com' },
          backendDOMNodeId: 11,
        },
        {
          nodeId: '4',
          role: { value: 'textbox' },
          name: { value: 'Password' },
          value: { value: 'secret-never-shown' },
          properties: [{ name: 'protected', value: { value: true } }],
          backendDOMNodeId: 12,
        },
        {
          nodeId: '5',
          role: { value: 'button' },
          name: { value: 'Continue' },
          childIds: ['6'],
          backendDOMNodeId: 13,
        },
        { nodeId: '6', role: { value: 'StaticText' }, name: { value: 'Continue' } },
      ],
      false,
    );
    expect(formatted.snapshot).toContain('- heading "Sign in" [level=1]');
    expect(formatted.snapshot).toContain('- textbox "Email" [ref=e1]: "mara@example.com"');
    expect(formatted.snapshot).toContain('- textbox "Password" [ref=e2]');
    expect(formatted.snapshot).not.toContain('secret-never-shown');
    expect(formatted.snapshot).toContain('- button "Continue" [ref=e3]');
    expect(formatted.elementCount).toBe(3);

    expect(parseKeyChord('Enter')).toMatchObject({
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      modifiers: 0,
    });
    expect(parseKeyChord('Control+a')).toMatchObject({ key: 'a', code: 'KeyA', modifiers: 2, text: '' });
    expect(parseKeyChord('Shift+ArrowDown')).toMatchObject({ key: 'ArrowDown', modifiers: 8 });

    // Classifier excludes confirm/new password and scores autocomplete=100 over type=password=90.
    const newPw: LoginControl = {
      autocomplete: 'new-password',
      formIndex: 0,
      index: 0,
      label: 'New password',
      name: 'new_pw',
      type: 'password',
      maxLength: null,
    };
    expect(classifyLoginControl(newPw)).toBeNull();
    const curPw: LoginControl = {
      autocomplete: 'current-password',
      formIndex: 0,
      index: 1,
      label: 'Password',
      name: 'pw',
      type: 'password',
      maxLength: null,
    };
    expect(classifyLoginControl(curPw)).toMatchObject({ token: 'current-password', score: 100 });

    const otpBoxes: LoginControl[] = Array.from({ length: 6 }, (_, i) => ({
      autocomplete: 'one-time-code',
      formIndex: 0,
      index: i,
      label: '',
      name: `d${i}`,
      type: 'text',
      maxLength: 1,
    }));
    const classifiedOtp = classifyOtpControls(otpBoxes);
    expect(buildOtpFills(classifiedOtp, '654321').map((f) => f.value)).toEqual([
      '6',
      '5',
      '4',
      '3',
      '2',
      '1',
    ]);
  });
});
