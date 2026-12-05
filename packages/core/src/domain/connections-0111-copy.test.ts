/**
 * Contracts 0.111.0, the vendors' own sign-ins (Whombat connection-signin.md SG-18d, SG-20, SG-21; CT-747…CT-749):
 * where each signs in, mail providers' hints and what people paste.
 */
import { describe, expect, it } from 'vitest';
import {
  type CatalogEntry,
  catalogEntry,
  connectionTransport,
  fieldsFor,
  hasRequestTool,
  pasteValues,
  resolveMcpUrl,
  sessionLoginFailure,
} from './connections-catalog.js';
import { IMAP_PROVIDER_HINTS, imapProviderFor } from './connectors.js';

const must = (id: string): CatalogEntry => {
  const e = catalogEntry(id);
  if (!e) throw new Error(id);
  return e;
};
const token = (id: string) => {
  const m = must(id).signIn.find((s) => s.kind === 'token');
  if (m?.kind !== 'token') throw new Error(`${id} token`);
  return m;
};

describe('the vendors’ own MCP servers first (CT-748; SG-20)', () => {
  const MCP = {
    todoist: 'https://ai.todoist.net/mcp',
    airtable: 'https://mcp.airtable.com/mcp',
    mollie: 'https://mcp.mollie.com/mcp',
    cloudflare: 'https://mcp.cloudflare.com/mcp',
  } as const;

  it('signs in there first, as Notion does, and keeps the token on REST', () => {
    for (const [id, url] of [...Object.entries(MCP), ['notion', 'https://mcp.notion.com/mcp']] as const) {
      const e = must(id);
      expect(
        e.signIn.map((m) => m.kind),
        id,
      ).toEqual(['mcp_oauth', 'token']);
      expect(e.transport, id).toBe('mcp');
      expect(resolveMcpUrl(e, {}, 'mcp_oauth'), id).toBe(url);
      expect(connectionTransport(e, 'token'), id).toBe('rest');
      expect(hasRequestTool(e, 'token'), id).toBe(true);
      expect(hasRequestTool(e, 'mcp_oauth'), id).toBe(false);
      expect(fieldsFor(e, 'mcp_oauth'), id).toEqual([]);
    }
    // Todoist's typed tools are the token's (the server offers them on REST connections only).
    expect(must('todoist').tools.map((t) => t.name)).toContain('tasks_list');
  });
});

describe('mail providers’ hints (CT-747; SG-18)', () => {
  const hint = (email: string) => imapProviderFor(email);

  it('sends Gmail and Outlook to their own sign-ins, Gmail with its app-password page; every hint short', () => {
    const gmail = hint('mara@gmail.com');
    expect([gmail?.useInstead, gmail?.url]).toEqual(['google', 'https://myaccount.google.com/apppasswords']);
    expect(hint('mara@outlook.com')?.useInstead).toBe('microsoft');
    expect(hint('mara@proton.me')?.url).toBeNull();
    for (const p of IMAP_PROVIDER_HINTS) expect(p.text.length, p.id).toBeLessThanOrEqual(300);
  });
});

describe('reading what people paste, and Two-Factor Auth (CT-749; SG-21)', () => {
  it('makes Cloudflare account tokens and reads older tokens', () => {
    const m = token('cloudflare');
    const legacy = 'Ab3_dE-fGhIjKlMnOpQrStUvWxYz0123456789ab';
    expect(legacy).toHaveLength(40);
    expect(pasteValues(m, `Your token\n${legacy}\nCopy`)).toEqual({ secret: legacy });
    const cfut = `cfut_${'a'.repeat(44)}`;
    expect(pasteValues(m, `token: ${cfut}`)).toEqual({ secret: cfut });
  });

  it('keeps GitLab’s instance prefix and reads Pelican’s keys', () => {
    const gl = `mycompany-glpat-${'x'.repeat(20)}`;
    expect(pasteValues(token('gitlab'), `New token: ${gl}`)).toEqual({ secret: gl });
    const plain = `glpat-${'y'.repeat(20)}`;
    expect(pasteValues(token('gitlab'), plain)).toEqual({ secret: plain });
    const pacc = `pacc_${'a1'.repeat(21)}b`;
    expect(pasteValues(token('pterodactyl'), pacc)).toEqual({ secret: pacc });
  });

  it('tells Nginx Proxy Manager’s Two-Factor Auth apart', () => {
    const e = must('nginx_proxy_manager');
    const auth = token('nginx_proxy_manager').auth;
    if (auth.type !== 'session') throw new Error('session');
    const r = sessionLoginFailure(e, auth, '{"requires_2fa":true,"challenge_token":"x.y.z"}', 200);
    expect(r?.reason).toBe('two_step');
    expect(sessionLoginFailure(e, auth, '{"token":"t","expires":"2026-10-22T10:00:00Z"}', 200)).toBeNull();
  });
});
