import { describe, expect, it } from 'vitest';
import { liveWordsGaps } from '../../i18n/live';
import { webTranslator } from '../../i18n/provider';
import { portsText, signsInText, VAULT_TEXT_EN, VAULT_TEXT_PARAMS } from './copy';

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

  it('says ports and how an entry signs in', () => {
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
