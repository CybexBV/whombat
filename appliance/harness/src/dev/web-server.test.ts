import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const tmp = () => mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'web-server-'));

describe('hosted UI web server (IN-48, Whombat AG-14/MR-65)', () => {
  it('serves the app shell on /connect/google, applies path blocks of `_headers`, and never prints the query string', async () => {
    const dist = tmp();
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>shell</title>');
    writeFileSync(
      join(dist, '_headers'),
      [
        '/*',
        "  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'",
        '  Referrer-Policy: no-referrer',
        '/sandbox/*',
        "  Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'self'",
        '',
      ].join('\n'),
    );
    mkdirSync(join(dist, 'assets'));
    mkdirSync(join(dist, 'sandbox'));
    writeFileSync(join(dist, 'sandbox', 'html-frame.html'), '<!doctype html><title>frame</title>');
    mkdirSync(join(dist, '.well-known'));
    writeFileSync(join(dist, '.well-known', 'apple-app-site-association'), '{"webcredentials":{"apps":[]}}');
    const child = spawn(process.execPath, [join(import.meta.dirname, 'web-server.ts'), dist, '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      out += d.toString();
    });
    try {
      const port = await new Promise<number>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`no listen line: ${out}`)), 10_000);
        child.stdout.on('data', () => {
          const m = /on 127\.0\.0\.1:(\d+)/.exec(out);
          if (m?.[1]) {
            clearTimeout(t);
            resolve(Number(m[1]));
          }
        });
      });
      const base = `http://127.0.0.1:${port}`;
      const code = '4/0AVGzR1secret-authorization-code';
      const state = 'oas_secret-state-value';
      const q = `code=${encodeURIComponent(code)}&state=${state}&scope=email`;
      const shell = await fetch(`${base}/connect/google?${q}`);
      expect(shell.status).toBe(200);
      expect(shell.headers.get('referrer-policy')).toBe('no-referrer');
      expect(shell.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(await shell.text()).toContain('shell');
      // The iPhone app's associated-domains file has no extension and is JSON all the same.
      const aasa = await fetch(`${base}/.well-known/apple-app-site-association`);
      expect(aasa.status).toBe(200);
      expect(aasa.headers.get('content-type')).toBe('application/json');
      expect(await aasa.json()).toEqual({ webcredentials: { apps: [] } });
      // A path block's value replaces the `/*` one of the same header: two CSPs would both apply.
      const frame = await fetch(`${base}/sandbox/html-frame.html`);
      expect(frame.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
      expect(frame.headers.get('content-security-policy')).not.toContain("frame-ancestors 'none'");
      expect(frame.headers.get('referrer-policy')).toBe('no-referrer');
      // A client-side route under the prefix is the app shell: the `/*` headers only.
      const route = await fetch(`${base}/sandbox/nothing-here`);
      expect(await route.text()).toContain('shell');
      expect(route.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      // A missing asset and a malformed path go the other ways, still without a word.
      expect((await fetch(`${base}/assets/x.js?${q}`)).status).toBe(404);
      expect((await fetch(`${base}/%E0%A4%A?${q}`)).status).toBe(400);
      expect((await fetch(`${base}/connect/google?${q}`, { method: 'POST' })).status).toBe(405);
      // Stopped and closed, everything it printed has arrived.
      const closed = once(child, 'close');
      child.kill();
      await closed;
      expect(out).not.toContain('secret');
      expect(out.trim().split('\n')).toHaveLength(1);
    } finally {
      child.kill();
    }
  });
});
