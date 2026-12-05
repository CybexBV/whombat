import { describe, expect, it } from 'vitest';
import { scopeListWords, scopeWords } from './connection-scopes.js';
import { catalogEntry, catalogSignIn } from './connections-catalog.js';

describe('scopeWords', () => {
  it('says what a scope lets Whombat do, in English and Dutch', () => {
    expect(scopeWords('dns.write')).toBe('change DNS');
    expect(scopeWords('argotunnel.read')).toBe('see tunnels');
    expect(scopeWords('cache.purge')).toBe('purge cache');
    expect(scopeWords('registrar-domains.admin')).toBe('manage domain registrations');
    expect(scopeWords('files:write')).toBe('change files');
    expect(scopeWords('workers-kv-storage.write')).toBe('change workers KV storage');
    // In Dutch the verb comes last.
    expect(scopeWords('dns.write', 'nl-NL')).toBe('DNS wijzigen');
    expect(scopeWords('argotunnel.read', 'nl-NL')).toBe('tunnels bekijken');
  });

  it('lists a few, then how many more, in English and Dutch', () => {
    expect(scopeListWords(['dns.write'])).toBe('change DNS');
    expect(scopeListWords(['dns.write', 'argotunnel.write'])).toBe('change DNS and change tunnels');
    expect(scopeListWords(['a.read', 'b.read', 'c.read', 'd.read', 'e.read', 'f.read'])).toBe(
      'see a, see b, see c, see d and 2 more',
    );
    expect(scopeListWords(['dns.write', 'argotunnel.write'], 4, 'nl-NL')).toBe(
      'DNS wijzigen en tunnels wijzigen',
    );
    expect(scopeListWords(['a.read', 'b.read', 'c.read'], 2, 'nl-NL')).toBe(
      'a bekijken, b bekijken en nog 1',
    );
  });
});

describe('Cloudflare’s sign-in', () => {
  const entry = catalogEntry('cloudflare');
  const method = entry ? catalogSignIn(entry, 'mcp_oauth') : null;
  const scopes = method?.kind === 'mcp_oauth' ? (method.scopes ?? []) : [];
  const never = method?.kind === 'mcp_oauth' ? (method.scopesNever ?? []) : [];

  it('asks for DNS and tunnels, never the registrar, members, tokens or account settings', () => {
    expect(scopes).toEqual(expect.arrayContaining(['dns.write', 'argotunnel.write', 'zone.read']));
    for (const s of [
      'registrar-domains.admin',
      'memberships.write',
      'account-api-tokens.write',
      'account-settings.write',
    ]) {
      expect(scopes).not.toContain(s);
      expect(never).toContain(s);
    }
  });
});
