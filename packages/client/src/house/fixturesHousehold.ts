/**
 * The household's parts of the House fixture world (`./fixtures.ts`), layered over it the way the house's own
 * integrations are (`../houseNative/fixtures.ts`): the members of `docs/design-handoff/house/house.html` (Anna, Mara,
 * Tijn and Noor, with what Sam lets each do and the tiles their For you starts with), `house.permissions.set`, and a
 * made-up inventory of the house's Home Assistant (`house.inventory.*`). Everything here is made up.
 */
import type {
  HouseInventoryAppleHomeBridgeView,
  HouseInventoryAutomationView,
  HouseInventoryDecision,
  HouseInventoryDeviceView,
  HouseInventoryHelperView,
  HouseInventoryIntegrationView,
  HouseInventoryItemKind,
  HouseInventoryMissingPart,
  HouseInventoryNotificationView,
  HouseInventoryReadResponse,
  HouseInventoryRelatedResponse,
  HouseInventorySceneView,
  HouseInventoryScriptView,
  HouseInventoryStatus,
  HouseInventoryStatusCounts,
  HouseInventorySummary,
  HouseInventoryTakeover,
  HouseMemberPermissionRow,
  HouseMemberPermissions,
  HouseSettingsResponse,
  HouseTileRef,
} from '@whombat/core';
import { api, matchPath } from '@whombat/core/contracts';
import { createHouseEnergyPicksFixtureWorld } from '../house-history/fixturesEnergyPicks';
import { createHouseAppleHomeFixtureWorld } from './fixturesAppleHome';

const HOUSE_ID = 'hse_fixture_thuis';
const HA_SOURCE_ID = 'hsr_ha_thuis';
const HA_CONN_ID = 'con_ha_thuis';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function errJson(status: number, code: string, message: string, details?: Record<string, unknown>): Response {
  return json({ error: { code, message, ...(details ? { details } : {}) } }, status);
}

const room = (slug: string): HouseTileRef => ({ kind: 'room', roomId: `hrm_${slug}` });
const PERMS = (p: Partial<HouseMemberPermissions>): HouseMemberPermissions => ({
  see: false,
  use: false,
  doors: false,
  cameras: false,
  alerts: false,
  technical: false,
  ...p,
});

