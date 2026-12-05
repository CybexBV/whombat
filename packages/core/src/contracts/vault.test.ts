/**
 * The Vault's contract (docs/decisions/vault.md): bodies, realtime, the runner context and tools.
 */
import { describe, expect, it } from 'vitest';
import { describeActivity } from '../domain/activity.js';
import {
  AddVaultNetworkBody,
  API_ENDPOINTS,
  AuditCountsSchema,
  CreateVaultEntryBody,
  DispatchContext,
  MCP_TOOLS,
  REALTIME_EVENT_TOPICS,
  SetVaultSecretBody,
  UpdateVaultEntryBody,
  VaultContextEntry,
  VaultDispatchContext,
} from './index.js';

const fieldsOf = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join('.'));

describe('Vault endpoints', () => {
  it('are burrow-scoped for entries and account-level for the home network list', () => {
    const vault = API_ENDPOINTS.filter((e) => e.id.startsWith('vault.'));
    expect(vault.length).toBeGreaterThan(0);
    for (const e of vault) expect(e.path.startsWith('/burrows/:burrow/'), e.id).toBe(true);
    const networks = API_ENDPOINTS.filter((e) => e.id.startsWith('vaultNetworks.'));
    expect(networks.length).toBeGreaterThan(0);
    for (const e of networks) expect(e.path.startsWith('/vault/networks'), e.id).toBe(true);
  });

  it('checks an entry’s fields for its template', () => {
    expect(
      fieldsOf(CreateVaultEntryBody.safeParse({ name: 'Grafana', kind: 'http', url: 'https://g.example' })),
    ).toEqual(['auth']);
    expect(
      fieldsOf(
        CreateVaultEntryBody.safeParse({
          name: 'Grafana',
          kind: 'http',
          url: 'https://g.example',
          auth: { type: 'bearer' },
        }),
      ),
    ).toEqual(['secret']);
    expect(
      fieldsOf(
        CreateVaultEntryBody.safeParse({ name: 'X', kind: 'secret', url: 'https://x.example', secret: 's' }),
      ),
    ).toEqual(['kind', 'url']);
    // No new `secret` entry since 0.113 (CT-823).
    expect(fieldsOf(CreateVaultEntryBody.safeParse({ name: 'X', kind: 'secret', secret: 's' }))).toEqual([
      'kind',
    ]);
    expect(
      CreateVaultEntryBody.safeParse({ name: 'x', kind: 'secret', secret: 's'.repeat(8001) }).success,
    ).toBe(false);
  });

  it('adds a website login with its password, and replaces its username with the password (VT-D28)', () => {
    const login = {
      name: 'Shop admin',
      kind: 'login',
      url: 'https://shop.example.com/admin/login',
      auth: { type: 'form', username: 'mara@example.com' },
      secret: 'correct horse',
    };
    expect(CreateVaultEntryBody.parse(login).auth).toEqual(login.auth);
    // Hermes's credential vault finds the fields itself (CT-1240): selectors are dropped.
    expect(
      CreateVaultEntryBody.parse({ ...login, auth: { ...login.auth, passwordSelector: '#password' } }).auth,
    ).toEqual(login.auth);
    expect(fieldsOf(CreateVaultEntryBody.safeParse({ ...login, secret: undefined }))).toEqual(['secret']);
    expect(
      fieldsOf(CreateVaultEntryBody.safeParse({ ...login, auth: { type: 'basic', username: 'mara' } })),
    ).toEqual(['auth']);
    expect(
      fieldsOf(CreateVaultEntryBody.safeParse({ ...login, kind: 'http', auth: { ...login.auth } })),
    ).toEqual(['auth']);
    expect(UpdateVaultEntryBody.safeParse({ auth: login.auth }).success).toBe(true);
    expect(SetVaultSecretBody.parse({ value: 'new pw', username: 'mara@shop.example' }).username).toBe(
      'mara@shop.example',
    );
  });

  it('checks a home network as it is added', () => {
    expect(AddVaultNetworkBody.parse({ cidr: '192.168.1.0/24', ports: [80, 8123] })).toEqual({
      cidr: '192.168.1.0/24',
      ports: [80, 8123],
      note: '',
    });
    expect(fieldsOf(AddVaultNetworkBody.safeParse({ cidr: '10.0.0.0/8', ports: [80] }))).toEqual(['cidr']);
    expect(fieldsOf(AddVaultNetworkBody.safeParse({ cidr: '192.168.1.0/24', ports: [80, 80] }))).toEqual([
      'ports',
    ]);
  });

  it('reads an older server’s audit counts', () => {
    expect(
      AuditCountsSchema.parse({ all: 1, code: 0, asks: 0, keys: 0, messages: 1, blocked: 0 }).vault,
    ).toBe(0);
  });
});

describe('Vault realtime, runner and tools', () => {
  it('tells the owner an entry changed, on `me` only', () => {
    expect(REALTIME_EVENT_TOPICS['vault.updated']).toEqual(['me']);
  });

  it('hands the turn its person’s entries, never a secret', () => {
    const vault = VaultDispatchContext.parse({
      entries: [
        {
          id: 'vlt_ha',
          name: 'Home Assistant',
          description: 'Lights.',
          kind: 'mcp',
          url: 'http://192.168.1.10:8123/api/mcp',
          mcpServer: 'vault_abcdefgh',
        },
      ],
    });
    expect(vault.entries[0]?.mcpServer).toBe('vault_abcdefgh');
    expect(vault.entries[0]).not.toHaveProperty('applies');
    const login = VaultContextEntry.parse({
      id: 'vlt_shop',
      name: 'Shop admin',
      description: '',
      kind: 'login',
      url: 'https://shop.example.com/admin/login',
    });
    expect(login).toMatchObject({ kind: 'login', envNames: [] });
    expect(
      VaultDispatchContext.safeParse({ entries: [{ ...vault.entries[0], kind: 'secret' }] }).success,
    ).toBe(false);
    expect(DispatchContext.shape.vault.safeParse(undefined).success).toBe(false);
  });

  it('has no relayed tools, and labels the Vault’s own as a private entry', () => {
    // ssh and the Vault's entries run on the agent's computer; nothing is relayed through Whombat.
    for (const name of ['vault_request', 'ssh_exec', 'ssh_read_file', 'ssh_write_file', 'ssh_upload'])
      expect(MCP_TOOLS, name).not.toHaveProperty(name);
    const base = { kind: 'whombat' as const, object: null, exitCode: null, failure: null, keyNeeded: null };
    expect(describeActivity({ ...base, tool: 'whombat.vault_save', status: 'done' })).toEqual({
      title: 'Used a private Vault entry',
      detail: null,
      important: true,
    });
    expect(describeActivity({ ...base, tool: 'browser_vault', status: 'failed' }).important).toBe(true);
    expect(
      describeActivity({ ...base, tool: 'whombat.vt_abcdefgh__HassTurnOn', status: 'done' }).title,
    ).not.toBe('Used a private Vault entry');
  });
});
