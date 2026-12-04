// @vitest-environment jsdom
/**
 * Client data helpers and React hooks for Whombat House's Home Assistant inventory
 * (`@whombat/client/house-inventory` and `@whombat/client/house-inventory/react`).
 */
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type {
  HouseInventoryIntegrationView,
  HouseInventoryReadResponse,
  HouseInventoryRelatedResponse,
  HouseInventorySummary,
} from '@whombat/core';
import { HOUSE_INVENTORY_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { type ReactNode, StrictMode } from 'react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import { groupInventoryIntegrations, houseInventoryAvailable, houseInventoryRefusal } from './index';
import {
  useDecideHouseInventory,
  useDropInventoryTokenOnClose,
  useHouseInventory,
  useHouseInventoryRelated,
  useRefreshHouseInventory,
  useSetHouseInventoryToken,
} from './react';

const BURROW = 'maple';
const SOURCE_ID = 'hsr_homeassist01';

const EMPTY_COUNTS = { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 1, total: 1 };

const SUMMARY: HouseInventorySummary = {
  overall: { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 2, total: 2 },
  integrations: { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 2, total: 2 },
  devices: EMPTY_COUNTS,
  byTakeover: { native: 1, server: 0, cloud: 1, none: 0, custom: 0 },
  automations: { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 0, total: 0 },
  scripts: { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 0, total: 0 },
  scenes: { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 0, total: 0 },
  helpers: { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 0, total: 0 },
  notifications: { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 0, total: 0 },
  appleHomeBridges: { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 0, total: 0 },
};

function makeIntegration(
  overrides: Partial<HouseInventoryIntegrationView> &
    Pick<HouseInventoryIntegrationView, 'key' | 'domain' | 'title' | 'takeover'>,
): HouseInventoryIntegrationView {
  return {
    entryId: 'ce_1',
    state: 'loaded',
    source: 'user',
    disabled: false,
    custom: false,
    iotClass: 'local_push',
    nativeIntegration: overrides.takeover === 'native' ? 'hue' : null,
    serverKind: overrides.takeover === 'server' ? 'victron' : null,
    zigbee2mqtt: false,
    entityCount: 2,
    deviceCount: 1,
    devicesCounts: EMPTY_COUNTS,
    devicesTruncated: false,
    devices: [],
    moved: false,
    status: 'blocking',
    decision: null,
    note: null,
    ...overrides,
  };
}

function makeReadResponse(hasAdminToken = false): HouseInventoryReadResponse {
  return {
    houseId: 'hse_maplehouse01',
    sources: [
      {
        sourceId: SOURCE_ID,
        name: 'Maple HA',
        connectionId: 'con_ha000000001',
        readAt: '2026-12-03T18:00:00.000Z',
        hasAdminToken,
        adminTokenExpiresAt: hasAdminToken ? '2026-12-04T18:00:00.000Z' : null,
      },
    ],
    sourceId: SOURCE_ID,
    hasRead: true,
    readAt: '2026-12-03T18:00:00.000Z',
    haVersion: '2026.11.2',
    readWithAdminToken: hasAdminToken,
    hasAdminToken,
    adminTokenExpiresAt: hasAdminToken ? '2026-12-04T18:00:00.000Z' : null,
    missingParts: hasAdminToken ? [] : ['config_entries', 'manifests'],
    summary: SUMMARY,
    page: {
      section: 'integrations',
      integrations: [
        makeIntegration({ key: 'entry:ce_hue', domain: 'hue', title: 'Hue Bridge', takeover: 'native' }),
        makeIntegration({ key: 'entry:ce_tado', domain: 'tado', title: 'Tado', takeover: 'cloud' }),
      ],
      nextCursor: null,
      total: 2,
    },
  };
}

describe('house-inventory pure helpers', () => {
  it('checks owner role and minor 47 for availability', () => {
    expect(houseInventoryAvailable({ owner: true, protocol: SESSION_PROTOCOL })).toBe(true);
    expect(
      houseInventoryAvailable({ owner: true, protocol: { major: 5, minor: HOUSE_INVENTORY_MINOR } }),
    ).toBe(true);
    expect(
      houseInventoryAvailable({ owner: true, protocol: { major: 5, minor: HOUSE_INVENTORY_MINOR - 1 } }),
    ).toBe(false);
    expect(houseInventoryAvailable({ owner: false, protocol: SESSION_PROTOCOL })).toBe(false);
    expect(houseInventoryAvailable({ owner: true, protocol: null })).toBe(false);
  });

  it('extracts declared HouseErrorCode from ApiError details', () => {
    const err = new ApiError(
      400,
      'bad_request',
      'Refused',
      { error: { code: 'bad_request', message: 'Refused', details: { code: 'admin_token_not_admin' } } },
      'house.inventory.token',
      {},
      { code: 'admin_token_not_admin' },
    );
    expect(houseInventoryRefusal(err)).toBe('admin_token_not_admin');
    expect(
      houseInventoryRefusal(
        new ApiError(
          400,
          'bad_request',
          'Unavailable',
          {},
          'house.inventory.refresh',
          {},
          { code: 'source_unavailable' },
        ),
      ),
    ).toBe('source_unavailable');
    expect(
      houseInventoryRefusal(
        new ApiError(400, 'bad_request', 'Other', {}, 'house.inventory.token', {}, { code: 'unknown' }),
      ),
    ).toBeNull();
    expect(houseInventoryRefusal(new Error('plain'))).toBeNull();
  });

  it('groups integrations in native -> server -> cloud -> none order and skips empty buckets', () => {
    const groups = groupInventoryIntegrations([
      makeIntegration({
        key: 'entry:ce_custom',
        domain: 'custom_x',
        title: 'Custom X',
        takeover: 'none',
        custom: true,
      }),
      makeIntegration({ key: 'entry:ce_tado', domain: 'tado', title: 'Tado', takeover: 'cloud' }),
      makeIntegration({ key: 'entry:ce_hue', domain: 'hue', title: 'Hue', takeover: 'native' }),
    ]);
    expect(groups.map((g) => g.takeover)).toEqual(['native', 'cloud', 'none']);
    expect(groups[0]?.integrations[0]?.domain).toBe('hue');
  });
});

describe('house-inventory React hooks', () => {
  it('reads inventory, runs refresh/token/decide mutations, loads related only when opened, and drops token on close', async () => {
    let hasAdminToken = false;
    const seenCalls: { method: string; path: string; body: unknown }[] = [];

    const jsonRes = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const client = fakeClient(async (url, init) => {
      const parsed = new URL(url, 'http://box');
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      seenCalls.push({ method, path: parsed.pathname, body });

      if (method === 'GET' && parsed.pathname.endsWith('/house/inventory')) {
        return jsonRes(makeReadResponse(hasAdminToken));
      }
      if (method === 'POST' && parsed.pathname.endsWith('/house/inventory/token')) {
        const b = body as { token: string | null };
        hasAdminToken = b.token !== null;
        return jsonRes({
          sourceId: SOURCE_ID,
          hasAdminToken,
          adminTokenExpiresAt: hasAdminToken ? '2026-12-04T18:00:00.000Z' : null,
        });
      }
      if (method === 'POST' && parsed.pathname.endsWith('/house/inventory/refresh')) {
        return jsonRes({
          sourceId: SOURCE_ID,
          readAt: '2026-12-03T18:05:00.000Z',
          haVersion: '2026.11.2',
          readWithAdminToken: hasAdminToken,
          hasAdminToken,
          adminTokenExpiresAt: hasAdminToken ? '2026-12-04T18:00:00.000Z' : null,
          missingParts: [],
          summary: SUMMARY,
        });
      }
      if (method === 'POST' && parsed.pathname.endsWith('/house/inventory/decide')) {
        const b = body as { itemKind: string; itemKey: string; decision: string | null };
        return jsonRes({
          sourceId: SOURCE_ID,
          itemKind: b.itemKind,
          itemKey: b.itemKey,
          decision: b.decision,
          note: null,
          status: b.decision ? 'decided' : 'blocking',
          summary: SUMMARY,
        });
      }
      if (method === 'GET' && parsed.pathname.endsWith('/house/inventory/related')) {
        const resp: HouseInventoryRelatedResponse = {
          sourceId: SOURCE_ID,
          targetKind: 'device',
          targetId: 'dev_1',
          targetName: 'Kitchen ceiling',
          haAccessDenied: false,
          automations: [{ id: 'automation.sunset', name: 'Sunset lights' }],
          scripts: [],
          scenes: [],
          groups: [],
          areas: [],
          configEntries: [],
          whombatAutomations: [],
          appleHomeBridges: [],
        };
        return jsonRes(resp);
      }
      throw new Error(`Unexpected request ${method} ${parsed.pathname}`);
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={queryClient}>
        {children}
      </WhombatClientProvider>
    );

    const { result, rerender, unmount } = renderHook(
      ({ relatedDeviceId }: { relatedDeviceId: string | null }) => {
        const inv = useHouseInventory(BURROW, { section: 'integrations' });
        const related = useHouseInventoryRelated(
          BURROW,
          relatedDeviceId ? { sourceId: SOURCE_ID, haDeviceId: relatedDeviceId } : null,
        );
        const setToken = useSetHouseInventoryToken(BURROW);
        const refresh = useRefreshHouseInventory(BURROW);
        const decide = useDecideHouseInventory(BURROW);
        useDropInventoryTokenOnClose(BURROW, SOURCE_ID, inv.data?.hasAdminToken ?? false);
        return { inv, related, setToken, refresh, decide };
      },
      { wrapper, initialProps: { relatedDeviceId: null as string | null } },
    );

    await waitFor(() => expect(result.current.inv.isSuccess).toBe(true));
    expect(result.current.inv.data?.hasAdminToken).toBe(false);
    // `house.inventory.related` was NOT called before a device was opened.
    expect(seenCalls.some((c) => c.path.endsWith('/house/inventory/related'))).toBe(false);

    // Give admin token, refresh, and decide.
    await act(async () => {
      await result.current.setToken.mutateAsync({ sourceId: SOURCE_ID, token: 'temp-admin-tok' });
      result.current.setToken.reset();
    });
    await waitFor(() => expect(result.current.inv.data?.hasAdminToken).toBe(true));
    // Once sent and reset, no mutation keeps the token it sent.
    await waitFor(() =>
      expect(
        JSON.stringify(
          queryClient
            .getMutationCache()
            .getAll()
            .map((m) => m.state.variables),
        ),
      ).not.toContain('temp-admin-tok'),
    );

    await act(async () => {
      await result.current.refresh.mutateAsync({ sourceId: SOURCE_ID });
      await result.current.decide.mutateAsync({
        sourceId: SOURCE_ID,
        itemKind: 'integration',
        itemKey: 'entry:ce_tado',
        decision: 'keep_in_ha',
      });
    });

    // Open one device -> `house.inventory.related` fires on demand.
    rerender({ relatedDeviceId: 'dev_1' });
    await waitFor(() => expect(result.current.related.isSuccess).toBe(true));
    expect(result.current.related.data?.automations).toEqual([
      { id: 'automation.sunset', name: 'Sunset lights' },
    ]);

    // Closing/unmounting drops the held admin token automatically.
    unmount();
    await waitFor(() =>
      expect(
        seenCalls.some(
          (c) =>
            c.path.endsWith('/house/inventory/token') &&
            (c.body as { token?: string | null } | undefined)?.token === null,
        ),
      ).toBe(true),
    );
  });

  it('does not drop the admin token during React Strict Mode double-mount, and always drops on real close even if hasAdminToken has not updated yet', async () => {
    const tokenCalls: { token: string | null }[] = [];
    const client = fakeClient(async (url, init) => {
      const parsed = new URL(url, 'http://box');
      if (init?.method === 'POST' && parsed.pathname.endsWith('/house/inventory/token')) {
        const body = JSON.parse(String(init.body)) as { token: string | null };
        tokenCalls.push(body);
        return new Response(
          JSON.stringify({
            sourceId: SOURCE_ID,
            hasAdminToken: body.token !== null,
            adminTokenExpiresAt: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected request ${init?.method ?? 'GET'} ${parsed.pathname}`);
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <WhombatClientProvider client={client} queryClient={queryClient}>
          {children}
        </WhombatClientProvider>
      </StrictMode>
    );

    // Pass hasAdminToken: false (e.g. closed right after submitting a token before read query refetched).
    const { unmount } = renderHook(
      () => {
        useDropInventoryTokenOnClose(BURROW, SOURCE_ID, false);
      },
      { wrapper },
    );

    // Let a macrotask flush after Strict Mode's mount -> unmount -> remount cycle.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(tokenCalls).toEqual([]);

    // Real unmount drops the token exactly once.
    unmount();
    await waitFor(() => expect(tokenCalls).toEqual([{ sourceId: SOURCE_ID, token: null }]));
  });
});
