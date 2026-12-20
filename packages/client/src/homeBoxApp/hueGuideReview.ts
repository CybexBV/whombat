/** Room choices and Chat suggestions stay local to the person's review of one saved Hue bridge. */
import { canonicalJson, HOME_CONNECTOR_ITEMS_MAX, HomeConnectorLabel, sha256Hex } from '@whombat/core';
import {
  AssistantChoiceOutput,
  type ConnectorsDirectoryOutput,
  type ConnectorsGuideOutput,
  type DevicesList,
  type GuidePlacement,
  HOME_CONNECTOR_SETUP_MINOR,
  HUE_FAMILY,
  Name,
} from '@whombat/home-api/v2';
import type { HomeAppSession } from '../homeBox/v2/session';
import { homeAgentMayApply } from './agentLink';
import type { HomeAppApi } from './api';
import type { ConnectorQuestionStart } from './connectorQuestion';
import type { HomeConnectorDraft } from './homeQuestion';
import { checkHomeQuestion as check, homeIdentity, safeConnectorQuestion, sameHome } from './homeSnapshot';
import type { HueGuideDevice, HueGuideHome, HueGuidePending, HueGuideReview } from './hueGuide';

type Connected = Extract<ConnectorsGuideOutput, { state: 'connected' }>;

/** The list includes other bridges. Keep only the ids Home gave this setup, in Home's order. */
export async function readHueReview(api: HomeAppApi, guide: Connected): Promise<HueGuideReview> {
  const overview = await api.call('overview', {});
  const rooms = overview.floors.flatMap((floor) =>
    floor.rooms.map(({ id, name }) => ({ id, name, floor: floor.name })),
  );
  const roomIds = new Set(rooms.map((r) => r.id));
  const devices = new Map<string, HueGuideDevice>();
  const wanted = new Set(guide.devices);
  check(rooms.length === roomIds.size && guide.devices.length === wanted.size);
  const seen = new Set<string>();
  let after: string | null = null;
  let read = 0;
  while (devices.size < wanted.size) {
    const page: DevicesList = await api.call('devices', {
      maker: 'hue',
      limit: 200,
      ...(after && { after }),
    });
    for (const { id, maker, name, room } of page.rows) {
      if (!wanted.has(id)) continue;
      check(maker === 'hue' && !devices.has(id) && (room === null || roomIds.has(room)));
      devices.set(id, { id, name, room, original: { name, room } });
    }
    after = page.next;
    if (!after) break;
    read += page.rows.length;
    check(page.rows.length && read < page.total && !seen.has(after));
    seen.add(after);
  }
  return {
    devices: guide.devices.map((id) => {
      const row = devices.get(id);
      check(row);
      return row;
    }),
    rooms,
    suggested: false,
  };
}

export function hueChanges(review: HueGuideReview): GuidePlacement[] | null {
  const changes: GuidePlacement[] = [];
  for (const row of review.devices) {
    const name = Name.safeParse(row.name);
    if (!name.success || (row.room !== null && !review.rooms.some((r) => r.id === row.room))) return null;
    const renamed = name.data !== row.original.name;
    const moved = row.room !== row.original.room;
    if (renamed || moved)
      changes.push({ device: row.id, ...(renamed && { name: name.data }), ...(moved && { room: row.room }) });
  }
  return changes;
}

// A reconnect on the same way in is still a different session. No key or nonce enters a draft.
const sessions = new WeakMap<HomeAppSession, number>();
let serial = 0;
function binding(session: HomeAppSession, pending: HueGuidePending, connection: string, revision: number) {
  const state = session.state();
  if (state.state !== 'open') return null;
  const { setup, family, name, address, expires } = pending;
  const who = [sessions.get(session), session.box, state.you.person, state.you.role, state.way, state.route];
  return sha256Hex(canonicalJson([who, setup, revision, family, name, address, expires, connection]));
}

/** Only identifies a row to offer for review. The live guide revision is checked on opening it. */
export function hueGuidePendingForDraft(
  here: HueGuideHome | null,
  pending: readonly HueGuidePending[],
  draft: HomeConnectorDraft | null | undefined,
): HueGuidePending | null {
  const session = here?.connection.session();
  const open = session?.state();
  const connection = here?.connection.state();
  if (
    !here ||
    !session ||
    !sessions.has(session) ||
    open?.state !== 'open' ||
    connection?.phase !== 'open' ||
    connection.you.person !== open.you.person ||
    connection.you.role !== open.you.role ||
    connection.route !== open.route ||
    open.api.major !== 2 ||
    open.api.minor < HOME_CONNECTOR_SETUP_MINOR ||
    (here.role !== 'owner' && here.role !== 'admin') ||
    here.role !== open.you.role ||
    draft?.intent !== 'place' ||
    draft.familyId !== HUE_FAMILY ||
    draft.query !== null ||
    !draft.revision ||
    !draft.equipment ||
    !draft.placements.length ||
    draft.box !== session.box ||
    draft.box !== here.box ||
    here.connection.box !== here.box ||
    draft.person !== open.you.person
  )
    return null;
  const [setup, revision, target, placements, extra] = draft.revision.split(':');
  const row = pending.find((p) => p.family === HUE_FAMILY && p.setup === setup);
  return row &&
    Date.parse(row.expires) > Date.now() &&
    row.name === draft.equipment.name &&
    placements &&
    extra === undefined &&
    Number.isSafeInteger(Number(revision)) &&
    Number(revision) > 0 &&
    binding(session, row, draft.equipment.id, Number(revision)) === target
    ? row
    : null;
}

function original(review: HueGuideReview) {
  return {
    devices: review.devices.map(({ id, original }) => ({ id, ...original })),
    rooms: review.rooms,
  };
}

