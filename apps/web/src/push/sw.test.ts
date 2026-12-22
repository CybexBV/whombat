import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { homePushText, pushText } from '@whombat/client/managed';
import { APP_LINK_PATHS } from '@whombat/protocol';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { HOME_WEB_PAGES, webProductOfPath } from '../install/webProduct';

/** An open window of this origin (or another), as `clients.matchAll` gives it. */
interface Page {
  url: string;
  postMessage: ReturnType<typeof vi.fn>;
  focus?: Mock<() => Promise<Page>>;
  navigate?: ReturnType<typeof vi.fn>;
}

/** A live page acknowledges a tap. A stale page declines it. */
function page(path: string, origin = 'https://app.example', controlled = true): Page {
  const self: Page = {
    url: `${origin}${path}`,
    postMessage: vi.fn((_message, ports?: MessagePort[]) => {
      const port = ports?.[0];
      if (!port) return;
      port.postMessage(controlled ? 'accepted' : 'declined');
      port.close();
    }),
    navigate: vi.fn(),
  };
  self.focus = vi.fn(async () => self);
  return self;
}

/** `public/sw.js` in a fake worker scope: what it shows and closes for a push (AP-808). */
function worker(url = '/sw.js', saved?: Map<string, Response>) {
  const listeners = new Map<string, (event: unknown) => void>();
  const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
  const pages: Page[] = [];
  const opened: string[] = [];
  const open = [{ tag: 't:thread', close: vi.fn() }];
  // Chromium grants a notification click one window interaction, spent even if focus fails.
  let canInteract = false;
  function useInteraction() {
    if (!canInteract) throw new DOMException('Window interaction denied', 'InvalidAccessError');
    canInteract = false;
  }
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      },
      getNotifications: async ({ tag }: { tag: string }) => open.filter((n) => n.tag === tag),
    },
    location: { origin: 'https://app.example', href: `https://app.example${url}` },
    clients: {
      matchAll: async () =>
        pages.map((page) => {
          const focus = page.focus;
          if (!focus) return page;
          return {
            ...page,
            focus: async () => {
              useInteraction();
              return focus();
            },
          };
        }),
      openWindow: async (url: string) => {
        useInteraction();
        opened.push(url);
        return null;
      },
      claim: vi.fn(async () => {}),
    },
    skipWaiting: vi.fn(async () => {}),
  };
  const cache = {
    match: async (key: string) => {
      // Cache.match gives each reader its own body. Leave an unread copy for the next one.
      const hit = saved?.get(key);
      if (hit) saved?.set(key, hit.clone());
      return hit;
    },
    put: async (key: string, value: Response) => saved?.set(key, value),
  };
  const source = readFileSync(resolve(import.meta.dirname, '../../public/sw.js'), 'utf8');
  runInNewContext(source, {
    self,
    Date,
    Object,
    Response,
    caches: saved && { open: async () => cache },
    URL,
    encodeURIComponent,
    MessageChannel,
    setTimeout,
    clearTimeout,
  });
  const push = async (payload: unknown) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get('push')?.({
      data: { json: () => payload },
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
  };
  const message = async (data: unknown) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get('message')?.({
      data,
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
  };
  /** Taps a notification that carries `data`, as the browser does. */
  const click = async (data: unknown) => {
    let done: Promise<unknown> = Promise.resolve();
    const close = vi.fn();
    canInteract = true;
    listeners.get('notificationclick')?.({
      notification: { data, close },
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
    canInteract = false;
    return close;
  };
  /** Starts the lifecycle event `type` (`install`, `activate`). */
  const lifecycle = async (type: string) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get(type)?.({
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
  };
  return { push, message, click, lifecycle, shown, open, opened, source, pages, self, cache };
}

function pauseCacheOperation() {
  let start!: () => void;
  let finish!: () => void;
  const started = new Promise<void>((ready) => {
    start = ready;
  });
  const hold = new Promise<void>((done) => {
    finish = done;
  });
  return {
    started,
    finish,
    wait() {
      start();
      return hold;
    },
  };
}

/** Hold just the first reader. Other tabs can finish a separate lookup in the same cache. */
function slowEntry(value: unknown) {
  const response = new Response(JSON.stringify(value));
  const read = pauseCacheOperation();
  vi.spyOn(response, 'json').mockImplementationOnce(async () => {
    await read.wait();
    return value;
  });
  return { response, ...read };
}

describe('the web push worker', () => {
  it('has exactly the shared words per kind, in English and Dutch', () => {
    // The worker can't import the shared package, so its copies are read from its source.
    const { source } = worker();
    for (const [name, words] of [
      ['GENERIC_TEXT', pushText()],
      ['GENERIC_TEXT_NL', pushText('nl-NL')],
      ['HOME_TEXT', homePushText()],
      ['HOME_TEXT_NL', homePushText('nl-NL')],
    ] as const) {
      const start = source.indexOf(`const ${name} `);
      const block = source.slice(start, source.indexOf('};', start) + 2);
      const found = Object.fromEntries(
        [...block.matchAll(/(\w+): '([^']+)'/g)].map((m) => [m[1] as string, m[2] as string]),
      );
      expect(found, name).toEqual(words);
    }
  });

  it('shows a managed push’s preview under its tag, quietly replacing the one before', async () => {
    const w = worker();
    await w.push({
      title: 'Hazel in #general',
      body: 'The deploy is done.',
      kind: 'message',
      ref: 'r1',
      tag: 't:thread',
    });
    expect(w.shown).toEqual([
      {
        title: 'Hazel in #general',
        options: expect.objectContaining({
          body: 'The deploy is done.',
          tag: 't:thread',
          renotify: false,
          data: { path: '/?push=message&ref=r1', product: 'whombat' },
        }),
      },
    ]);
  });

  it('says what kind it is when there is no preview (control’s fixed text)', async () => {
    const w = worker();
    await w.push({ title: 'Whombat', body: 'Whombat needs you', kind: 'run', ref: 'r2' });
    await w.push({ title: 'Whombat', body: 'Whombat needs you', kind: 'odd', ref: 'r3' });
    expect(w.shown.map((s) => [s.title, s.options.body, s.options.tag])).toEqual([
      ['Whombat', 'An agent has news about a run', 'r2'],
      ['Whombat', 'Whombat needs you', 'r3'],
    ]);
  });

  it('closes the notification with the tag on clear and shows nothing', async () => {
    const w = worker();
    await w.push({
      title: 'Whombat',
      body: 'Whombat needs you',
      kind: 'approval',
      ref: 'r4',
      tag: 't:thread',
      clear: true,
    });
    expect(w.shown).toEqual([]);
    expect(w.open[0]?.close).toHaveBeenCalledOnce();
  });
});

describe('a push without a preview', () => {
  const secret = { title: 'Mara in #payroll', body: 'Salaries go up 12% in March' };

  for (const [url, language] of [
    ['/sw.js', 'en'],
    ['/sw.js?lang=nl', 'nl'],
  ] as const) {
    const lines = language === 'nl' ? pushText('nl-NL') : pushText();

    it(`never shows the managed push’s preview (${language})`, async () => {
      const w = worker(url);
      await w.push({ ...secret, kind: 'message', ref: 'r1', preview: false });
      await w.push({ ...secret, kind: 'approval', ref: 'r2', generic: true });
      // Control's fixed English text from before the flag counts as no preview too.
      await w.push({ title: 'Whombat', body: 'Whombat needs you', kind: 'run', ref: 'r3' });
      expect(w.shown.map((s) => [s.title, s.options.body])).toEqual([
        ['Whombat', lines.message],
        ['Whombat', lines.approval],
        ['Whombat', lines.run],
      ]);
      expect(JSON.stringify(w.shown)).not.toContain('Salaries');
    });

    it(`never shows the box’s own push’s preview (${language})`, async () => {
      const w = worker(url);
      await w.push({
        ...secret,
        kind: 'mention',
        path: '/c/general',
        notificationId: 'n1',
        burrow: 'b',
        preview: false,
      });
      await w.push({
        ...secret,
        kind: 'needs_you',
        path: '/inbox',
        notificationId: 'n2',
        burrow: 'b',
        preview: false,
      });
      expect(w.shown.map((s) => [s.title, s.options.body, s.options.data])).toEqual([
        ['Whombat', lines.mention, { path: '/c/general' }],
        ['Whombat', lines.approval, { path: '/inbox' }],
      ]);
      expect(JSON.stringify(w.shown)).not.toContain('Mara');
      expect(JSON.stringify(w.shown)).not.toContain('Salaries');
    });
  }

  it('groups the box’s own kinds like the box and the Android app do', async () => {
    const w = worker();
    const kinds = [
      'needs_you',
      'approval_updated',
      'mention',
      'reply',
      'direct',
      'agent_update',
      'run_progress',
      'odd',
    ];
    for (const kind of kinds) {
      await w.push({ ...secret, kind, path: '/inbox', notificationId: kind, burrow: 'b', preview: false });
    }
    expect(w.shown.map((s) => s.options.body)).toEqual([
      pushText().approval,
      pushText().approval,
      pushText().mention,
      pushText().message,
      pushText().message,
      pushText().message,
      pushText().run,
      pushText().generic,
    ]);
  });

  it('falls back to English for a language it has no lines for', async () => {
    const w = worker('/sw.js?lang=fr');
    await w.push({ ...secret, kind: 'message', ref: 'r1', preview: false });
    expect(w.shown.map((s) => s.options.body)).toEqual([pushText().message]);
  });

  it('shows the box’s own push as it came when previews are on', async () => {
    const w = worker();
    await w.push({ ...secret, kind: 'mention', path: '/c/general', notificationId: 'n3', burrow: 'b' });
    expect(w.shown.map((s) => [s.title, s.options.body, s.options.badge])).toEqual([
      [secret.title, secret.body, '/badge-96.png'],
    ]);
  });

  it('carries `from` in click URL and prefixes the Whombat name only when previews are enabled', async () => {
    const w = worker();
    const fromCode = 'ABCDEFGHIJKLMNOPQRSTUV';
    await w.message({ type: 'whombats', names: { [fromCode]: 'Helpdesk' } });

    await w.push({
      title: 'Dusty in #support',
      body: 'New ticket waiting.',
      kind: 'approval',
      ref: 'r10',
      from: fromCode,
    });
    expect(w.shown[0]).toEqual({
      title: 'Helpdesk · Dusty in #support',
      options: expect.objectContaining({
        body: 'New ticket waiting.',
        data: { path: `/?push=approval&ref=r10&from=${fromCode}`, product: 'whombat' },
      }),
    });

    // When previews are off, never leak the Whombat name, while still routing via `from`.
    await w.push({
      title: 'Dusty in #support',
      body: 'Secret ticket',
      kind: 'approval',
      ref: 'r11',
      from: fromCode,
      preview: false,
    });
    expect(w.shown[1]).toEqual({
      title: 'Whombat',
      options: expect.objectContaining({
        body: pushText().approval,
        data: { path: `/?push=approval&ref=r11&from=${fromCode}`, product: 'whombat' },
      }),
    });
  });

  it('shows only a known sender’s local PNG, on a preview, until replaced or forgotten', async () => {
    const w = worker();
    const books = 'ABCDEFGHIJKLMNOPQRSTUV';
    const lab = 'BCDEFGHIJKLMNOPQRSTUVW';
    const alert = { title: 'Penny', body: 'Filed.', kind: 'message', ref: 'r20', from: books };
    const first = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    const next = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUA==';
    const update = (name: string, icon: string) =>
      w.message({ type: 'whombats', names: { [books]: name }, icons: { [books]: icon, [lab]: icon } });
    await update('Books', first);
    await w.push(alert);
    await w.push({ ...alert, preview: false });
    await w.push({ ...alert, generic: true });
    await w.push({ ...alert, from: lab });
    await update('Office', next);
    await w.push(alert);
    await w.message({ type: 'whombats', names: { [books]: 'Office' } });
    await w.push(alert);
    await w.message({ type: 'whombats', names: {}, icons: {} });
    await w.push(alert);
    expect(w.shown.map(({ title, options }) => [title, options.icon])).toEqual([
      ['Books · Penny', first],
      ['Whombat', '/icon-192.png'],
      ['Whombat', '/icon-192.png'],
      ['Penny', '/icon-192.png'],
      ['Office · Penny', next],
      ['Office · Penny', '/icon-192.png'],
      ['Penny', '/icon-192.png'],
    ]);
  });

  it('rejects remote, local, legacy, malformed and oversized icon URLs from pages and pushes', async () => {
    const w = worker();
    const from = 'ABCDEFGHIJKLMNOPQRSTUV';
    for (const icon of [
      'https://elsewhere.example/a.webp',
      '/assets/../secret.png',
      '/assets/penny-idle.webp',
      'data:image/svg+xml,<svg/>',
      'data:image/png;base64,invalid',
      `data:image/png;base64,iVBORw0KGgo${'a'.repeat(32768)}`,
    ]) {
      await w.message({ type: 'whombats', names: { [from]: 'Office' }, icons: { [from]: icon } });
      await w.push({ title: 'Mara', kind: 'message', ref: 'r30', from, icon });
      expect(w.shown.at(-1)?.options.icon).toBe('/icon-192.png');
    }
  });

  it('a fresh worker restores local previews and a late cache read cannot undo sign-out', async () => {
    const saved = new Map<string, Response>();
    const from = 'ABCDEFGHIJKLMNOPQRSTUV';
    const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    const push = { title: 'Mara', kind: 'message', ref: 'r31', from };
    await worker('/sw.js', saved).message({
      type: 'whombats',
      names: { [from]: 'Lab' },
      icons: { [from]: icon },
    });
    const fresh = worker('/sw.js', saved);
    await fresh.push(push);
    expect(fresh.shown[0]?.title).toBe('Lab · Mara');
    expect(fresh.shown[0]?.options.icon).toBe(icon);

    let finish!: () => void;
    let reading!: () => void;
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const old = saved.get('/__whombat-whombats');
    if (!old) throw new Error('Missing saved names');
    vi.spyOn(old, 'json').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ [from]: 'Lab' });
          reading();
        }),
    );
    const waking = worker('/sw.js', saved);
    const pending = waking.push(push);
    await started;
    await waking.message({ type: 'whombats', names: {}, icons: {} });
    finish();
    await pending;
    expect(waking.shown[0]?.title).toBe('Mara');
    expect(waking.shown[0]?.options.icon).toBe('/icon-192.png');
  });

  it('drops the name too if sign-out happens while reading the personal mark', async () => {
    const from = 'ABCDEFGHIJKLMNOPQRSTUV';
    const icons = slowEntry({ [from]: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' });
    const w = worker(
      '/sw.js',
      new Map([
        ['/__whombat-whombats', new Response(JSON.stringify({ [from]: 'Lab' }))],
        ['/__whombat-whombat-icons', icons.response],
      ]),
    );
    const pending = w.push({ title: 'Mara', kind: 'message', ref: 'r32', from });
    await icons.started;
    await w.message({ type: 'whombats', names: {}, icons: {} });
    icons.finish();
    await pending;
    expect(w.shown[0]?.title).toBe('Mara');
    expect(w.shown[0]?.options.icon).toBe('/icon-192.png');
  });

  it('only uses sender labels from the list, even for a code matching an inherited property', async () => {
    const w = worker();
    await w.message({ type: 'whombats', names: {}, icons: {} });
    await w.push({ title: 'Mara', kind: 'message', ref: 'r34', from: '__defineGetter__' });
    expect(w.shown[0]?.title).toBe('Mara');
    expect(w.shown[0]?.options.icon).toBe('/icon-192.png');
  });

  it('clears previews immediately and keeps them cleared after an older write finishes', async () => {
    const saved = new Map<string, Response>();
    const w = worker('/sw.js', saved);
    const from = 'ABCDEFGHIJKLMNOPQRSTUV';
    const push = { title: 'Mara', kind: 'message', ref: 'r33', from };
    const write = pauseCacheOperation();
    vi.spyOn(w.cache, 'put').mockImplementationOnce(async (key, value) => {
      await write.wait();
      return saved.set(key, value);
    });
    const storing = w.message({ type: 'whombats', names: { [from]: 'Lab' } });
    await write.started;
    const clearing = w.message({ type: 'whombats', names: {}, icons: {} });
    await w.push(push);
    expect(w.shown[0]?.title).toBe('Mara');
    write.finish();
    await Promise.all([storing, clearing]);
    const fresh = worker('/sw.js', saved);
    await fresh.push(push);
    expect(fresh.shown[0]?.title).toBe('Mara');
  });
});

describe('a home’s push without a preview', () => {
  const linden = 'ABCDEFGHIJKLMNOPQRSTUV';
  const office = 'BCDEFGHIJKLMNOPQRSTUVW';
  const boxProblem = { kind: 'backup', ref: 'r40', from: linden, preview: false };

  it.each(['en', 'nl'])('handles older per-kind pushes and explicit previews in %s', async (language) => {
    const w = worker(`/sw.js?lang=${language}`);
    const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    await w.message({ type: 'whombats', names: { [office]: 'Office' }, icons: { [office]: icon } });
    await w.message({ type: 'homes', homes: [linden] });
    for (const kind of ['backup', 'security', 'run', 'update'] as const) {
      const alert = { title: 'Whombat', body: pushText()[kind], kind, ref: kind };
      await w.push({ ...alert, from: linden });
      await w.push({ ...alert, from: office });
      // A real preview can happen to say the same words as an old generic push.
      await w.push({ ...alert, from: office, preview: true });
      expect(w.shown.slice(-3).map((s) => [s.title, s.options.body, s.options.icon])).toEqual([
        ['Whombat Home', homePushText(language)[kind], '/home-icon-192.png'],
        ['Whombat', pushText(language)[kind], '/icon-192.png'],
        ['Office · Whombat', alert.body, icon],
      ]);
    }
  });

  it('says a home’s words with the house, never “your Whombat”, with one box too', async () => {
    const w = worker();
    await w.message({ type: 'homes', homes: [linden] });
    await w.push(boxProblem);
    await w.push({ ...boxProblem, kind: 'mention', ref: 'r41' });
    // A Whombat's push without a preview keeps its own words.
    await w.push({ ...boxProblem, from: office, ref: 'r42' });
    expect(w.shown.map((s) => [s.title, s.options.body, s.options.icon, s.options.badge])).toEqual([
      ['Whombat Home', homePushText().backup, '/home-icon-192.png', '/home-badge-96.png'],
      ['Whombat Home', homePushText().generic, '/home-icon-192.png', '/home-badge-96.png'],
      ['Whombat', pushText().backup, '/icon-192.png', '/badge-96.png'],
    ]);
    // The tap opens Home's pages, which open the home by the code it came with.
    expect(w.shown[0]?.options.data).toEqual({
      path: `/homebox?push=backup&ref=r40&from=${linden}`,
      product: 'home',
    });
    expect(w.shown[2]?.options.data).toEqual({
      path: `/?push=backup&ref=r42&from=${office}`,
      product: 'whombat',
    });
  });

  it('tells the open pages something new shows, so they count what waits on each box again', async () => {
    const w = worker();
    const page = { url: 'https://app.example/', postMessage: vi.fn() };
    w.pages.push(page);
    await w.push(boxProblem);
    expect(page.postMessage).toHaveBeenCalledWith({ type: 'shown', ref: expect.any(String) });
  });

  it('names the home when the person has more than one box, in Dutch too', async () => {
    const w = worker('/sw.js?lang=nl');
    await w.message({ type: 'homes', homes: [linden] });
    await w.message({ type: 'whombats', names: { [linden]: 'Linden Lane', [office]: 'Office' } });
    await w.push({ ...boxProblem, kind: 'update' });
    expect(w.shown.map((s) => [s.title, s.options.body])).toEqual([
      ['Linden Lane', homePushText('nl-NL').update],
    ]);
  });

  it('updates only Home names, even on a fresh worker with a mixed cache', async () => {
    const saved = new Map<string, Response>();
    const cabin = 'CDEFGHIJKLMNOPQRSTUVWX';
    const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    const old = worker('/sw.js', saved);
    await old.message({ type: 'homes', homes: [linden] });
    await old.message({
      type: 'whombats',
      names: { [office]: 'Office', [linden]: 'Old name' },
      icons: { [office]: icon, [linden]: '/home-icon-192.png' },
    });
    const fresh = worker('/sw.js', saved);
    await fresh.message({
      type: 'homes',
      homes: [linden, cabin],
      names: { [linden]: 'Linden Lane', [cabin]: 'Cabin', [office]: 'Not a home' },
    });
    const message = { kind: 'message', ref: 'r50', title: 'Mara', from: office };
    await fresh.push(boxProblem);
    await fresh.push({ ...message, from: cabin });
    await fresh.push(message);
    await fresh.push({ ...message, preview: false });
    expect(fresh.shown.map(({ title, options }) => [title, options.icon])).toEqual([
      ['Linden Lane', '/home-icon-192.png'],
      ['Cabin · Mara', '/home-icon-192.png'],
      ['Office · Mara', icon],
      ['Whombat', '/icon-192.png'],
    ]);

    await fresh.message({ type: 'homes', homes: [cabin], names: { [cabin]: 'Lake' } });
    const again = worker('/sw.js', saved);
    await again.push({ ...message, from: linden });
    await again.push({ ...boxProblem, from: cabin });
    await again.push(message);
    expect(again.shown.map(({ title, options }) => [title, options.icon])).toEqual([
      ['Mara', '/icon-192.png'],
      ['Lake', '/home-icon-192.png'],
      ['Office · Mara', icon],
    ]);
  });

  it('can read the existing Home cache after an initial miss', async () => {
    const saved = new Map<string, Response>();
    const w = worker('/sw.js', saved);
    await w.push(boxProblem);
    saved.set('/__whombat-homes', new Response(JSON.stringify([linden])));
    saved.set('/__whombat-whombats', new Response(JSON.stringify({ [linden]: 'Linden Lane' })));
    await w.push(boxProblem);
    expect(w.shown.map(({ title }) => title)).toEqual(['Whombat', 'Linden Lane']);
  });

  it('names subscribed homes on their own and returns to a generic title with one left', async () => {
    const w = worker();
    const cabin = 'CDEFGHIJKLMNOPQRSTUVWX';
    const names = { [linden]: 'Linden Lane', [cabin]: 'Cabin' };
    await w.message({ type: 'homes', homes: [linden, cabin], names });
    await w.push(boxProblem);
    await w.push({ ...boxProblem, from: cabin });
    await w.message({ type: 'homes', homes: [linden], names: { [linden]: names[linden] } });
    await w.push(boxProblem);
    await w.push({ kind: 'run', ref: 'r51', from: cabin, title: 'Door' });
    expect(w.shown.map(({ title }) => title)).toEqual(['Linden Lane', 'Cabin', 'Whombat Home', 'Door']);
  });

  it.each(['codes', 'names'])(
    'uses the saved pair when two tabs remove a home during a slow read of %s',
    async (entry) => {
      const cabin = 'CDEFGHIJKLMNOPQRSTUVWX';
      const homes = [linden, cabin];
      const names = { [linden]: 'Linden Lane', [cabin]: 'Cabin' };
      const slow = slowEntry(entry === 'codes' ? homes : names);
      const saved = new Map([
        ['/__whombat-homes', entry === 'codes' ? slow.response : new Response(JSON.stringify(homes))],
        ['/__whombat-whombats', entry === 'names' ? slow.response : new Response(JSON.stringify(names))],
      ]);
      // Older workers saved just the codes and names. Exercise a current cache too.
      if (entry === 'names') {
        const icons = { [linden]: '/home-icon-192.png', [cabin]: '/home-icon-192.png' };
        saved.set('/__whombat-whombat-icons', new Response(JSON.stringify(icons)));
      }
      const w = worker('/sw.js', saved);
      const update = { type: 'homes', homes: [linden], names: { [linden]: names[linden] } };
      const first = w.message(update);
      await slow.started;
      await w.message(update);
      slow.finish();
      await first;

      expect(await saved.get('/__whombat-whombat-icons')?.clone().json()).toEqual({});
      for (const current of [w, worker('/sw.js', saved)]) {
        await current.push(boxProblem);
        await current.push({ kind: 'run', ref: 'r51', from: cabin, title: 'Door' });
        expect(current.shown.map(({ title, options }) => [title, options.icon])).toEqual([
          ['Whombat Home', '/home-icon-192.png'],
          ['Door', '/icon-192.png'],
        ]);
      }
    },
  );

  it('routes immediately and accepts a complete list while the previous names are still loading', async () => {
    const old = slowEntry({ [linden]: 'Old name' });
    const saved = new Map([['/__whombat-whombats', old.response]]);
    const w = worker('/sw.js', saved);
    const first = w.message({ type: 'homes', homes: [linden], names: { [linden]: 'Linden Lane' } });
    await old.started;
    await w.push(boxProblem);
    expect(w.shown[0]?.title).toBe('Whombat Home');
    expect(w.shown[0]?.options.data).toEqual({
      path: `/homebox?push=backup&ref=r40&from=${linden}`,
      product: 'home',
    });

    const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    await w.message({
      type: 'whombats',
      names: { [office]: 'Office', [linden]: 'Terrace' },
      icons: { [office]: icon, [linden]: '/home-icon-192.png' },
    });
    const fresh = worker('/sw.js', saved);
    await fresh.push(boxProblem);
    expect(fresh.shown[0]?.title).toBe('Terrace');
    old.finish();
    await first;
    await w.push(boxProblem);
    const alert = { kind: 'message', ref: 'r53', from: office, title: 'Mara' };
    await w.push(alert);
    await w.push({ ...alert, preview: false });
    expect(w.shown.slice(1).map(({ title, options }) => [title, options.icon])).toEqual([
      ['Terrace', '/home-icon-192.png'],
      ['Office · Mara', icon],
      ['Whombat', '/icon-192.png'],
    ]);
  });

  it('keeps the mixed list’s single named home when only Home has a push address', async () => {
    const w = worker();
    await w.message({ type: 'homes', homes: [linden] });
    await w.message({
      type: 'whombats',
      names: { [linden]: 'Linden Lane' },
      icons: { [linden]: '/home-icon-192.png' },
    });
    await w.message({ type: 'homes', homes: [linden], names: { [linden]: 'Linden Terrace' } });
    await w.push(boxProblem);
    expect(w.shown[0]?.title).toBe('Linden Terrace');
  });

  it('does not repopulate the cache if a Home update finishes after sign-out', async () => {
    const old = new Response();
    let finish!: () => void;
    const started = new Promise<void>((ready) => {
      vi.spyOn(old, 'json').mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ [office]: 'Office' });
            ready();
          }),
      );
    });
    const saved = new Map([['/__whombat-whombats', old]]);
    const w = worker('/sw.js', saved);
    const updating = w.message({ type: 'homes', homes: [linden], names: { [linden]: 'Linden Lane' } });
    await started;
    await w.message({ type: 'whombats', names: {}, icons: {} });
    await w.message({ type: 'homes', homes: [] });
    finish();
    await updating;
    const fresh = worker('/sw.js', saved);
    await fresh.push(boxProblem);
    await fresh.push({ kind: 'message', ref: 'r52', title: 'Mara', from: office });
    expect(fresh.shown.map(({ title }) => title)).toEqual(['Whombat', 'Mara']);
  });

  it('keeps a home’s preview as it came, and forgets the homes when the page sends none', async () => {
    const w = worker();
    await w.message({ type: 'homes', homes: [linden, 'not a code', 7] });
    await w.push({ title: 'Front door', body: 'Opened at 22:10', kind: 'run', ref: 'r43', from: linden });
    await w.message({ type: 'homes', homes: [] });
    await w.push({ ...boxProblem, ref: 'r44' });
    expect(w.shown.map((s) => [s.title, s.options.body, s.options.icon, s.options.badge])).toEqual([
      // A home's push is Home's, with the house and Home's badge, also with its preview.
      ['Front door', 'Opened at 22:10', '/home-icon-192.png', '/home-badge-96.png'],
      ['Whombat', pushText().backup, '/icon-192.png', '/badge-96.png'],
    ]);
  });

  it('keeps the house on a Home preview even if an old mark is still saved for its code', async () => {
    const w = worker();
    await w.message({ type: 'homes', homes: [linden] });
    await w.message({
      type: 'whombats',
      names: { [linden]: 'Linden Lane' },
      icons: { [linden]: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' },
    });
    await w.push({ title: 'Front door', kind: 'run', ref: 'r45', from: linden });
    expect(w.shown[0]?.title).toBe('Linden Lane · Front door');
    expect(w.shown[0]?.options.icon).toBe('/home-icon-192.png');
  });

  it('carries Home’s small mark: the file Home’s Android notifications use, served beside Whombat’s', () => {
    const publicDir = resolve(import.meta.dirname, '../../public');
    const badge = readFileSync(resolve(publicDir, 'home-badge-96.png'));
    expect(badge).toEqual(
      readFileSync(resolve(import.meta.dirname, '../../../mobile/assets/home-notification-icon.png')),
    );
    expect([badge.readUInt32BE(16), badge.readUInt32BE(20)]).toEqual([96, 96]);
    expect(badge).not.toEqual(readFileSync(resolve(publicDir, 'badge-96.png')));
  });
});

