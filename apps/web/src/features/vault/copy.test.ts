import { describe, expect, it } from 'vitest';
import { liveWordsGaps } from '../../i18n/live';
import { webTranslator } from '../../i18n/provider';
import { portsText, signsInText, VAULT_TEXT, VAULT_TEXT_EN, VAULT_TEXT_PARAMS } from './copy';

/** Words that stay as they are in every language: examples of addresses, ports and keys. */
const VAULT_TEXT_KEEP: readonly string[] = [
  'vaultText.anyAddressPlaceholder',
  'vaultText.addressPlaceholder',
  'vaultText.cidrPlaceholder',
  'vaultText.portsPlaceholder',
  'vaultText.ssh.privateKeyPlaceholder',
  'vaultText.ssh.portPlaceholder',
  'vaultText.ssh.hostPlaceholder',
  'vaultText.ssh.namePlaceholder',
  'vaultText.ssh.usernamePlaceholder',
  'vaultText.ssh.serverKicker',
];

describe('the Vault page’s words', () => {
  it('has every word in the web catalog, in the same English', () => {
    expect(
      liveWordsGaps(VAULT_TEXT_EN, 'vaultText', VAULT_TEXT_PARAMS, [
        ...VAULT_TEXT_KEEP,
        'vaultText.addressHint',
      ]),
    ).toEqual([]);
  });

  it('reads them in English by default', () => {
    expect(VAULT_TEXT.added('Printer')).toBe(VAULT_TEXT_EN.added('Printer'));
    expect(VAULT_TEXT.ssh.keyIntro.generated).toBe(VAULT_TEXT_EN.ssh.keyIntro.generated);
    expect(VAULT_TEXT.addressHint([])).toBe(VAULT_TEXT_EN.addressHint([]));
    const nets = [{ cidr: '10.100.0.0/16', ports: [80, 8123] }];
    expect(VAULT_TEXT.addressHint(nets)).toBe(VAULT_TEXT_EN.addressHint(nets));
    expect(portsText([443])).toBe('port 443');
    expect(signsInText({ type: 'basic', username: 'admin' } as never)).toBe(
      'Signs in as admin with a password',
    );
  });

  it('has a Dutch word for each key', async () => {
    const { NL } = await import('../../i18n/nl');
    const nl = webTranslator('nl-NL', NL);
    expect(nl.t('vaultText.added', { name: 'Printer' })).toContain('Printer');
    expect(nl.t('vaultText.added', { name: 'Printer' })).not.toBe(VAULT_TEXT_EN.added('Printer'));
    expect(nl.t('vaultText.kicker')).toBe('KLUIS');
  });
});