/** A preview must not resume a setup or take it away from another app. Read only the catalogue,
 * pending setup, connected equipment, placements and assistant choice. Only resume returns a revision. */
async function readPlace(api: HomeAppApi, session: HomeAppSession, guide: Connected, review: HueGuideReview) {
  const { setup } = await api.call('connectors', {});
  check(setup?.hue === true && setup.directory === true && Date.parse(guide.expires) > Date.now());
  let after: string | null = null;
  const seen = new Set<string>();
  let family: string | undefined;
  let found = false;
  const pending: HueGuidePending = {
    setup: guide.setup,
    family: guide.family,
    name: guide.target.name,
    address: guide.target.address,
    expires: guide.expires,
  };
  do {
    const page: ConnectorsDirectoryOutput = await api.call('connectors.directory', after ? { after } : {});
    check(page.pending.some((row) => canonicalJson(row) === canonicalJson(pending)));
    const hue = page.families.find((row) => row.id === HUE_FAMILY);
    if (hue?.setup.includes('connectors.guide') && hue.maker === 'hue') family = hue.title;
    const bridge = page.connections.find((row) => row.id === guide.connection);
    if (bridge) {
      check(
        bridge.family === HUE_FAMILY &&
          bridge.name === guide.target.name &&
          bridge.address === guide.target.address &&
          bridge.bridgeId === guide.target.bridgeId &&
          bridge.readiness !== 'needs_setup' &&
          bridge.devices === guide.devices.length &&
          bridge.deviceIds.length === guide.devices.length &&
          guide.devices.every((id) => bridge.deviceIds.includes(id)),
      );
      found = true;
    }
    after = page.next;
    if (after) {
      check(!seen.has(after));
      seen.add(after);
    }
  } while (after && !(found && family));
  check(found && family);
  const fresh = await readHueReview(api, guide);
  check(canonicalJson(original(fresh)) === canonicalJson(original(review)));
  const choice = AssistantChoiceOutput.parse(await api.call('assistant.choice', { action: 'read' }));
  check(
    choice.status === 'choice' &&
      choice.choice.kind !== 'off' &&
      (choice.choice.kind !== 'chosen' || homeAgentMayApply(choice.choice.rights, 'connectorSetup')),
  );
  if (!sessions.has(session)) sessions.set(session, ++serial);
  return {
    family,
    revision: [
      guide.setup,
      guide.revision,
      binding(session, pending, guide.connection, guide.revision),
      sha256Hex(canonicalJson([original(fresh), choice])),
    ].join(':'),
    devices: fresh.devices.map(({ id, name }) => ({ id, name })),
    rooms: fresh.rooms.map(({ id, name }) => ({ id, name })),
  };
}

/** This reader must survive navigating to private Chat, but not a change of signed-in session. */
export function huePlaceQuestion(
  here: HueGuideHome,
  session: HomeAppSession,
  guide: Connected,
  review: HueGuideReview,
): ConnectorQuestionStart | null {
  if (
    !review.devices.length ||
    review.devices.length > HOME_CONNECTOR_ITEMS_MAX ||
    review.rooms.length > HOME_CONNECTOR_ITEMS_MAX
  )
    return null;
  const who = homeIdentity(session);
  const connection = here.connection;
  const open = connection.state();
  return {
    kind: 'connector',
    intent: 'place',
    async read(current) {
      const live = () => {
        const now = current.state();
        check(
          session === current &&
            sameHome(connection, who) === session &&
            connection.state() === open &&
            now.state === 'open' &&
            now.api.major === 2 &&
            now.api.minor >= HOME_CONNECTOR_SETUP_MINOR,
        );
      };
      const api: HomeAppApi = {
        async call(name, input) {
          live();
          const answer = await session.call(name, input);
          live();
          return answer;
        },
      };
      const facts = await readPlace(api, session, guide, review);
      live();
      check(Date.parse(guide.expires) > Date.now());
      return {
        ...facts,
        familyId: HUE_FAMILY,
        evidence: 'family',
        allowed: true,
        equipment: [{ id: guide.connection, name: guide.target.name }],
      };
    },
  };
}

/** All or nothing. Compare ids and names, not just how many rooms or devices there are. */
export async function hueSuggestedReview(
  api: HomeAppApi,
  session: HomeAppSession,
  guide: Connected,
  review: HueGuideReview,
  draft: HomeConnectorDraft,
): Promise<HueGuideReview> {
  const who = homeIdentity(session);
  check(
    draft.box === who.box &&
      draft.person === who.person &&
      draft.intent === 'place' &&
      draft.familyId === HUE_FAMILY &&
      draft.query === null &&
      draft.equipment?.id === guide.connection &&
      draft.equipment.name === guide.target.name &&
      draft.placements.length &&
      draft.placements.length <= HOME_CONNECTOR_ITEMS_MAX,
  );
  const facts = await readPlace(api, session, guide, review);
  check(facts.revision === draft.revision);
  const changes = new Map<string, HueGuideDevice>();
  for (const { device, name, room } of draft.placements) {
    const row = review.devices.find((d) => d.id === device.id && d.original.name === device.name);
    check(row && !changes.has(row.id) && (room || name !== undefined));
    if (room) check(review.rooms.some((r) => r.id === room.id && r.name === room.name));
    if (name !== undefined) check(HomeConnectorLabel.safeParse(name).success && safeConnectorQuestion(name));
    changes.set(row.id, { ...row, name: name ?? row.name, room: room?.id ?? row.room });
  }
  return { ...review, suggested: true, devices: review.devices.map((d) => changes.get(d.id) ?? d) };
}
