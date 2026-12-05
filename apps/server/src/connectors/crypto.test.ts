import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KeyCustody } from '../keys/custody';
import {
  appSecretAad,
  connectionTokenAad,
  openAppSecret,
  openConnectionToken,
  sealAppSecret,
  sealConnectionToken,
} from './crypto';

describe('connector secrets at rest', () => {
  const custody = new KeyCustody(randomBytes(32).toString('base64'));

  it('seal the app secret under connector_app:<provider>', () => {
    expect(appSecretAad('google')).toBe('connector_app:google');
    const stored = sealAppSecret(custody, 'google', 'GOCSPX-secret');
    expect(stored.startsWith('v1:')).toBe(true);
    expect(stored).not.toContain('GOCSPX');
    expect(openAppSecret(custody, 'google', stored)).toBe('GOCSPX-secret');
    // A catalog entry's secret is sealed under the same label scheme: secrets already stored under it must still open.
    const spotify = custody.seal('connector_app:spotify', 'app-secret');
    expect(openAppSecret(custody, 'spotify', spotify)).toBe('app-secret');
    expect(() => openAppSecret(custody, 'google', spotify)).toThrow();
  });

  it('bind tokens to their connection and kind', () => {
    expect(connectionTokenAad('con_a', 'refresh')).toBe('connection:con_a:refresh');
    const stored = sealConnectionToken(custody, 'con_a', 'refresh', '1//refresh');
    expect(openConnectionToken(custody, 'con_a', 'refresh', stored)).toBe('1//refresh');
    expect(() => openConnectionToken(custody, 'con_b', 'refresh', stored)).toThrow();
    expect(() => openConnectionToken(custody, 'con_a', 'access', stored)).toThrow();
  });

  it('do not open under another master key', () => {
    const stored = sealAppSecret(custody, 'google', 'x');
    const other = new KeyCustody(randomBytes(32).toString('base64'));
    expect(() => openAppSecret(other, 'google', stored)).toThrow();
  });
});