describe('the browser’s time limit after a notification click', () => {
  const path = `/?push=message&ref=${'r'.repeat(22)}&from=ABCDEFGHIJKLMNOPQRSTUV`;
  const delayed = <T>(value: T, ms: number) => new Promise<T>((done) => setTimeout(() => done(value), ms));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shares one deadline across a slow lookup, a decline and a tab that never replies', async () => {
    const w = worker();
    const lookup = w.self.clients.matchAll;
    vi.spyOn(w.self.clients, 'matchAll').mockImplementation(async () => delayed(await lookup(), 80));
    const pairing = page('/appliances/claim');
    pairing.postMessage.mockImplementation(() => {});
    const sleeping = page('/chat');
    const offered = new Promise<void>((ready) => {
      sleeping.postMessage.mockImplementation(() => ready());
    });
    const other = page('/inbox');
    w.pages.push(pairing, sleeping, other);

    const start = Date.now();
    const click = w.click({ path: `${path}&next=/login#token=secret` });
    await vi.advanceTimersByTimeAsync(120);
    expect(pairing.focus).not.toHaveBeenCalled();
    const [first, [reply]] = pairing.postMessage.mock.calls[0] ?? [];
    reply.postMessage('declined');
    reply.close();
    await Promise.race([offered, click]);
    expect(sleeping.postMessage).toHaveBeenCalledOnce();
    const until = sleeping.postMessage.mock.calls[0]?.[0].until;
    expect(until).toBe(first.until);
    expect(until).toBe(start + 350);
    await vi.advanceTimersByTimeAsync(279);
    expect(w.opened).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.opened).toEqual([path]);
    expect(await click).toHaveBeenCalledOnce();
    expect(other.postMessage).not.toHaveBeenCalled();
    for (const tab of [pairing, sleeping, other]) {
      expect(tab.focus).not.toHaveBeenCalled();
      expect(tab.navigate).not.toHaveBeenCalled();
    }
  });

  it('lets the start page resolve an old sender if reading the Home codes stalls', async () => {
    const homes = new Response();
    vi.spyOn(homes, 'json').mockImplementation(() => delayed(['ABCDEFGHIJKLMNOPQRSTUV'], 800));
    const w = worker('/sw.js', new Map([['/__whombat-homes', homes]]));
    const lookup = vi.spyOn(w.self.clients, 'matchAll');
    const click = w.click({ path });
    await vi.advanceTimersByTimeAsync(400);
    expect(w.opened).toEqual([path]);
    await click;
    await vi.advanceTimersByTimeAsync(400);
    expect(lookup).not.toHaveBeenCalled();
    expect(w.opened).toEqual([path]);
  });

  it('opens once, on time, when window lookup stalls', async () => {
    const w = worker();
    const tab = page('/homebox/k1');
    w.pages.push(tab);
    vi.spyOn(w.self.clients, 'matchAll').mockImplementation(() => delayed(w.pages, 800));

    const home = `/homebox${path.slice(1)}`;
    const click = w.click({ product: 'home', path: home });
    await vi.advanceTimersByTimeAsync(400);
    expect(w.opened).toEqual([home]);
    await click;
    await vi.advanceTimersByTimeAsync(800);
    expect(tab.focus).not.toHaveBeenCalled();
    expect(tab.postMessage).not.toHaveBeenCalled();
    expect(tab.navigate).not.toHaveBeenCalled();
    expect(w.opened).toEqual([home]);
  });

  it('honours an acceptance already in transit and stops waiting for focus at the same deadline', async () => {
    const w = worker();
    const tab = page('/chat');
    w.pages.push(tab);
    tab.postMessage.mockImplementation(() => {});
    const focusing = new Promise<void>((ready) => {
      tab.focus?.mockImplementation(() => {
        ready();
        return delayed(tab, 800);
      });
    });
    const open = vi.spyOn(w.self.clients, 'openWindow');
    const start = Date.now();
    const click = w.click({ path });
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.focus).not.toHaveBeenCalled();
    const [{ until }, [reply]] = tab.postMessage.mock.calls[0] ?? [];
    await vi.advanceTimersByTimeAsync(until - Date.now() + 1);
    expect(tab.focus).not.toHaveBeenCalled();
    reply.postMessage('accepted');
    reply.close();
    await Promise.race([focusing, click]);
    await vi.advanceTimersByTimeAsync(start + 400 - Date.now());
    expect(await click).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(tab.focus).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  });

  it('opens a new window instead of offering an expired tap after a late decline', async () => {
    const w = worker();
    const first = page('/chat');
    const next = page('/inbox');
    w.pages.push(first, next);
    first.postMessage.mockImplementation(() => {});
    const click = w.click({ path });
    await vi.advanceTimersByTimeAsync(0);
    const [{ until }, [reply]] = first.postMessage.mock.calls[0] ?? [];
    await vi.advanceTimersByTimeAsync(until - Date.now());
    reply.postMessage('declined');
    reply.close();
    expect(await click).toHaveBeenCalledOnce();
    expect(first.focus).not.toHaveBeenCalled();
    expect(next.postMessage).not.toHaveBeenCalled();
    expect(w.opened).toEqual([path]);
  });

  it('leaves the notification and the old page alone when a new tab is blocked', async () => {
    const w = worker();
    const old = page('/chat');
    old.postMessage.mockImplementation(() => {});
    w.pages.push(old);
    const open = vi.spyOn(w.self.clients, 'openWindow').mockRejectedValue(new Error('blocked'));
    const click = w.click({ path: `${path}&next=/login#token=secret` });
    await vi.advanceTimersByTimeAsync(400);
    expect(open).toHaveBeenCalledExactlyOnceWith(path);
    expect(await click).not.toHaveBeenCalled();
    expect(old.focus).not.toHaveBeenCalled();
    expect(old.navigate).not.toHaveBeenCalled();
    expect(old.postMessage).toHaveBeenCalledOnce();
  });

  it('respects a sign-in page’s refusal even if opening fails', async () => {
    const w = worker();
    const signIn = page('/auth/verify#token=secret', 'https://app.example', false);
    w.pages.push(signIn);
    const open = vi.spyOn(w.self.clients, 'openWindow').mockRejectedValue(new Error('blocked'));
    const close = await w.click({ path });
    expect(open).toHaveBeenCalledExactlyOnceWith(path);
    expect(close).not.toHaveBeenCalled();
    expect(signIn.postMessage).toHaveBeenCalledOnce();
    expect(signIn.focus).not.toHaveBeenCalled();
    expect(signIn.navigate).not.toHaveBeenCalled();
  });
});

