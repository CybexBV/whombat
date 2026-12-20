/** A connector question stays in this app. Only the approved text and its small set of facts go to private Chat. */
import {
  canonicalJson,
  type HomeConnectorIntent,
  HomeConnectorLabel,
  type HomeConnectorProposal,
  HomeConnectorRequest,
  homeConnectorCanOffer,
  sha256Hex,
} from '@whombat/core';
import type { HomeAppSession } from '../homeBox/v2/session';
import {
  checkHomeQuestion as check,
  type HomeAskOption,
  type HomeIdentity,
  type HomeSnapshot,
  homeIdentity,
  homeQuestionWords,
  safeConnectorQuestion,
} from './homeSnapshot';
import { fillWords } from './words';

/** Read the selected catalogue entry and only the candidates for this step in the signed-in Home session.
 * Keep the stable family id separate from the individual bridge or setup. Names on equipment are local only.
 * For an in-progress setup include its id and current revision or step in revision. Never supply secure form fields. */
export interface ConnectorQuestionFacts {
  familyId: string;
  /** Public catalogue label, never an equipment name. */
  family: string;
  evidence: HomeConnectorRequest['evidence'];
  requires?: readonly HomeConnectorRequest['requires'][number][];
  /** Home offers the requested step to the current person. */
  allowed: boolean;
  equipment?: readonly HomeAskOption[];
  revision?: string;
  devices?: readonly HomeAskOption[];
  rooms?: readonly HomeAskOption[];
}

export interface ConnectorQuestionStart {
  kind: 'connector';
  intent: HomeConnectorIntent;
  /** Read only. Called at preview, share, review and confirmation. */
  read(session: HomeAppSession): Promise<ConnectorQuestionFacts>;
  question?: string;
}

export interface ConnectorSnapshot {
  who: HomeIdentity;
  request: HomeConnectorRequest;
  familyId: string;
  equipment: HomeAskOption[];
  devices: HomeAskOption[];
  rooms: HomeAskOption[];
  revision: string | null;
  read: ConnectorQuestionStart['read'];
}

/** Opening setup or preparing names is a suggestion. The app never gives this assistant control. */
export function connectorTopic(intent: HomeConnectorIntent) {
  return intent === 'compatibility' || intent === 'find'
    ? ('connector' as const)
    : ('connectorSetup' as const);
}

function options(rows: readonly HomeAskOption[] = []) {
  const ids = new Set<string>();
  return rows.map(({ id, name }) => {
    check(id && name && !ids.has(id));
    ids.add(id);
    return { id, name };
  });
}

async function readConnector(
  session: HomeAppSession,
  intent: HomeConnectorIntent,
  read: ConnectorQuestionStart['read'],
): Promise<ConnectorSnapshot> {
  const who = homeIdentity(session);
  const facts = await read(session);
  check(
    canonicalJson(who) === canonicalJson(homeIdentity(session)) &&
      facts.familyId &&
      safeConnectorQuestion(facts.family),
  );
  const equipment = options(facts.equipment);
  const devices = options(intent === 'place' ? facts.devices : []);
  const rooms = options(intent === 'place' ? facts.rooms : []);
  const request = HomeConnectorRequest.parse({
    intent,
    family: facts.family,
    evidence: facts.evidence,
    requires: facts.requires ?? [],
    allowed: facts.allowed,
    ...(facts.equipment && { matches: equipment.length }),
    ...(intent === 'place' && { devices: devices.length, rooms: rooms.length }),
  });
  // An unverified model can't acquire a setup route through an overly broad family action.
  request.allowed = homeConnectorCanOffer(request) && (intent !== 'resume' || !!facts.revision?.trim());
  return {
    who,
    request,
    familyId: facts.familyId,
    equipment,
    devices,
    rooms,
    revision: facts.revision ?? null,
    read,
  };
}

/** Check the local mapping too. Equal counts cannot detect two bridges or lights changing places. */
export function connectorBinding(snapshot: ConnectorSnapshot) {
  const { read: _read, ...scope } = snapshot;
  return sha256Hex(canonicalJson(scope));
}

export async function freshConnectorSnapshot(session: HomeAppSession, snapshot: ConnectorSnapshot) {
  const current = await readConnector(session, snapshot.request.intent, snapshot.read);
  check(connectorBinding(snapshot) === connectorBinding(current));
  return current;
}

export async function connectorQuestionSnapshot(
  session: HomeAppSession,
  start: ConnectorQuestionStart,
  locale?: string | null,
): Promise<HomeSnapshot> {
  const connector = await readConnector(session, start.intent, start.read);
  const { request, devices, rooms } = connector;
  const w = homeQuestionWords(locale).connector;
  const lines = [
    w.intent[request.intent],
    request.family,
    w.evidence[request.evidence],
    ...(request.requires.length
      ? [fillWords(w.needs, { items: request.requires.map((r) => w.requires[r]).join(', ') })]
      : []),
    ...(request.matches === undefined ? [] : [fillWords(w.matches, { count: String(request.matches) })]),
    request.allowed ? w.available : w.unavailable,
  ];
  const names = [...devices, ...rooms].every(
    ({ name }) => HomeConnectorLabel.safeParse(name).success && safeConnectorQuestion(name),
  );
  const describe = (extra: boolean) =>
    [
      ...lines,
      ...(request.intent === 'place'
        ? [
            fillWords(w.devices, { count: String(devices.length) }),
            ...(extra ? devices.map((device, i) => `${i + 1}. ${device.name}`) : []),
            fillWords(w.rooms, { count: String(rooms.length) }),
            ...(extra ? rooms.map((room, i) => `${i + 1}. ${room.name}`) : []),
          ]
        : []),
    ].join('\n');
  return { title: request.family, info: describe(false), extra: describe(names), targets: [], connector };
}

/** One numbered proposal mapped back to the person's local review. Only Home can save it. */
export interface ConnectorPlacement {
  device: HomeAskOption;
  name?: string;
  room?: HomeAskOption;
}

export function connectorPlacements(
  snapshot: ConnectorSnapshot,
  proposal: HomeConnectorProposal,
): ConnectorPlacement[] {
  return (proposal.suggestions ?? []).map((item) => {
    const device = snapshot.devices[item.device - 1];
    const room = item.room === undefined ? undefined : snapshot.rooms[item.room - 1];
    check(device && (!item.room || room) && (!item.name || safeConnectorQuestion(item.name)));
    return {
      device: { ...device },
      ...(item.name && { name: item.name }),
      ...(room && { room: { ...room } }),
    };
  });
}
