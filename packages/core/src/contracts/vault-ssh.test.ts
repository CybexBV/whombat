/** The Vault's SSH keys over REST and in the turn (docs/decisions/vault.md). */
import { describe, expect, it } from 'vitest';
import {
  AddVaultSshServerBody,
  CreateVaultEntryBody,
  GiveVaultKeyBody,
  ReplaceVaultSshKeyBody,
  SetVaultKeyServersBody,
  TrustVaultSshHostKeyBody,
  UpdateVaultSshServerBody,
  VAULT_ERROR_CODES,
  VAULT_ERROR_STATUS,
  VaultContextEntry,
  VaultErrorDetails,
} from './index.js';

/** TEST ONLY: a throwaway ed25519 key (the one in `vault/ssh.test.ts`). */
const KEY = `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
QyNTUxOQAAACCwZq1awEVKk2HwcTa8vgxxCflRpEQLH1vItHbhu28L+QAAAIibQrhum0K4
bgAAAAtzc2gtZWQyNTUxOQAAACCwZq1awEVKk2HwcTa8vgxxCflRpEQLH1vItHbhu28L+Q
AAAECq5lZhxOthCAsMc3+7yD+sGL5dQ6MnR2zxpf5kgTmIdrBmrVrARUqTYfBxNry+DHEJ
+VGkRAsfW8i0duG7bwv5AAAABHRlc3QB
-----END OPENSSH PRIVATE KEY-----
`;
const FP = 'SHA256:lA0GcvPK3fxFYd43pMMqq275b2pIPqT3oQfQlcC3wnU';

const fieldsOf = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join('.'));

describe('SSH key bodies', () => {
  it('creates an ssh entry by generating or importing its key', () => {
    expect(
      CreateVaultEntryBody.safeParse({
        name: 'Laptop key',
        kind: 'ssh',
        sshKey: { mode: 'import', privateKey: KEY, passphrase: 'correct horse' },
      }).success,
    ).toBe(true);
    expect(fieldsOf(CreateVaultEntryBody.safeParse({ name: 'x', kind: 'ssh' }))).toEqual(['sshKey']);
    expect(
      fieldsOf(
        CreateVaultEntryBody.safeParse({
          name: 'x',
          kind: 'ssh',
          sshKey: { mode: 'import', privateKey: 'ssh-ed25519 AAAA' },
        }),
      ),
    ).toEqual(['sshKey.privateKey']);
    expect(
      fieldsOf(
        CreateVaultEntryBody.safeParse({ name: 'x', kind: 'ssh', secret: KEY, sshKey: { mode: 'generate' } }),
      ),
    ).toEqual(['secret']);
    expect(
      fieldsOf(
        CreateVaultEntryBody.safeParse({
          name: 'x',
          kind: 'http',
          url: 'https://a.example.com',
          auth: { type: 'bearer' },
          secret: 't',
          sshKey: { mode: 'generate' },
        }),
      ),
    ).toEqual(['sshKey']);
    expect(ReplaceVaultSshKeyBody.safeParse({ privateKey: KEY }).success).toBe(true);
    expect(fieldsOf(ReplaceVaultSshKeyBody.safeParse({ privateKey: KEY, passphrase: '' }))).toEqual([
      'passphrase',
    ]);
    expect(fieldsOf(ReplaceVaultSshKeyBody.safeParse({ privateKey: '' }))).toEqual(['privateKey']);
  });

  it('adds and edits servers, and gives keys that cover all servers or some', () => {
    expect(
      AddVaultSshServerBody.parse({ name: 'web-1', host: ' web1.example.com ', username: 'deploy' }),
    ).toEqual({
      name: 'web-1',
      host: 'web1.example.com',
      port: 22,
      username: 'deploy',
    });
    expect(
      fieldsOf(
        AddVaultSshServerBody.safeParse({ name: 'Web 1', host: 'web1:22', port: 0, username: '1x' }),
      ).sort(),
    ).toEqual(['host', 'name', 'port', 'username']);
    expect(UpdateVaultSshServerBody.safeParse({}).success).toBe(false);
    expect(TrustVaultSshHostKeyBody.safeParse({ fingerprint: FP }).success).toBe(true);
    expect(
      TrustVaultSshHostKeyBody.safeParse({ fingerprint: 'lA0GcvPK3fxFYd43pMMqq275b2pIPqT3oQfQlcC3wnU' })
        .success,
    ).toBe(false);
    // A key covers all servers (null) or some, never none and never one twice.
    expect(GiveVaultKeyBody.parse({ servers: null })).toEqual({ servers: null });
    expect(GiveVaultKeyBody.safeParse({ servers: [] }).success).toBe(false);
    expect(GiveVaultKeyBody.safeParse({ servers: ['vss_a', 'vss_a'] }).success).toBe(false);
    expect(SetVaultKeyServersBody.safeParse({ servers: null }).success).toBe(true);
    expect(SetVaultKeyServersBody.safeParse({}).success).toBe(false);
  });

  it('refuses with typed codes', () => {
    expect(VAULT_ERROR_CODES).toEqual(expect.arrayContaining(['server_name_taken', 'host_key_mismatch']));
    expect(VAULT_ERROR_STATUS.server_name_taken).toBe('conflict');
    expect(VAULT_ERROR_STATUS.host_key_mismatch).toBe('conflict');
    expect(
      VaultErrorDetails.parse({
        code: 'host_key_mismatch',
        hostKey: { algorithm: 'ssh-ed25519', fingerprint: FP },
      }).hostKey?.fingerprint,
    ).toBe(FP);
    expect(VaultErrorDetails.parse({ code: 'limit_reached', limit: 'servers', max: 20 }).limit).toBe(
      'servers',
    );
  });
});

describe('agents and SSH', () => {
  it('lists the owner’s ssh entry with its covered servers, by name, target and readiness', () => {
    const listed = VaultContextEntry.parse({
      id: 'vlt_deploykey',
      name: 'Deploy key',
      description: 'Web servers.',
      kind: 'ssh',
      url: null,
      servers: [
        { name: 'web-1', target: 'deploy@web1.example.com:22', ready: true },
        { name: 'staging', target: 'deploy@staging.example.com:22', ready: false },
      ],
    });
    expect(listed.servers?.map((s) => s.name)).toEqual(['web-1', 'staging']);
    expect(listed.envNames).toEqual([]);
    expect(listed).not.toHaveProperty('key');
  });
});