describe('a tap on one origin with two products', () => {
  const linden = 'ABCDEFGHIJKLMNOPQRSTUV';
  const office = 'BCDEFGHIJKLMNOPQRSTUVW';

  it('knows Home’s pages as the page and Home’s app links do', () => {
    const { source } = worker();
    const block = source.slice(
      source.indexOf('const HOME_PAGES = '),
      source.indexOf('];', source.indexOf('const HOME_PAGES = ')),
    );
    expect([...block.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([...HOME_WEB_PAGES]);
    // Home's app links: its exact pages and everything under `/homebox/`.
    const links = APP_LINK_PATHS.home;
    expect(links.filter((p) => !p.includes('*')).sort()).toEqual([...HOME_WEB_PAGES].sort());
    expect(links).toContain('/homebox/*');
    expect(webProductOfPath('/homebox/k1/rooms')).toBe('home');
  });

  it('delivers a click to a live tab without reloading it, or opens a new tab if declined', async () => {
    const w = worker();
    const tab = page('/chat');
    w.pages.push(tab);
    const path = `/?push=message&ref=${'r'.repeat(22)}&from=${office}`;
    const accept =
      (answer: string) =>
      (_message: unknown, [reply]: [MessagePort]) => {
        reply.postMessage(answer);
        reply.close();
      };
    tab.postMessage.mockImplementationOnce(accept('accepted')).mockImplementationOnce(accept('declined'));
    await w.click({ path: `${path}&box=elsewhere&next=/login` });
    expect(tab.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'notification-tap', product: 'whombat', path }),
      expect.objectContaining({ 0: expect.anything() }),
    );
    expect(w.opened).toEqual([]);
    await w.click({ path });
    expect(tab.focus).toHaveBeenCalledOnce();
    expect(tab.navigate).not.toHaveBeenCalled();
    expect(w.opened).toEqual([path]);
  });

  it('tries another Whombat tab when the first is pairing and declines the tap', async () => {
    const w = worker();
    const pairing = page('/appliances/claim', 'https://app.example', false);
    const home = page('/homebox/k1');
    const all = page('/all');
    const other = page('/inbox');
    w.pages.push(pairing, home, all, other);
    const path = `/?push=message&ref=${'r'.repeat(22)}&from=${office}`;
    await w.click({ path });
    expect(pairing.postMessage).toHaveBeenCalledOnce();
    expect(pairing.focus).not.toHaveBeenCalled();
    expect(pairing.navigate).not.toHaveBeenCalled();
    expect(home.postMessage).not.toHaveBeenCalled();
    expect(home.focus).not.toHaveBeenCalled();
    expect(all.postMessage).toHaveBeenCalledWith(expect.objectContaining({ path }), expect.anything());
    expect(all.focus).toHaveBeenCalledOnce();
    expect(other.postMessage).not.toHaveBeenCalled();
    expect(other.focus).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
  });

  it.each(['rejects', 'returns another product'])(
    'never repeats an accepted tap if focus %s',
    async (outcome) => {
      const w = worker();
      const tab = page('/chat');
      const home = page('/homebox/k1');
      const other = page('/inbox');
      w.pages.push(tab, home, other);
      const open = vi.spyOn(w.self.clients, 'openWindow');
      if (outcome === 'rejects') tab.focus?.mockRejectedValue(new Error('closed'));
      else tab.focus?.mockResolvedValue(home);
      const close = await w.click({ path: `/?push=message&ref=${'r'.repeat(22)}&from=${office}` });
      expect(close).toHaveBeenCalledOnce();
      expect(tab.postMessage).toHaveBeenCalledOnce();
      expect(tab.focus).toHaveBeenCalledOnce();
      expect(home.postMessage).not.toHaveBeenCalled();
      expect(other.postMessage).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('opens a home’s message in the Home tab, never in the Whombat tab beside it', async () => {
    const w = worker();
    const whombat = page('/chat');
    const home = page('/homebox/k1');
    w.pages.push(whombat, home);
    await w.message({ type: 'homes', homes: [linden] });
    await w.push({ kind: 'backup', ref: 'r50', from: linden, preview: false });
    const close = await w.click(w.shown[0]?.options.data);
    expect(close).toHaveBeenCalledOnce();
    expect(whombat.focus).not.toHaveBeenCalled();
    expect(home.focus).toHaveBeenCalledOnce();
    expect(home.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ product: 'home', path: `/homebox?push=backup&ref=r50&from=${linden}` }),
      expect.anything(),
    );
    expect(home.navigate).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
  });

  it('opens a Whombat’s message in the Whombat tab, never in the Home tab beside it', async () => {
    const w = worker();
    const home = page('/homebox/k1');
    const whombat = page('/inbox');
    w.pages.push(home, whombat);
    await w.message({ type: 'homes', homes: [linden] });
    await w.push({ title: 'Penny', body: 'Filed.', kind: 'message', ref: 'r51', from: office });
    await w.click(w.shown[0]?.options.data);
    expect(home.focus).not.toHaveBeenCalled();
    expect(whombat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ product: 'whombat', path: `/?push=message&ref=r51&from=${office}` }),
      expect.anything(),
    );
    expect(whombat.navigate).not.toHaveBeenCalled();
  });

  it('opens a new window of the product when only the other product is open', async () => {
    const w = worker();
    const whombat = page('/chat');
    w.pages.push(whombat);
    await w.message({ type: 'homes', homes: [linden] });
    await w.push({ kind: 'security', ref: 'r52', from: linden, preview: false });
    await w.click(w.shown[0]?.options.data);
    expect(whombat.focus).not.toHaveBeenCalled();
    expect(w.opened).toEqual([`/homebox?push=security&ref=r52&from=${linden}`]);
  });

  it('opens a new Home window when its tab declines, and ignores other origins', async () => {
    const w = worker();
    const elsewhere = page('/homebox/k1', 'https://elsewhere.example');
    const stale = page('/homebox/k1', 'https://app.example', false);
    w.pages.push(elsewhere, stale);
    const close = await w.click({ path: '/homebox?push=run&ref=r53', product: 'home' });
    expect(elsewhere.postMessage).not.toHaveBeenCalled();
    expect(elsewhere.focus).not.toHaveBeenCalled();
    expect(stale.postMessage).toHaveBeenCalledOnce();
    expect(stale.focus).not.toHaveBeenCalled();
    expect(w.opened).toEqual(['/homebox?push=run&ref=r53']);
    expect(close).toHaveBeenCalledOnce();
  });

  it('sends a home’s message shown before products to Home’s pages, by the code it carries', async () => {
    const w = worker();
    await w.message({ type: 'homes', homes: [linden] });
    await w.click({ path: `/?push=backup&ref=r54&from=${linden}` });
    await w.click({ path: `/?push=message&ref=r55&from=${office}` });
    expect(w.opened).toEqual([
      `/homebox?push=backup&ref=r54&from=${linden}`,
      `/?push=message&ref=r55&from=${office}`,
    ]);
  });

  it('uses the id and burrow from a direct notification instead of following its URL', async () => {
    const w = worker();
    await w.push({ path: '/auth/verify#token=secret', notificationId: 'ntf_3', burrow: 'hq', kind: 'reply' });
    await w.click(w.shown[0]?.options.data);
    expect(w.opened).toEqual(['/?push=direct&ref=ntf_3&burrow=hq']);
  });

  it('opens a box’s own address on this origin only', async () => {
    const w = worker();
    const tab = page('/chat');
    w.pages.push(tab);
    await w.click({ path: '/c/general' });
    await w.click({ path: 'https://elsewhere.example/phish' });
    await w.click({ path: 'https://elsewhere.example/phish?push=message&ref=secret' });
    await w.click(undefined);
    expect(w.opened).toEqual(['/c/general', '/', '/', '/']);
    expect(tab.focus).not.toHaveBeenCalled();
  });

  it('does not open a credentialed URL, sign-in or encoded path from old notification data', async () => {
    const w = worker();
    for (const path of [
      'https://user@app.example/chat',
      '/auth/verify#token=secret',
      '/connect/chat',
      '/things/%2Flogin',
      '/chat?box=another&code=secret#token=secret',
    ]) {
      await w.click({ path });
    }
    expect(w.opened).toEqual(['/', '/', '/', '/', '/chat']);
  });

  it('takes over at once and becomes the open pages’ worker, so their messages reach it', async () => {
    const w = worker();
    await w.lifecycle('install');
    await w.lifecycle('activate');
    expect(w.self.skipWaiting).toHaveBeenCalledOnce();
    expect(w.self.clients.claim).toHaveBeenCalledOnce();
  });
});