/** The reference's members: what Sam lets each do, and what their row starts with. */
function seedMembers(): HouseMemberPermissionRow[] {
  return [
    {
      principalId: 'prn_anna',
      name: 'Anna',
      access: 'work',
      role: 'member',
      permissions: PERMS({ see: true, use: true, doors: true, alerts: true }),
      defaultForYou: [
        room('kanna'),
        room('keuken'),
        room('irrigatie'),
        { kind: 'door', deviceId: 'hdv_door_poort', capabilityId: 'hcp_door_poort' },
      ],
    },
    {
      principalId: 'prn_mara',
      name: 'Mara',
      access: 'ask',
      role: 'member',
      permissions: PERMS({ see: true, use: true }),
      defaultForYou: [room('mara'), room('kidsbad'), room('chill')],
    },
    {
      principalId: 'prn_tijn',
      name: 'Tijn',
      access: 'talk',
      role: 'member',
      permissions: PERMS({ see: true, use: true }),
      defaultForYou: [room('tijn'), room('kidsbad'), room('chill'), room('zolder')],
    },
    {
      principalId: 'prn_noor',
      name: 'Noor',
      access: 'ask',
      role: 'member',
      permissions: PERMS({ see: true }),
      defaultForYou: [room('woonkamer'), room('keuken'), room('buiten')],
    },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// A made-up Home Assistant inventory
// ---------------------------------------------------------------------------------------------------------------

interface FixtureInvDevice {
  key: string;
  name: string;
  manufacturer: string | null;
  model: string | null;
  areaName: string | null;
  entityCount: number;
  moved: boolean;
  appleHome: boolean;
}

interface FixtureInvIntegration {
  key: string;
  domain: string;
  title: string;
  takeover: HouseInventoryTakeover;
  nativeIntegration: HouseInventoryIntegrationView['nativeIntegration'];
  serverKind: HouseInventoryIntegrationView['serverKind'];
  custom: boolean;
  iotClass: string | null;
  state: string | null;
  zigbee2mqtt: boolean;
  devices: FixtureInvDevice[];
}

function dev(
  key: string,
  name: string,
  areaName: string | null,
  more: Partial<FixtureInvDevice> = {},
): FixtureInvDevice {
  return {
    key: `dev:${key}`,
    name,
    manufacturer: null,
    model: null,
    areaName,
    entityCount: 2,
    moved: false,
    appleHome: false,
    ...more,
  };
}

function integ(
  key: string,
  domain: string,
  title: string,
  takeover: HouseInventoryTakeover,
  devices: FixtureInvDevice[],
  more: Partial<FixtureInvIntegration> = {},
): FixtureInvIntegration {
  return {
    key: `entry:${key}`,
    domain,
    title,
    takeover,
    nativeIntegration: null,
    serverKind: null,
    custom: false,
    iotClass: 'local_push',
    state: 'loaded',
    zigbee2mqtt: false,
    devices,
    ...more,
  };
}

function seedIntegrations(): FixtureInvIntegration[] {
  return [
    integ(
      'hue',
      'hue',
      'Hue Bridge',
      'native',
      [
        dev('hue_spots', 'Spots keuken', 'Keuken', { manufacturer: 'Signify', model: 'GU10', moved: true }),
        dev('hue_eettafel', 'Hanglamp eettafel', 'Keuken', { manufacturer: 'Signify', model: 'E27' }),
        dev('hue_leeslamp', 'Leeslamp', 'Woonkamer', {
          manufacturer: 'Signify',
          model: 'E27',
          appleHome: true,
        }),
        dev('hue_bank', 'Lamp naast de bank', 'Woonkamer', { manufacturer: 'Signify' }),
        dev('hue_tuin', 'Tuinspots', 'Buiten', { manufacturer: 'Signify', appleHome: true }),
      ],
      { nativeIntegration: 'hue' },
    ),
    integ(
      'shelly',
      'shelly',
      'Shelly',
      'native',
      [
        dev('shelly_poort', 'Poort relais', 'Buiten', { manufacturer: 'Shelly', model: 'Plus 1' }),
        dev('shelly_pomp', 'Pomp vijver', 'Tuinhuis', { manufacturer: 'Shelly', model: 'Plug S' }),
        dev('shelly_kerst', 'Kerstverlichting', 'Buiten', { manufacturer: 'Shelly', model: 'Plug S' }),
      ],
      { nativeIntegration: 'shelly' },
    ),
    integ(
      'z2m',
      'mqtt',
      'Zigbee2MQTT',
      'native',
      [
        dev('z2m_deur', 'Contact achterdeur', 'Bijkeuken', { manufacturer: 'Aqara' }),
        dev('z2m_vriezer', 'Vriezer temperatuur', 'Bijkeuken', { manufacturer: 'Aqara' }),
        dev('z2m_badkamer', 'Vochtsensor badkamer', 'Badkamer kids', { manufacturer: 'Aqara' }),
      ],
      { nativeIntegration: 'zigbee', zigbee2mqtt: true },
    ),
    integ(
      'homewizard',
      'homewizard',
      'HomeWizard P1',
      'native',
      [dev('hw_p1', 'P1-meter', 'Technical', { manufacturer: 'HomeWizard', model: 'HWE-P1', moved: true })],
      { nativeIntegration: 'homewizard' },
    ),
    integ(
      'victron',
      'victron',
      'Victron GX',
      'server',
      [
        dev('vic_gx', 'Cerbo GX', null, { manufacturer: 'Victron Energy' }),
        dev('vic_mppt', 'Zonnelader', null, { manufacturer: 'Victron Energy' }),
      ],
      { serverKind: 'victron', custom: true, iotClass: 'local_polling' },
    ),
    integ(
      'protect',
      'unifiprotect',
      'UniFi Protect',
      'server',
      [dev('pro_oprit', 'Camera oprit', 'Buiten', { manufacturer: 'Ubiquiti' })],
      { serverKind: 'unifi_protect' },
    ),
    integ(
      'miele',
      'miele',
      'Miele',
      'cloud',
      [
        dev('miele_vaat', 'Vaatwasser', 'Keuken', { manufacturer: 'Miele' }),
        dev('miele_was', 'Wasmachine', 'Bijkeuken', { manufacturer: 'Miele' }),
      ],
      { iotClass: 'cloud_push' },
    ),
    integ(
      'cast',
      'cast',
      'Google Cast',
      'none',
      [dev('cast_tv', 'Tv woonkamer', 'Woonkamer', { manufacturer: 'Google' })],
      {},
    ),
    integ(
      'afval',
      'afvalwijzer',
      'Afvalwijzer',
      'none',
      [dev('afval', 'Afvalkalender', null, { entityCount: 4 })],
      { custom: true, iotClass: 'cloud_polling' },
    ),
    integ(
      'mobile',
      'mobile_app',
      'Telefoon van Anna',
      'none',
      [dev('anna_phone', 'Telefoon van Anna', null)],
      {
        state: 'setup_retry',
      },
    ),
  ];
}

interface FixtureInvItem {
  kind: Exclude<HouseInventoryItemKind, 'integration' | 'device'>;
  key: string;
  name: string;
  entityId: string;
}

function seedItems(): FixtureInvItem[] {
  return [
    {
      kind: 'automation',
      key: 'aut:licht_avond',
      name: 'Licht aan bij zonsondergang',
      entityId: 'automation.licht_avond',
    },
    { kind: 'automation', key: 'aut:vriezer', name: 'Vriezer te warm', entityId: 'automation.vriezer' },
    {
      kind: 'automation',
      key: 'aut:poort',
      name: 'Poort dicht na tien minuten',
      entityId: 'automation.poort',
    },
    { kind: 'script', key: 'scr:welterusten', name: 'Welterusten', entityId: 'script.welterusten' },
    { kind: 'scene', key: 'scn:film', name: 'Film kijken', entityId: 'scene.film' },
    { kind: 'helper', key: 'hlp:vakantie', name: 'Vakantie', entityId: 'input_boolean.vakantie' },
    { kind: 'notification', key: 'ntf:anna', name: 'Telefoon van Anna', entityId: 'notify.mobile_app_anna' },
    { kind: 'apple_home', key: 'hk:bridge', name: 'HASS Bridge', entityId: 'homekit.bridge' },
  ];
}

const ITEM_SECTION: Record<FixtureInvItem['kind'], HouseInventoryReadResponse['page']['section']> = {
  automation: 'automations',
  script: 'scripts',
  scene: 'scenes',
  helper: 'helpers',
  notification: 'notifications',
  apple_home: 'apple_home',
};

function emptyCounts(): HouseInventoryStatusCounts {
  return { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 0, total: 0 };
}

function count(
  c: HouseInventoryStatusCounts,
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision | null,
) {
  c.total += 1;
  if (status === 'moved') c.moved += 1;
  else if (status === 'decided') {
    c.decided += 1;
    if (decision === 'keep_in_ha') c.keepInHa += 1;
    else if (decision === 'drop') c.drop += 1;
  } else c.blocking += 1;
}

export interface HouseHouseholdFixtureOptions {
  /** Off: the base world as it is (no members, no inventory). */
  kind?: 'off' | 'seeded' | undefined;
  /** Who looks: the owner (Sam, the default) or a member (Anna, with what Sam lets her do). */
  viewer?: 'owner' | 'member' | undefined;
}

/** Wraps `base` (the House fixture world) with the household's members and the Home Assistant inventory. */
export function createHouseHouseholdFixtureWorld(
  options: HouseHouseholdFixtureOptions = {},
  inner: (req: Request) => Promise<Response | null> = async () => null,
) {
  const on = (options.kind ?? 'seeded') === 'seeded';
  // Sam's Apple Home bridge and energy meter picks sit under the household (`fixturesAppleHome.ts`, `fixturesEnergyPicks.ts`).
  const energyPicks = createHouseEnergyPicksFixtureWorld({ viewer: options.viewer }, inner);
  const appleHome = createHouseAppleHomeFixtureWorld({ viewer: options.viewer }, (req) =>
    energyPicks.handle(req),
  );
  const base = on ? (req: Request) => appleHome.handle(req) : inner;
  const asMember = options.viewer === 'member';
  const members = seedMembers();
  // The member who looks in the member's world: Anna.
  const me = members[0] as HouseMemberPermissionRow;
  // Her row's first write: every read of the overview waits for it, so two reads at once both see her row.
  let memberRow: Promise<unknown> | null = null;
  const integrations = seedIntegrations();
  const items = seedItems();
  const decisions = new Map<string, { decision: HouseInventoryDecision; note: string | null }>([
    ['integration:entry:cast', { decision: 'keep_in_ha', note: null }],
    ['integration:entry:afval', { decision: 'drop', note: null }],
    ['automation:aut:poort', { decision: 'keep_in_ha', note: null }],
  ]);
  let readAt: string | null = new Date(2026, 11, 3, 18, 31).toISOString();
  let adminUntil: string | null = null;
  let readWithAdmin = false;
  const missing = (): HouseInventoryMissingPart[] =>
    readWithAdmin ? [] : ['automation_configs', 'script_configs', 'homekit_filters'];

  const decisionOf = (kind: HouseInventoryItemKind, key: string) => decisions.get(`${kind}:${key}`) ?? null;

  const deviceView = (ig: FixtureInvIntegration, d: FixtureInvDevice): HouseInventoryDeviceView => {
    const own = decisionOf('device', d.key);
    const inherited = own ? null : decisionOf('integration', ig.key);
    const decision = own?.decision ?? inherited?.decision ?? null;
    const status: HouseInventoryStatus = d.moved ? 'moved' : decision ? 'decided' : 'blocking';
    return {
      key: d.key,
      integrationKey: ig.key,
      haDeviceId: d.key.slice(4),
      primaryEntityId: null,
      name: d.name,
      manufacturer: d.manufacturer,
      model: d.model,
      areaName: d.areaName,
      entityCount: d.entityCount,
      disabled: false,
      whombatDeviceId: d.moved ? `hdv_${d.key.slice(4)}` : null,
      moved: d.moved,
      exposedToAppleHome: d.appleHome,
      status,
      decision: d.moved ? null : decision,
      decisionInherited: !d.moved && !own && Boolean(inherited),
      note: own?.note ?? null,
    };
  };

  const integrationView = (ig: FixtureInvIntegration): HouseInventoryIntegrationView => {
    const devices = ig.devices.map((d) => deviceView(ig, d));
    const counts = emptyCounts();
    for (const d of devices) count(counts, d.status, d.decision);
    const own = decisionOf('integration', ig.key);
    const status: HouseInventoryStatus =
      devices.length > 0
        ? counts.moved === devices.length
          ? 'moved'
          : counts.blocking === 0
            ? 'decided'
            : 'blocking'
        : own
          ? 'decided'
          : 'blocking';
    return {
      key: ig.key,
      entryId: ig.key.slice(6),
      domain: ig.domain,
      title: ig.title,
      state: ig.state,
      source: 'user',
      disabled: false,
      custom: ig.custom,
      iotClass: ig.iotClass,
      takeover: ig.takeover,
      nativeIntegration: ig.nativeIntegration,
      serverKind: ig.serverKind,
      zigbee2mqtt: ig.zigbee2mqtt,
      entityCount: ig.devices.reduce((n, d) => n + d.entityCount, 0),
      deviceCount: devices.length,
      devicesCounts: counts,
      devicesTruncated: false,
      devices,
      moved: status === 'moved',
      status,
      decision: own?.decision ?? null,
      note: own?.note ?? null,
    };
  };

  const itemView = (it: FixtureInvItem) => {
    const d = decisionOf(it.kind, it.key);
    return {
      status: (d ? 'decided' : 'blocking') as HouseInventoryStatus,
      decision: d?.decision ?? null,
      note: d?.note ?? null,
    };
  };

  const summary = (): HouseInventorySummary => {
    const s: HouseInventorySummary = {
      overall: emptyCounts(),
      integrations: emptyCounts(),
      devices: emptyCounts(),
      byTakeover: { native: 0, server: 0, cloud: 0, none: 0, custom: 0 },
      automations: emptyCounts(),
      scripts: emptyCounts(),
      scenes: emptyCounts(),
      helpers: emptyCounts(),
      notifications: emptyCounts(),
      appleHomeBridges: emptyCounts(),
    };
    for (const ig of integrations) {
      const v = integrationView(ig);
      count(s.integrations, v.status, v.decision);
      s.byTakeover[ig.takeover] += 1;
      if (ig.custom) s.byTakeover.custom += 1;
      for (const d of v.devices) {
        count(s.devices, d.status, d.decision);
        count(s.overall, d.status, d.decision);
      }
    }
    const bucket: Record<FixtureInvItem['kind'], keyof HouseInventorySummary> = {
      automation: 'automations',
      script: 'scripts',
      scene: 'scenes',
      helper: 'helpers',
      notification: 'notifications',
      apple_home: 'appleHomeBridges',
    };
    for (const it of items) {
      const v = itemView(it);
      count(s[bucket[it.kind]] as HouseInventoryStatusCounts, v.status, v.decision);
      count(s.overall, v.status, v.decision);
    }
    return s;
  };

  const sources = () => [
    {
      sourceId: HA_SOURCE_ID,
      name: 'Home Assistant · Thuis',
      connectionId: HA_CONN_ID,
      readAt,
      hasAdminToken: adminUntil !== null,
      adminTokenExpiresAt: adminUntil,
    },
  ];

  const statusMatches = (status: HouseInventoryStatus, filter: string | null) =>
    !filter || filter === 'all' || filter === status;

  const page = (url: URL): HouseInventoryReadResponse['page'] => {
    const section = url.searchParams.get('section') ?? 'integrations';
    const statusFilter = url.searchParams.get('status');
    const takeover = url.searchParams.get('takeover');
    if (section === 'integrations') {
      const list = integrations
        .filter(
          (ig) =>
            !takeover || takeover === 'all' || (takeover === 'custom' ? ig.custom : ig.takeover === takeover),
        )
        .map(integrationView)
        .filter((v) => statusMatches(v.status, statusFilter));
      return { section: 'integrations', integrations: list, nextCursor: null, total: list.length };
    }
    if (section === 'devices') {
      const key = url.searchParams.get('integrationKey');
      const list = integrations
        .filter((ig) => !key || ig.key === key)
        .flatMap((ig) => ig.devices.map((d) => deviceView(ig, d)))
        .filter((v) => statusMatches(v.status, statusFilter));
      return { section: 'devices', integrationKey: key, devices: list, nextCursor: null, total: list.length };
    }
    const kind = (Object.keys(ITEM_SECTION) as FixtureInvItem['kind'][]).find(
      (k) => ITEM_SECTION[k] === section,
    );
    const list = items
      .filter((it) => it.kind === kind)
      .map((it) => ({ it, v: itemView(it) }))
      .filter(({ v }) => statusMatches(v.status, statusFilter));
    const refs = { deviceRefs: [], entityIds: [], areaIds: [], floorIds: [], labelIds: [] };
    switch (section) {
      case 'automations':
        return {
          section,
          automations: list.map(
            ({ it, v }): HouseInventoryAutomationView => ({
              key: it.key,
              entityId: it.entityId,
              alias: it.name,
              enabled: true,
              configReadable: readWithAdmin,
              ...refs,
              ...v,
            }),
          ),
          nextCursor: null,
          total: list.length,
        };
      case 'scripts':
        return {
          section,
          scripts: list.map(
            ({ it, v }): HouseInventoryScriptView => ({
              key: it.key,
              entityId: it.entityId,
              alias: it.name,
              configReadable: readWithAdmin,
              ...refs,
              ...v,
            }),
          ),
          nextCursor: null,
          total: list.length,
        };
      case 'scenes':
        return {
          section,
          scenes: list.map(
            ({ it, v }): HouseInventorySceneView => ({
              key: it.key,
              entityId: it.entityId,
              name: it.name,
              configReadable: true,
              ...refs,
              ...v,
            }),
          ),
          nextCursor: null,
          total: list.length,
        };
      case 'helpers':
        return {
          section,
          helpers: list.map(
            ({ it, v }): HouseInventoryHelperView => ({
              key: it.key,
              entityId: it.entityId,
              entryId: null,
              kind: 'input_boolean',
              name: it.name,
              ...v,
            }),
          ),
          nextCursor: null,
          total: list.length,
        };
      case 'notifications':
        return {
          section,
          notifications: list.map(
            ({ it, v }): HouseInventoryNotificationView => ({
              key: it.key,
              service: it.entityId,
              name: it.name,
              description: null,
              ...v,
            }),
          ),
          nextCursor: null,
          total: list.length,
        };
      default:
        return {
          section: 'apple_home',
          appleHomeBridges: list.map(
            ({ it, v }): HouseInventoryAppleHomeBridgeView => ({
              key: it.key,
              entryId: 'hk_entry',
              title: it.name,
              mode: 'bridge',
              state: 'loaded',
              disabled: false,
              filterReadable: readWithAdmin,
              filter: null,
              exposedEntityCount: 2,
              exposedDeviceCount: 2,
              sampleEntities: ['light.leeslamp', 'light.tuinspots'],
              ...v,
            }),
          ),
          nextCursor: null,
          total: list.length,
        };
    }
  };

  const readBody = async (req: Request): Promise<Record<string, unknown>> => {
    try {
      return (await req.json()) as Record<string, unknown>;
    } catch {
      return {};
    }
  };

  async function handle(req: Request): Promise<Response | null> {
    if (!on) return base(req);
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = req.method.toUpperCase();

    if (asMember) return asMemberHandle(req, url, path, method);

    if (method === 'GET' && matchPath(api.house.settings.path, path)) {
      const res = await base(req);
      if (!res?.ok) return res;
      const settings = (await res.json()) as HouseSettingsResponse;
      return json({ ...settings, members });
    }

    if (method === 'PUT' && matchPath(api.house['permissions.set'].path, path)) {
      const body = await readBody(req);
      const row = members.find((m) => m.principalId === body.principalId);
      if (!row) return errJson(404, 'not_found', 'Member not found', { code: 'not_found' });
      const p = body.permissions as HouseMemberPermissions | undefined;
      if (p) row.permissions = p.see ? { ...p } : PERMS({});
      if (Array.isArray(body.defaultForYou)) row.defaultForYou = body.defaultForYou as HouseTileRef[];
      return json({ member: row });
    }

    if (method === 'GET' && matchPath(api.house['inventory.read'].path, path)) {
      const res: HouseInventoryReadResponse = {
        houseId: HOUSE_ID,
        sources: sources(),
        sourceId: HA_SOURCE_ID,
        hasRead: readAt !== null,
        readAt,
        haVersion: '2026.11.3',
        readWithAdminToken: readWithAdmin,
        hasAdminToken: adminUntil !== null,
        adminTokenExpiresAt: adminUntil,
        missingParts: missing(),
        summary: readAt ? summary() : null,
        page: page(url),
      };
      return json(res);
    }

    if (method === 'POST' && matchPath(api.house['inventory.refresh'].path, path)) {
      readAt = new Date().toISOString();
      readWithAdmin = adminUntil !== null;
      return json({
        sourceId: HA_SOURCE_ID,
        readAt,
        haVersion: '2026.11.3',
        readWithAdminToken: readWithAdmin,
        hasAdminToken: adminUntil !== null,
        adminTokenExpiresAt: adminUntil,
        missingParts: missing(),
        summary: summary(),
      });
    }

    if (method === 'POST' && matchPath(api.house['inventory.token'].path, path)) {
      const body = await readBody(req);
      adminUntil = typeof body.token === 'string' ? new Date(Date.now() + 24 * 3600_000).toISOString() : null;
      if (!adminUntil) readWithAdmin = false;
      return json({
        sourceId: HA_SOURCE_ID,
        hasAdminToken: adminUntil !== null,
        adminTokenExpiresAt: adminUntil,
      });
    }

    if (method === 'POST' && matchPath(api.house['inventory.decide'].path, path)) {
      const body = await readBody(req);
      const itemKind = body.itemKind as HouseInventoryItemKind;
      const itemKey = String(body.itemKey ?? '');
      const decision = (body.decision as HouseInventoryDecision | null) ?? null;
      const id = `${itemKind}:${itemKey}`;
      if (decision) decisions.set(id, { decision, note: (body.note as string | null | undefined) ?? null });
      else decisions.delete(id);
      const ig = integrations.find((i) => i.key === itemKey);
      const d = integrations
        .flatMap((i) => i.devices.map((x) => ({ i, x })))
        .find(({ x }) => x.key === itemKey);
      const status: HouseInventoryStatus = ig
        ? integrationView(ig).status
        : d
          ? deviceView(d.i, d.x).status
          : decision
            ? 'decided'
            : 'blocking';
      return json({
        sourceId: HA_SOURCE_ID,
        itemKind,
        itemKey,
        decision,
        note: null,
        status,
        summary: summary(),
      });
    }

    if (method === 'GET' && matchPath(api.house['inventory.related'].path, path)) {
      const target = url.searchParams.get('haDeviceId') ?? url.searchParams.get('entityId') ?? '';
      const found = integrations.flatMap((i) => i.devices).find((x) => x.key === `dev:${target}`);
      const res: HouseInventoryRelatedResponse = {
        sourceId: HA_SOURCE_ID,
        targetKind: 'device',
        targetId: target || 'unknown',
        targetName: found?.name ?? 'Device',
        haAccessDenied: !readWithAdmin && target === 'shelly_poort',
        automations:
          target === 'shelly_poort' ? [{ id: 'automation.poort', name: 'Poort dicht na tien minuten' }] : [],
        scripts: target === 'hue_leeslamp' ? [{ id: 'script.welterusten', name: 'Welterusten' }] : [],
        scenes: target === 'hue_leeslamp' ? [{ id: 'scene.film', name: 'Film kijken' }] : [],
        groups: [],
        areas: found?.areaName ? [{ id: 'area', name: found.areaName }] : [],
        configEntries: [],
        whombatAutomations:
          target === 'hue_leeslamp'
            ? [{ automationId: 'aut_fixture_avond', name: 'Avondlicht', enabled: true }]
            : [],
        appleHomeBridges: found?.appleHome ? [{ id: 'hk_entry', name: 'HASS Bridge' }] : [],
      };
      return json(res);
    }

    return base(req);
  }

  /**
   * The member's world: `house.status` as Anna, her overview without what Sam keeps from her (Technical, alerts), her
   * row starting with Sam's picks for her, and nothing of the owner's (settings, devices, inventory) answering.
   */
  async function asMemberHandle(
    req: Request,
    url: URL,
    path: string,
    method: string,
  ): Promise<Response | null> {
    if (method === 'GET' && matchPath(api.house.status.path, path)) {
      const res = await base(req);
      if (!res?.ok) return res;
      const status = (await res.json()) as { exists: boolean };
      return json(status.exists ? { ...status, role: 'member', permissions: me.permissions } : status);
    }
    if (method === 'GET' && matchPath(api.house.overview.path, path)) {
      // Her row starts with what Sam picked for her: the base world keeps one For you, hers here.
      memberRow ??= base(
        new Request(new URL(api.house['forYou.set'].path.replace(':burrow', 'x'), url).toString(), {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ tiles: me.defaultForYou }),
        }),
      );
      await memberRow;
      const res = await base(req);
      if (!res?.ok) return res;
      const overview = (await res.json()) as Record<string, unknown>;
      const p = me.permissions;
      return json({
        ...overview,
        doors: p.doors ? overview.doors : null,
        technical: p.technical ? overview.technical : null,
        technicalGroupName: p.technical ? overview.technicalGroupName : null,
        alerts: p.alerts ? (overview.alerts ?? null) : null,
      });
    }
    const ownerOnly = [
      api.house.settings,
      api.house.devices,
      api.house['permissions.set'],
      api.house['rooms.set'],
      api.house['devices.set'],
      api.house['people.set'],
      api.house.remove,
      api.house['inventory.read'],
      api.house['inventory.refresh'],
      api.house['inventory.token'],
      api.house['inventory.decide'],
      api.house['inventory.related'],
    ];
    if (ownerOnly.some((ep) => matchPath(ep.path, path))) {
      return errJson(404, 'not_found', 'House not found', { code: 'not_found' });
    }
    return base(req);
  }

  return { handle };
}
