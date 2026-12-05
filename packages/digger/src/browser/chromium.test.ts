/**
 * End-to-end integration test driving a real headless Chromium over direct CDP (skipped when no
 * Chromium binary is installed in the test environment).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CdpClient } from './cdp-client.js';
import { BrowserSession } from './session.js';
import { createBrowserTools } from './tools.js';
import type { BrowserTool, BrowserToolContext, BrowserToolResult } from './types.js';

function findChromium(): string | null {
  const names = ['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome'];
  const dirs = (process.env.PATH ?? '/usr/bin:/bin').split(':').filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const CHROMIUM_BIN = findChromium();
/** How long Chromium may take to say it is listening. */
const CHROMIUM_START_MS = 45_000;
/** Chromium's own connection, kept apart from the one a test swaps in to count the session's connections. */
const openBrowser = CdpClient.open.bind(CdpClient);

function toolByName(tools: readonly BrowserTool[], name: string): BrowserTool {
  const found = tools.find((t) => t.name === name);
  if (!found) throw new Error(`Missing tool ${name}`);
  return found;
}

function makeCtx(over: Partial<BrowserToolContext> = {}): BrowserToolContext {
  return { signal: new AbortController().signal, ...over };
}

describe.skipIf(!CHROMIUM_BIN)('real headless Chromium via direct CDP', () => {
  let workDir = '';
  let chromiumProc: ChildProcess | null = null;
  let cdpUrl = '';
  let httpServer: HttpServer | null = null;
  let baseUrl = '';
  let loginsServer: NetServer | null = null;
  let loginsSocket = '';
  const boundAttemptRef = 'digger-att-real-chromium-test';
  const realPassword = 'ChromiumTestPassword!98765';
  const realOtp = '842719';
  const loginsRequests: Record<string, unknown>[] = [];
  const openLoginsSockets = new Set<Socket>();
  let onSlowRequest: (() => void) | null = null;
  // An address the turn refuses (a key in it), served by the test server so any request that slips through counts.
  const refusedPath = '/away?key=AIzaSyA-made-up-key-for-a-test-0123456789';
  let awayRequests = 0;
  const beacons = new Map<string, () => void>();
  /** Resolves when the page sends the named beacon: the page went on, or the frame finished, whichever way. */
  function beacon(name: string): Promise<void> {
    return new Promise<void>((resolve) => beacons.set(`/${name}`, resolve));
  }
  // An address a new window must not reach: `localhost` is served by the test server, but the turn's address check
  // (`refusingResolver`) says it is a cloud metadata address, so any request that gets here slipped past the check.
  const elsewherePath = '/elsewhere';
  const elsewhereUrl = (): string => `${baseUrl.replace('127.0.0.1', 'localhost')}${elsewherePath}`;
  let elsewhereRequests = 0;
  const elsewhereWaiters: (() => void)[] = [];
  /** Resolves when the browser sent a request to the refused address. */
  function sentElsewhere(): Promise<'sent'> {
    return new Promise((resolve) => elsewhereWaiters.push(() => resolve('sent')));
  }
  let refusalChecks = 0;
  const checkWaiters: (() => void)[] = [];
  /** Resolves when the turn's check looks the refused address up, the step that refuses it. */
  function checkedElsewhere(): Promise<'checked'> {
    return new Promise((resolve) => checkWaiters.push(() => resolve('checked')));
  }
  const refusingResolver = async (host: string): Promise<readonly string[]> => {
    if (host !== 'localhost') throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
    refusalChecks += 1;
    for (const waiter of checkWaiters.splice(0)) waiter();
    return ['169.254.169.254'];
  };
  /**
   * Resolves once Chromium has let these tabs go. Closing a tab only starts it: until its page has unloaded the tab
   * stays listed, and a new connection can still pick it and attach to it.
   */
  async function closed(tabIds: Iterable<string>): Promise<void> {
    const waiting = new Set(tabIds);
    if (waiting.size === 0) return;
    const watcher = await openBrowser(cdpUrl, new AbortController().signal);
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const gone = (id: unknown) => {
          if (typeof id === 'string') waiting.delete(id);
          if (waiting.size === 0) resolve();
        };
        watcher.on((event) => {
          if (event.method === 'Target.targetDestroyed') gone(event.params.targetId);
        });
        timer = setTimeout(
          () => reject(new Error(`Chromium kept these tabs: ${[...waiting].join(', ')}`)),
          10_000,
        );
        // From here on every tab that goes is reported; one gone before isn't listed any more.
        watcher
          .send('Target.setDiscoverTargets', { discover: true })
          .then(() => watcher.send<{ targetInfos?: { targetId: string }[] }>('Target.getTargets'))
          .then(({ targetInfos = [] }) => {
            const listed = new Set(targetInfos.map((t) => t.targetId));
            for (const id of [...waiting]) if (!listed.has(id)) gone(id);
          }, reject);
      });
    } finally {
      clearTimeout(timer);
      watcher.close();
    }
  }
  /** Closes the tabs a test opened, so the next test finds the browser as it was. */
  async function closeTabsOpenedSince(before: ReadonlySet<string>): Promise<void> {
    const list = (await (await fetch(`${cdpUrl}/json/list`)).json()) as { id: string; type: string }[];
    const opened = list.filter((tab) => tab.type === 'page' && !before.has(tab.id)).map((tab) => tab.id);
    for (const id of opened) await fetch(`${cdpUrl}/json/close/${id}`);
    await closed(opened);
  }
  async function openTabs(): Promise<Set<string>> {
    const list = (await (await fetch(`${cdpUrl}/json/list`)).json()) as { id: string }[];
    return new Set(list.map((t) => t.id));
  }

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'digger-chromium-e2e-'));

    // 1. Local test web server (home page, login page, 2FA page, 302 redirect to IMDS, slow page).
    httpServer = createHttpServer((req, res) => {
      if (req.url === '/page1') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html><head><title>Burrow Page</title></head>
          <body style="height: 2400px;">
            <h1>Welcome to the burrow</h1>
            <input id="q" aria-label="Name" onkeydown="if (event.key === 'Enter') { document.getElementById('key').textContent = 'Pressed:Enter'; }" />
            <button id="go" onclick="document.getElementById('out').textContent = 'Clicked:' + document.getElementById('q').value; console.log('button-clicked');">Go</button>
            <div id="out"></div>
            <div id="key"></div>
            <a href="/page2">Next page</a>
          </body></html>`);
        return;
      }
      if (req.url === '/page2') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html><head><title>Second Page</title></head><body><h1>Second</h1></body></html>',
        );
        return;
      }
      if (req.url === '/contact') {
        // A page with an embedded map, as many contact pages have: the map's own address carries the site's key.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html><head><title>Contact the burrow</title></head>
          <body>
            <h1>Find us</h1>
            <iframe title="Map" src="/maps/embed?key=AIzaSyA-made-up-key-for-a-test-0123456789"></iframe>
          </body></html>`);
        return;
      }
      if (req.url?.startsWith('/maps/embed')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body>Map</body></html>');
        return;
      }
      if (req.url === '/leave') {
        // A page that leaves for the refused address by a link, a form sent with Enter, and a frame added later.
        // It sends a beacon as it goes, so the test knows the browser got that far.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html><head><title>Leaving</title></head>
          <body>
            <script>window.addEventListener('pagehide', () => navigator.sendBeacon('/left'));</script>
            <a href="${refusedPath}">Leave</a>
            <form action="/away" method="get">
              <input type="hidden" name="key" value="AIzaSyA-made-up-key-for-a-test-0123456789" />
              <input name="q" aria-label="Search" />
            </form>
            <button id="embed" onclick="const f = document.createElement('iframe'); f.title = 'Map'; f.onload = () => navigator.sendBeacon('/framed'); f.src = '${refusedPath}'; document.body.appendChild(f);">Embed</button>
          </body></html>`);
        return;
      }
      if (req.url === '/windows') {
        // A page that opens new windows: a link to a new tab, its script opening a window, a window that goes on
        // somewhere by itself, and a login window.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html><head><title>Windows</title></head>
          <body>
            <a href="${elsewhereUrl()}?tab" target="_blank">New tab</a>
            <button id="open-window" onclick="window.open('${elsewhereUrl()}?window')">Open window</button>
            <button id="open-hop" onclick="window.open('/hop')">Open hop</button>
            <button onclick="window.open('/login-window')">Sign in window</button>
          </body></html>`);
        return;
      }
      if (req.url === '/hop') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Hop</title></head>
          <body><script>location.replace('${elsewhereUrl()}?hop');</script></body></html>`);
        return;
      }
      if (req.url === '/login-window') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html><head><title>Sign in</title></head>
          <body onload="navigator.sendBeacon('/login-window-ready')">
            <form>
              <input name="email" type="email" autocomplete="username" aria-label="Email" />
              <input name="password" type="password" autocomplete="current-password" aria-label="Password" />
            </form>
          </body></html>`);
        return;
      }
      if (req.url?.startsWith(elsewherePath)) {
        elsewhereRequests += 1;
        for (const waiter of elsewhereWaiters.splice(0)) waiter();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Elsewhere</title></head><body>Elsewhere</body></html>');
        return;
      }
      if (req.url?.startsWith('/away')) {
        awayRequests += 1;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Away</title></head><body>Away</body></html>');
        return;
      }
      const sent = req.url ? beacons.get(req.url) : undefined;
      if (sent) {
        beacons.delete(req.url as string);
        sent();
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url === '/redirect-imds') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/login') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html><head><title>Sign in</title></head>
          <body>
            <form>
              <input name="email" type="email" autocomplete="username" aria-label="Email" />
              <input name="password" type="password" autocomplete="current-password" aria-label="Password" />
              <button type="button" id="echo" onclick="document.getElementById('leak').textContent = 'LEAK:' + document.querySelector('[name=password]').value;">Show</button>
            </form>
            <div id="leak"></div>
          </body></html>`);
        return;
      }
      if (req.url === '/otp') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html><head><title>Verify</title></head>
          <body>
            <form>
              <input name="otp" type="text" autocomplete="one-time-code" aria-label="Verification code" />
            </form>
          </body></html>`);
        return;
      }
      if (req.url === '/slow') {
        // Deliberately never finishes until client cancels.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.write('<!doctype html><html><body>Loading...');
        onSlowRequest?.();
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((resolve) => httpServer?.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('HTTP server failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // 2. Fake pod logins Unix socket enforcing per-attempt binding.
    loginsSocket = join(workDir, 'logins.sock');
    loginsServer = createNetServer((conn) => {
      openLoginsSockets.add(conn);
      conn.once('close', () => openLoginsSockets.delete(conn));
      let buf = '';
      conn.on('data', (d) => {
        buf += d.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl === -1) return;
        const req = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
        loginsRequests.push(req);
        if (req.session !== boundAttemptRef || req.entry !== 'vlt_burrow') {
          conn.end(`${JSON.stringify({ error: 'That login isn’t one of this turn’s.' })}\n`);
          return;
        }
        conn.end(`${JSON.stringify({ password: realPassword, otp: realOtp })}\n`);
      });
    });
    await new Promise<void>((resolve) => loginsServer?.listen(loginsSocket, () => resolve()));

    // 3. Launch headless Chromium on an ephemeral DevTools port.
    const profileDir = join(workDir, 'profile');
    chromiumProc = spawn(
      CHROMIUM_BIN as string,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--user-data-dir=${profileDir}`,
        '--remote-debugging-port=0',
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    // As long as the runner gives Chromium to start (45 s). On GitHub's CI runners Chromium's first start took 1 to
    // 29 s in 25 passing runs (4 and 5 December 2026, about 11 s typically), and more than 30 s now and then; on a
    // developer's machine it takes under a second, with every core busy too. Its "Failed to connect to the bus" lines
    // come from a machine without a desktop session and don't slow it down.
    const port = await new Promise<number>((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(
        () => reject(new Error(`Chromium did not listen within ${CHROMIUM_START_MS / 1000} s: ${stderr}`)),
        CHROMIUM_START_MS,
      );
      chromiumProc?.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
        const m =
          /DevTools listening on ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)\/devtools\/browser\//.exec(
            stderr,
          );
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      chromiumProc?.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chromium exited (${code}): ${stderr}`));
      });
    });
    cdpUrl = `http://127.0.0.1:${port}`;
  }, CHROMIUM_START_MS + 15_000);

  afterAll(async () => {
    for (const s of openLoginsSockets) s.destroy();
    if (loginsServer) await new Promise<void>((r) => loginsServer?.close(() => r()));
    if (httpServer) {
      httpServer.closeAllConnections?.();
      await new Promise<void>((r) => httpServer?.close(() => r()));
    }
    if (chromiumProc && chromiumProc.exitCode === null) {
      chromiumProc.kill('SIGTERM');
      await new Promise<void>((r) => {
        const t = setTimeout(() => {
          chromiumProc?.kill('SIGKILL');
          r();
        }, 3000);
        chromiumProc?.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
  });

  it('opens a real page, snapshots refs, types, clicks, scrolls, reads text/console, takes a screenshot, and goes back', async () => {
    const shotDir = join(workDir, 'shots');
    const session = new BrowserSession({
      access: { cdpUrl, sites: null, allowPrivateUrls: true, screenshotDir: shotDir },
    });
    const tools = createBrowserTools(session);
    try {
      const opened = JSON.parse(
        (await toolByName(tools, 'browser_navigate').run({ url: `${baseUrl}/page1` }, makeCtx())).text,
      ) as { success: boolean; title: string; snapshot: string; element_count: number };
      expect(opened.success).toBe(true);
      expect(opened.title).toBe('Burrow Page');
      expect(opened.element_count).toBeGreaterThanOrEqual(2);
      expect(opened.snapshot).toContain('Welcome to the burrow');

      const boxLine = opened.snapshot.split('\n').find((l) => l.includes('textbox') && l.includes('Name'));
      const btnLine = opened.snapshot.split('\n').find((l) => l.includes('button') && l.includes('Go'));
      expect(boxLine).toBeTruthy();
      expect(btnLine).toBeTruthy();
      const boxRef = /ref=(e\d+)/.exec(boxLine as string)?.[1];
      const btnRef = /ref=(e\d+)/.exec(btnLine as string)?.[1];
      expect(boxRef).toBeTruthy();
      expect(btnRef).toBeTruthy();

      const typed = await toolByName(tools, 'browser_type').run(
        { ref: `@${boxRef}`, text: '-h --session x' },
        makeCtx(),
      );
      expect(typed.text).not.toContain('-h --session x');
      expect(JSON.parse(typed.text).success).toBe(true);

      const pressed = await toolByName(tools, 'browser_press').run({ key: 'Enter' }, makeCtx());
      expect(JSON.parse(pressed.text).success).toBe(true);

      const clicked = await toolByName(tools, 'browser_click').run({ ref: `@${btnRef}` }, makeCtx());
      expect(JSON.parse(clicked.text).success).toBe(true);

      const pageText = JSON.parse((await toolByName(tools, 'browser_get_text').run({}, makeCtx())).text) as {
        success: boolean;
        text: string;
      };
      expect(pageText.success).toBe(true);
      expect(pageText.text).toContain('Clicked:-h --session x');
      expect(pageText.text).toContain('Pressed:Enter');

      const cons = JSON.parse(
        (await toolByName(tools, 'browser_console').run({ clear: true }, makeCtx())).text,
      ) as {
        success: boolean;
        console_messages: { text: string }[];
      };
      expect(cons.success).toBe(true);
      expect(cons.console_messages.some((m) => m.text.includes('button-clicked'))).toBe(true);

      const scrolled = await toolByName(tools, 'browser_scroll').run({ direction: 'down' }, makeCtx());
      expect(JSON.parse(scrolled.text).success).toBe(true);
      const scrollY = JSON.parse(
        (await toolByName(tools, 'browser_console').run({ expression: 'window.scrollY' }, makeCtx())).text,
      ) as { result: number };
      expect(scrollY.result).toBeGreaterThan(0);

      const shot = await toolByName(tools, 'browser_vision').run({ question: 'Describe page' }, makeCtx());
      expect(shot.isError).toBeFalsy();
      expect(shot.content?.[1]?.type).toBe('image');
      expect(shot.content?.[1]?.type === 'image' && shot.content[1].data.length).toBeGreaterThan(100);

      await toolByName(tools, 'browser_navigate').run({ url: `${baseUrl}/page2` }, makeCtx());
      const back = JSON.parse((await toolByName(tools, 'browser_back').run({}, makeCtx())).text) as {
        success: boolean;
        url: string;
      };
      expect(back.success).toBe(true);
      expect(back.url).toBe(`${baseUrl}/page1`);

      // A frame inside the page is not where the page went: the page opens, whatever its frames' addresses.
      const contact = await toolByName(tools, 'browser_navigate').run(
        { url: `${baseUrl}/contact` },
        makeCtx(),
      );
      expect(contact.isError).toBeFalsy();
      const contactPage = JSON.parse(contact.text) as { success: boolean; url: string; title: string };
      expect(contactPage.success).toBe(true);
      expect(contactPage.url).toBe(`${baseUrl}/contact`);
      expect(contactPage.title).toBe('Contact the burrow');

      // Real HTTP 302 redirect to cloud metadata is intercepted and blocked.
      const redir = await toolByName(tools, 'browser_navigate').run(
        { url: `${baseUrl}/redirect-imds` },
        makeCtx(),
      );
      expect(redir.isError).toBe(true);
      expect(JSON.parse(redir.text).error).toMatch(/metadata|isn’t allowed/i);
    } finally {
      await session.close();
    }
  }, 30_000);

  it('stops a click, a key press and a frame the page adds from reaching an address that isn’t allowed', async () => {
    const session = new BrowserSession({
      access: { cdpUrl, sites: null, allowPrivateUrls: true },
    });
    const tools = createBrowserTools(session);
    const refOf = (snapshot: string, role: string, name: string): string => {
      const line = snapshot.split('\n').find((l) => l.includes(role) && l.includes(name));
      const ref = line ? /ref=(e\d+)/.exec(line)?.[1] : undefined;
      if (!ref) throw new Error(`No ${role} "${name}" in the snapshot`);
      return `@${ref}`;
    };
    const open = async () => {
      const opened = JSON.parse(
        (await toolByName(tools, 'browser_navigate').run({ url: `${baseUrl}/leave` }, makeCtx())).text,
      ) as { success: boolean; snapshot: string };
      expect(opened.success).toBe(true);
      return opened.snapshot;
    };
    // The refusal is told once: by the tool that set it off when the check finished before that tool's answer, else
    // by the next look at the page.
    const toldOnce = (acted: BrowserToolResult, after: BrowserToolResult): string | undefined => {
      const first = (JSON.parse(acted.text) as { blocked_page?: string }).blocked_page;
      const next = (JSON.parse(after.text) as { blocked_page?: string }).blocked_page;
      expect(first && next).toBeFalsy();
      return first ?? next;
    };
    try {
      // A link the model clicks.
      let snapshot = await open();
      let left = beacon('left');
      const clicked = await toolByName(tools, 'browser_click').run(
        { ref: refOf(snapshot, 'link', 'Leave') },
        makeCtx(),
      );
      expect(JSON.parse(clicked.text).success).toBe(true);
      await left;
      expect(awayRequests).toBe(0);
      const afterClick = await toolByName(tools, 'browser_snapshot').run({}, makeCtx());
      expect(toldOnce(clicked, afterClick)).toMatch(/isn’t allowed/);

      // A form sent with Enter.
      snapshot = await open();
      await toolByName(tools, 'browser_type').run(
        { ref: refOf(snapshot, 'textbox', 'Search'), text: 'burrow' },
        makeCtx(),
      );
      left = beacon('left');
      const pressed = await toolByName(tools, 'browser_press').run({ key: 'Enter' }, makeCtx());
      expect(pressed.isError).toBeFalsy();
      await left;
      expect(awayRequests).toBe(0);
      const afterPress = await toolByName(tools, 'browser_get_text').run({}, makeCtx());
      expect(toldOnce(pressed, afterPress)).toMatch(/isn’t allowed/);

      // A frame the page adds stays empty, and the page stays where it was.
      snapshot = await open();
      const framed = beacon('framed');
      await toolByName(tools, 'browser_click').run({ ref: refOf(snapshot, 'button', 'Embed') }, makeCtx());
      await framed;
      expect(awayRequests).toBe(0);
      const still = JSON.parse(
        (await toolByName(tools, 'browser_console').run({ expression: 'location.pathname' }, makeCtx())).text,
      ) as { result: string; blocked_page?: string };
      expect(still.result).toBe('/leave');
      expect(still.blocked_page).toBeUndefined();
    } finally {
      await session.close();
    }
  }, 30_000);

  it('checks every new tab and window the page opens before its first request, and leaves other tabs alone', async () => {
    const tabsBefore = await openTabs();
    const session = new BrowserSession({
      access: { cdpUrl, sites: null, allowPrivateUrls: true },
      resolveHost: refusingResolver,
    });
    const tools = createBrowserTools(session);
    const tool = (name: string) => toolByName(tools, name);
    try {
      const opened = JSON.parse(
        (await tool('browser_navigate').run({ url: `${baseUrl}/windows` }, makeCtx())).text,
      ) as {
        success: boolean;
        snapshot: string;
      };
      expect(opened.success).toBe(true);
      const refOf = (role: string, name: string): string => {
        const line = opened.snapshot.split('\n').find((l) => l.includes(role) && l.includes(name));
        const ref = line ? /ref=(e\d+)/.exec(line)?.[1] : undefined;
        if (!ref) throw new Error(`No ${role} "${name}" in the snapshot`);
        return `@${ref}`;
      };
      // Waits for the window to be checked, or to load anyway; then the tool that started it, or the next look at the
      // page if the check finished after that tool, says what happened.
      const stoppedAfter = async (act: () => Promise<BrowserToolResult>, query: string) => {
        const outcome = Promise.race([checkedElsewhere(), sentElsewhere()]);
        const acted = JSON.parse((await act()).text) as { success: boolean; blocked_page?: string };
        expect(acted.success).toBe(true);
        expect(await outcome).toBe('checked');
        expect(elsewhereRequests).toBe(0);
        const after = JSON.parse((await tool('browser_snapshot').run({}, makeCtx())).text) as {
          blocked_page?: string;
        };
        const note = acted.blocked_page ?? after.blocked_page;
        expect(note).toContain(new URL(elsewhereUrl()).origin);
        expect(note).not.toContain(`?${query}`);
        expect(note).toMatch(/window/);
        expect(acted.blocked_page && after.blocked_page).toBeFalsy();
      };

      // A key press on a button. (Chromium hides a page once it opened a tab, and then holds the next mouse move sent
      // to it for 5 s; keys aren't held.)
      const pressOn = (id: string) => async () => {
        await tool('browser_console').run(
          { expression: `document.getElementById('${id}').focus()` },
          makeCtx(),
        );
        return tool('browser_press').run({ key: 'Enter' }, makeCtx());
      };

      // A link to a new tab, which Chromium opens without a way back to the page.
      await stoppedAfter(
        () => tool('browser_click').run({ ref: refOf('link', 'New tab') }, makeCtx()),
        'tab',
      );
      // The page's own script opening a window.
      await stoppedAfter(pressOn('open-window'), 'window');
      // A window that opens on an allowed page and goes on by itself: checked for as long as it lives.
      await stoppedAfter(pressOn('open-hop'), 'hop');

      // The page the tools drive stays where it was.
      const still = JSON.parse(
        (await tool('browser_console').run({ expression: 'location.pathname' }, makeCtx())).text,
      ) as { result: string };
      expect(still.result).toBe('/windows');

      // A tab someone else opens is none of this turn's business: it loads, unchecked.
      const checksBefore = refusalChecks;
      const loaded = Promise.race([sentElsewhere(), checkedElsewhere()]);
      await fetch(`${cdpUrl}/json/new?${elsewhereUrl()}?outside`, { method: 'PUT' });
      expect(await loaded).toBe('sent');
      expect(refusalChecks).toBe(checksBefore);
    } finally {
      await session.close();
      await closeTabsOpenedSince(tabsBefore);
    }
  }, 30_000);

  it('goes back after a window the page opened was refused, and says the window was stopped', async () => {
    const tabsBefore = await openTabs();
    // The window's check waits until the key press that opened it has returned, so its refusal waits for the
    // next tool: going back.
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = new BrowserSession({
      access: { cdpUrl, sites: null, allowPrivateUrls: true },
      resolveHost: async (host) => {
        if (host === 'localhost') await gate;
        return refusingResolver(host);
      },
    });
    const tools = createBrowserTools(session);
    const tool = (name: string) => toolByName(tools, name);
    try {
      expect(
        (await tool('browser_navigate').run({ url: `${baseUrl}/page2` }, makeCtx())).isError,
      ).toBeFalsy();
      expect(
        (await tool('browser_navigate').run({ url: `${baseUrl}/windows` }, makeCtx())).isError,
      ).toBeFalsy();
      await tool('browser_console').run(
        { expression: "document.getElementById('open-window').focus()" },
        makeCtx(),
      );
      const sentBefore = elsewhereRequests;
      const checked = checkedElsewhere();
      expect((await tool('browser_press').run({ key: 'Enter' }, makeCtx())).isError).toBeFalsy();
      release();
      await checked;
      // The refusal is recorded once the check's answer has gone round; nothing else is waiting.
      await new Promise((resolve) => setImmediate(resolve));

      const back = await tool('browser_back').run({}, makeCtx());
      expect(back.isError).toBeFalsy();
      expect((JSON.parse(back.text) as { blocked_page?: string }).blocked_page).toMatch(/window/);
      const where = JSON.parse(
        (await tool('browser_console').run({ expression: 'location.pathname' }, makeCtx())).text,
      ) as { result: string };
      expect(where.result).toBe('/page2');
      expect(elsewhereRequests).toBe(sentBefore);
    } finally {
      await session.close();
      await closeTabsOpenedSince(tabsBefore);
    }
  }, 30_000);

  it('closes a window of the turn’s it can no longer check after the browser connection was lost', async () => {
    const tabsBefore = await openTabs();
    const realOpen = CdpClient.open;
    const realSend = CdpClient.prototype.send;
    const clients: CdpClient[] = [];
    CdpClient.open = async (...args: Parameters<typeof CdpClient.open>) => {
      const client = await realOpen.apply(CdpClient, args);
      clients.push(client);
      return client;
    };
    // After the reconnect, the check can be put on the page the tools drive and on nothing else. And the list of pages
    // names the window by no address, as Chromium's list can for a moment after a new window's page has loaded.
    let checksLeft = Number.POSITIVE_INFINITY;
    let unnamed: string | undefined;
    CdpClient.prototype.send = function (this: CdpClient, method, params, sessionId, options) {
      if (method === 'Fetch.enable' && sessionId) {
        if (checksLeft <= 0) return Promise.reject(new Error('Fetch.enable made to fail'));
        checksLeft -= 1;
      }
      const sent = realSend.call(this, method, params, sessionId, options) as Promise<
        Record<string, unknown>
      >;
      if (method !== 'Target.getTargets' || !unnamed) return sent as never;
      return sent.then((answer) => ({
        ...answer,
        targetInfos: (answer.targetInfos as { targetId: string }[]).map((t) =>
          t.targetId === unnamed ? { ...t, url: '', title: '' } : t,
        ),
      })) as never;
    } as typeof realSend;
    const session = new BrowserSession({
      access: { cdpUrl, sites: null, allowPrivateUrls: true },
      resolveHost: refusingResolver,
    });
    const tools = createBrowserTools(session);
    const tool = (name: string) => toolByName(tools, name);
    const pages = async () =>
      new Set(
        ((await (await fetch(`${cdpUrl}/json/list`)).json()) as { id: string; type: string }[])
          .filter((t) => t.type === 'page')
          .map((t) => t.id),
      );
    try {
      const opened = JSON.parse(
        (await tool('browser_navigate').run({ url: `${baseUrl}/windows` }, makeCtx())).text,
      ) as { snapshot: string };
      const line = opened.snapshot
        .split('\n')
        .find((l) => l.includes('button') && l.includes('Sign in window'));
      const ref = line ? /ref=(e\d+)/.exec(line)?.[1] : undefined;
      const pagesBefore = await pages();
      const ready = beacon('login-window-ready');
      await tool('browser_click').run({ ref: `@${ref}` }, makeCtx());
      await ready;
      // Known by its id: the list may show a new window's address only after its page has said it loaded.
      const windows = [...(await pages())].filter((id) => !pagesBefore.has(id));
      expect(windows).toHaveLength(1);

      checksLeft = 1;
      unnamed = windows[0];
      clients.at(-1)?.close();
      const after = await tool('browser_console').run({ expression: '1 + 1' }, makeCtx());
      expect(after.isError).toBeFalsy();
      expect(clients).toHaveLength(2);
      await closed(windows);
    } finally {
      CdpClient.open = realOpen;
      CdpClient.prototype.send = realSend;
      await session.close();
      await closeTabsOpenedSince(tabsBefore);
    }
  }, 30_000);

  it('fills a Vault login in a sign-in window the page opened', async () => {
    const tabsBefore = await openTabs();
    const session = new BrowserSession({
      access: {
        cdpUrl,
        sites: null,
        allowPrivateUrls: true,
        loginsSocket,
        logins: [
          {
            entryId: 'vlt_burrow',
            name: 'Burrow',
            origin: baseUrl,
            username: 'mara@example.com',
            otp: false,
          },
        ],
      },
      attemptRef: boundAttemptRef,
      resolveHost: refusingResolver,
    });
    const tools = createBrowserTools(session);
    const tool = (name: string) => toolByName(tools, name);
    try {
      const opened = JSON.parse(
        (await tool('browser_navigate').run({ url: `${baseUrl}/windows` }, makeCtx())).text,
      ) as {
        snapshot: string;
      };
      const line = opened.snapshot
        .split('\n')
        .find((l) => l.includes('button') && l.includes('Sign in window'));
      const ref = line ? /ref=(e\d+)/.exec(line)?.[1] : undefined;
      expect(ref).toBeTruthy();
      const ready = beacon('login-window-ready');
      await tool('browser_click').run({ ref: `@${ref}` }, makeCtx());
      await ready;

      const filled = await tool('browser_vault').run(
        { action: 'fill', handle: 'wb:vlt_burrow' },
        makeCtx({ attemptRef: boundAttemptRef }),
      );
      expect(filled.isError).toBeFalsy();
      expect(filled.text).not.toContain(realPassword);
      expect(JSON.parse(filled.text)).toMatchObject({ success: true, origin: baseUrl });

      // The tools now drive the sign-in window, and the password is in its field.
      const inWindow = JSON.parse(
        (
          await tool('browser_console').run(
            {
              expression:
                "JSON.stringify({ path: location.pathname, length: document.querySelector('[name=password]').value.length })",
            },
            makeCtx(),
          )
        ).text,
      ) as { result: { path: string; length: number } };
      expect(inWindow.result).toEqual({ path: '/login-window', length: realPassword.length });
    } finally {
      await session.close();
      await closeTabsOpenedSince(tabsBefore);
    }
  }, 30_000);

  it('fills a real Vault login and OTP into Chromium without ever exposing the secrets, and honours Stop', async () => {
    const session = new BrowserSession({
      access: {
        cdpUrl,
        sites: null,
        allowPrivateUrls: true,
        loginsSocket,
        logins: [
          {
            entryId: 'vlt_burrow',
            name: 'Burrow',
            origin: baseUrl,
            username: 'mara@example.com',
            otp: true,
          },
        ],
      },
      attemptRef: boundAttemptRef,
    });
    const tools = createBrowserTools(session);
    try {
      await toolByName(tools, 'browser_navigate').run({ url: `${baseUrl}/login` }, makeCtx());

      // Refused with another attemptRef.
      const badRef = await toolByName(tools, 'browser_vault').run(
        { action: 'fill', handle: 'wb:vlt_burrow' },
        makeCtx({ attemptRef: 'digger-att-wrong-ref' }),
      );
      expect(badRef.isError).toBe(true);

      // Succeeds with bound attemptRef and never exposes the password.
      const filled = await toolByName(tools, 'browser_vault').run(
        { action: 'fill', handle: 'wb:vlt_burrow' },
        makeCtx({ attemptRef: boundAttemptRef }),
      );
      expect(filled.isError).toBeFalsy();
      expect(filled.text).not.toContain(realPassword);
      expect(JSON.parse(filled.text)).toMatchObject({
        success: true,
        filled_fields: 2,
        origin: baseUrl,
        identifier_filled: true,
      });

      // Verify password actually landed in Chromium's DOM.
      const lenRes = JSON.parse(
        (
          await toolByName(tools, 'browser_console').run(
            { expression: "document.querySelector('[name=password]').value.length" },
            makeCtx(),
          )
        ).text,
      ) as { result: number };
      expect(lenRes.result).toBe(realPassword.length);

      // Even if the page copies the password into visible text, get_text and snapshot scrub it completely!
      await toolByName(tools, 'browser_console').run(
        { expression: "document.getElementById('echo').click(); true" },
        makeCtx(),
      );
      const leakedText = (await toolByName(tools, 'browser_get_text').run({}, makeCtx())).text;
      const leakedSnap = (await toolByName(tools, 'browser_snapshot').run({ full: true }, makeCtx())).text;
      const leakedEval = (
        await toolByName(tools, 'browser_console').run(
          { expression: "document.querySelector('[name=password]').value" },
          makeCtx(),
        )
      ).text;
      expect(leakedText).not.toContain(realPassword);
      expect(leakedSnap).not.toContain(realPassword);
      expect(leakedEval).not.toContain(realPassword);

      // OTP fill on /otp page.
      await toolByName(tools, 'browser_navigate').run({ url: `${baseUrl}/otp` }, makeCtx());
      const otpRes = await toolByName(tools, 'browser_vault').run(
        { action: 'enter_code', handle: 'wb:vlt_burrow' },
        makeCtx({ attemptRef: boundAttemptRef }),
      );
      expect(otpRes.isError).toBeFalsy();
      expect(otpRes.text).not.toContain(realOtp);
      const otpLen = JSON.parse(
        (
          await toolByName(tools, 'browser_console').run(
            { expression: "document.querySelector('[name=otp]').value.length" },
            makeCtx(),
          )
        ).text,
      ) as { result: number };
      expect(otpLen.result).toBe(realOtp.length);

      // Stop aborts a hanging navigation immediately once the request hits /slow.
      const stopCtrl = new AbortController();
      let slowResolve: (() => void) | null = null;
      const slowStarted = new Promise<void>((resolve) => {
        slowResolve = resolve;
      });
      onSlowRequest = () => slowResolve?.();
      const slowNav = toolByName(tools, 'browser_navigate').run(
        { url: `${baseUrl}/slow` },
        makeCtx({ signal: stopCtrl.signal }),
      );
      await slowStarted;
      stopCtrl.abort();
      const slowRes = await slowNav;
      expect(slowRes.isError).toBe(true);
      expect(JSON.parse(slowRes.text).error).toBe('Cancelled.');
    } finally {
      await session.close();
    }
    // Chromium process itself is still alive after session close (pod owns Chromium).
    expect(chromiumProc?.exitCode).toBeNull();
  }, 30_000);
});
