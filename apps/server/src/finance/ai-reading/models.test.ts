/**
 * Where a Finance read goes is known by the place, not by its name: renaming a model or the AI gateway's connection, or
 * picking another default model at the same address, keeps the owner's consent; another address or connection doesn't,
 * also when the AI gateway's connection itself is edited to another address.
 */
import { FinanceAiModelWhere, sameAiRoute } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { localModelRoute } from '../../local-model/check';
import type { Services } from '../../services';
import { cloudWhere, gatewayWhere, localWhere } from './models';

// A literal address is never resolved, so no services are needed.
const services = {} as Services;
const local = async (stored: { baseUrl: string; model: string; label?: string | null }) => {
  const route = await localModelRoute(services, stored);
  if (!route) throw new Error('no route');
  return localWhere(route);
};

describe('a Finance read’s route', () => {
  it('stays the same place when the model on the network is renamed or another default model is picked', async () => {
    const agreed = await local({ baseUrl: 'http://10.100.0.5:11434/v1', model: 'llama-a' });
    expect(agreed.kind).toBe('local');
    expect(
      sameAiRoute(agreed, await local({ baseUrl: 'http://10.100.0.5:11434/v1', model: 'llama-b' })),
    ).toBe(true);
    expect(
      sameAiRoute(
        agreed,
        await local({ baseUrl: 'http://10.100.0.5:11434/v1', model: 'llama-a', label: 'Kantoor' }),
      ),
    ).toBe(true);
  });

  it('is another place at another address, port, path or scheme', async () => {
    const agreed = await local({ baseUrl: 'http://10.100.0.5:11434/v1', model: 'llama-a' });
    for (const baseUrl of [
      'http://10.100.0.6:11434/v1',
      'http://10.100.0.5:11435/v1',
      'http://10.100.0.5:11434/v2',
      'https://10.100.0.5:11434/v1',
    ])
      expect(sameAiRoute(agreed, await local({ baseUrl, model: 'llama-a' })), baseUrl).toBe(false);
  });

  it('through the AI gateway, stays its connection when that is renamed, and changes with another connection or address', () => {
    const at = (connectionId: string, name: string, baseUrl = 'https://office.example.com/v1') => ({
      connectionId,
      name,
      baseUrl,
    });
    const agreed = gatewayWhere('claude', at('con_gateway_1', 'Gateway'));
    expect(agreed).toMatchObject({ kind: 'gateway', address: 'https://office.example.com/v1' });
    expect(sameAiRoute(agreed, gatewayWhere('claude', at('con_gateway_1', 'Renamed gateway')))).toBe(true);
    expect(
      sameAiRoute(
        agreed,
        gatewayWhere('claude', at('con_gateway_1', 'Gateway', 'https://office.example.com/v1/')),
      ),
    ).toBe(true);
    expect(sameAiRoute(agreed, gatewayWhere('claude', at('con_gateway_2', 'Gateway')))).toBe(false);
    expect(sameAiRoute(agreed, gatewayWhere('codex', at('con_gateway_1', 'Gateway')))).toBe(false);
    expect(sameAiRoute(agreed, cloudWhere('claude'))).toBe(false);
    // The same connection edited to another address is another place.
    for (const baseUrl of [
      'https://hosted.example.com/v1',
      'https://office.example.com:8443/v1',
      'https://office.example.com/v2',
      'http://office.example.com/v1',
    ])
      expect(
        sameAiRoute(agreed, gatewayWhere('claude', at('con_gateway_1', 'Gateway', baseUrl))),
        baseUrl,
      ).toBe(false);
  });

  it('is another place when only the path differs, also far down a long path, and shows the path it covers', async () => {
    const long = `/${'tenants/'.repeat(60)}`;
    const a = `https://office.example.com${long}alpha`;
    const b = `https://office.example.com${long}bravo`;
    expect(a.length).toBeGreaterThan(450);
    const gatewayA = gatewayWhere('claude', { connectionId: 'con_gateway_1', name: 'Gateway', baseUrl: a });
    const gatewayB = gatewayWhere('claude', { connectionId: 'con_gateway_1', name: 'Gateway', baseUrl: b });
    expect(sameAiRoute(gatewayA, gatewayB)).toBe(false);
    expect(gatewayA.address).toBe(a);
    expect(FinanceAiModelWhere.safeParse(gatewayA).success).toBe(true);
    expect(
      sameAiRoute(
        gatewayA,
        gatewayWhere('claude', { connectionId: 'con_gateway_1', name: 'New name', baseUrl: a }),
      ),
    ).toBe(true);

    const localA = await local({ baseUrl: `http://10.100.0.5:11434${long}alpha`, model: 'llama-a' });
    const localB = await local({ baseUrl: `http://10.100.0.5:11434${long}bravo`, model: 'llama-a' });
    expect(sameAiRoute(localA, localB)).toBe(false);
    expect(localA.host).toBe(`http://10.100.0.5:11434${long}alpha`);
    expect(FinanceAiModelWhere.safeParse(localA).success).toBe(true);
    expect(
      sameAiRoute(localA, await local({ baseUrl: `http://10.100.0.5:11434${long}alpha/`, model: 'llama-b' })),
    ).toBe(true);
    expect((await local({ baseUrl: 'http://10.100.0.5:11434/v1', model: 'llama-a' })).host).toBe(
      'http://10.100.0.5:11434/v1',
    );
  });
});
