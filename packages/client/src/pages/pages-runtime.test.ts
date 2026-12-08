// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64Of } from './index';
// @ts-expect-error Vitest loads raw script text without Node type definitions
import RUNTIME_SOURCE from './pages-runtime.js?raw';

function b64(s: string | Uint8Array): string {
  return base64Of(typeof s === 'string' ? new TextEncoder().encode(s) : s);
}

describe('pages-runtime.js', () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  afterEach(() => {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    delete (window as { ReactNativeWebView?: unknown }).ReactNativeWebView;
    delete (window as { __whombatPages?: unknown }).__whombatPages;
    vi.restoreAllMocks();
  });

  function bootRuntime() {
    const sent: Record<string, unknown>[] = [];
    (window as { ReactNativeWebView?: { postMessage(s: string): void } }).ReactNativeWebView = {
      postMessage(s: string) {
        sent.push(JSON.parse(s) as Record<string, unknown>);
      },
    };
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let blobSeq = 0;
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:test-${++blobSeq}`;
      createdUrls.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    // Evaluate the IIFE in the jsdom window context.
    new Function(RUNTIME_SOURCE)();
    const onData = (window as unknown as { __whombatPages: (data: unknown) => void }).__whombatPages;
    return { sent, onData, createdUrls, revokedUrls };
  }

  it('scrolls to hash on early return when path and query match, and revokes previous blob URLs on page replace', async () => {
    const { sent, onData, createdUrls, revokedUrls } = bootRuntime();
    expect(sent[0]).toEqual({ type: 'whombat.pages.ready' });

    // Show page 1 containing an image and an anchor target.
    onData({ type: 'whombat.pages.show', path: 'a.html', hash: '', query: '?v=1' });
    const needHtml = sent.find((m) => m.type === 'whombat.pages.need' && m.path === 'a.html');
    expect(needHtml).toBeTruthy();
    onData({
      type: 'whombat.pages.file',
      id: needHtml?.id,
      ok: true,
      contentType: 'text/html',
      base64: b64(
        '<html><head><title>A</title></head><body><img src="pic.png"><div id="sec">hi</div></body></html>',
      ),
    });

    await vi.waitFor(() =>
      expect(sent.some((m) => m.type === 'whombat.pages.need' && m.path === 'pic.png')).toBe(true),
    );
    const needImg = sent.find((m) => m.type === 'whombat.pages.need' && m.path === 'pic.png');
    onData({
      type: 'whombat.pages.file',
      id: needImg?.id,
      ok: true,
      contentType: 'image/png',
      base64: b64(new Uint8Array([137, 80, 78, 71])),
    });

    await vi.waitFor(() =>
      expect(sent.some((m) => m.type === 'whombat.pages.shown' && m.path === 'a.html')).toBe(true),
    );
    expect(createdUrls).toEqual(['blob:test-1']);

    // Same path + query with a hash must scroll without re-rendering the page.
    const sec = document.getElementById('sec');
    expect(sec).not.toBeNull();
    const scrollIntoView = vi.fn();
    if (sec) sec.scrollIntoView = scrollIntoView;
    const shownBefore = sent.filter((m) => m.type === 'whombat.pages.shown').length;
    onData({ type: 'whombat.pages.show', path: 'a.html', hash: '#sec', query: '?v=1' });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(sent.filter((m) => m.type === 'whombat.pages.shown').length).toBe(shownBefore);

    // Replacing with page 2 must revoke page 1's blob URL.
    onData({ type: 'whombat.pages.show', path: 'b.html', hash: '', query: '' });
    const needB = sent.find((m) => m.type === 'whombat.pages.need' && m.path === 'b.html');
    onData({
      type: 'whombat.pages.file',
      id: needB?.id,
      ok: true,
      contentType: 'text/html',
      base64: b64('<html><head><title>B</title></head><body><p>Page B</p></body></html>'),
    });
    await vi.waitFor(() =>
      expect(sent.some((m) => m.type === 'whombat.pages.shown' && m.path === 'b.html')).toBe(true),
    );
    expect(revokedUrls).toEqual(['blob:test-1']);
  });

  it('guards concurrent show calls with different queries using a monotonic sequence', async () => {
    const { sent, onData } = bootRuntime();

    // Trigger show #1 for index.html?tab=1 (slow image load keeps rewritePage in flight).
    onData({ type: 'whombat.pages.show', path: 'index.html', hash: '', query: '?tab=1' });
    const needIdx = sent.find((m) => m.type === 'whombat.pages.need' && m.path === 'index.html');
    onData({
      type: 'whombat.pages.file',
      id: needIdx?.id,
      ok: true,
      contentType: 'text/html',
      base64: b64('<html><head><title>Idx</title></head><body><img src="slow.png"></body></html>'),
    });
    await vi.waitFor(() =>
      expect(sent.some((m) => m.type === 'whombat.pages.need' && m.path === 'slow.png')).toBe(true),
    );

    // Before slow.png arrives, trigger show #2 for the SAME path with a DIFFERENT query (?tab=2).
    onData({ type: 'whombat.pages.show', path: 'index.html', hash: '', query: '?tab=2' });

    // Now answer slow.png: both show #1 and show #2 wake up, but only show #2 (seq 2) may commit!
    const needSlow = sent.find((m) => m.type === 'whombat.pages.need' && m.path === 'slow.png');
    onData({
      type: 'whombat.pages.file',
      id: needSlow?.id,
      ok: true,
      contentType: 'image/png',
      base64: b64(new Uint8Array([137, 80, 78, 71])),
    });

    await vi.waitFor(() => expect(sent.filter((m) => m.type === 'whombat.pages.shown')).toHaveLength(1));
    // Give any stray microtasks a tick to confirm show #1 never also commits.
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((m) => m.type === 'whombat.pages.shown')).toHaveLength(1);
    expect(location.search).toBe('?tab=2');
  });
});
