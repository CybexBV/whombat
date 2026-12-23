/** Fresh, local connector facts for the private Chat review. Nothing here starts a scan or a setup. */
import {
  canonicalJson,
  type HomeConnectorIntent,
  HomeConnectorLabel,
  type HomeConnectorRequest,
  sha256Hex,
} from '@whombat/core';
import type { ConnectorFamily } from '@whombat/home-api/v2';
import type { HomeAppSession } from '../homeBox/v2/session';
import type { HomeConnection } from './connection';
import type { ConnectorDirectoryAction } from './connectorDirectoryActions';
import {
  type ConnectorDirectoryData,
  directorySession,
  readConnectorDirectory,
} from './connectorDirectoryRead';
import { connectorDirectoryWords } from './connectorDirectorySearch';
import { type ConnectorDirectoryFamily, connectorDirectoryView } from './connectorDirectoryView';
import type { ConnectorQuestionFacts, ConnectorQuestionStart } from './connectorQuestion';
import { connectorStory } from './connectorStories';
import type { HomeConnectorDraft } from './homeQuestion';
import {
  checkHomeQuestion as check,
  currentHome,
  homeIdentity,
  safeConnectorQuestion,
  sameHome,
} from './homeSnapshot';
import { hueGuidePendingForDraft } from './hueGuide';

export type { ConnectorDirectoryAction } from './connectorDirectoryActions';
export {
  type ConnectorDirectoryData,
  type ConnectorDirectoryPending,
  connectorDirectorySupported,
  readConnectorDirectory,
} from './connectorDirectoryRead';
export {
  type ConnectorDirectoryCategory,
  type ConnectorDirectoryEvidence,
  type ConnectorDirectoryWords,
  connectorDirectoryWords,
} from './connectorDirectorySearch';
export * from './connectorDirectoryView';

export type ConnectorDirectoryIntent = Exclude<HomeConnectorIntent, 'place'>;

export type ConnectorDirectoryDestination =
  | { kind: 'search'; query: string }
  | { kind: 'family'; family: string; discovery: string | null; action: ConnectorDirectoryAction | null };

type Requirement = HomeConnectorRequest['requires'][number];
const requirements: Partial<Record<ConnectorFamily['requires'][number], Requirement>> = {
  hue_bridge: 'bridge',
  link_button: 'button',
  knx_interface: 'interface',
  zigbee_coordinator: 'interface',
  network_ready: 'local',
  local_api: 'local',
  modbus_tcp: 'local',
  mqtt_broker: 'local',
  p1_cable: 'interface',
  setup_code: 'code',
};

/**
 * What the assistant hears it called. Only public names: one built for this home has a name somebody gave it there, and
 * keeps a general one. Always the same, whatever language the page is in.
 */
export function connectorPublicName(
  family: Pick<ConnectorDirectoryFamily, 'id' | 'origin' | 'family'>,
  locale?: string | null,
): string {
  const general = connectorDirectoryWords(locale).origin[family.origin];
  if (family.origin === 'this_home') return general;
  const title = connectorStory(family.id)?.name ?? family.family?.title ?? '';
  // A label takes no “/” and no four digits, which could be a code. A title may have both: “KNX / IP”, “Altherma 2026”.
  const plain = title
    .replace(/[^\p{L}\p{M}\p{N} ’'(),–-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const names = [plain, plain.replace(/\s*\S*\d{4}\S*/g, '').trim()];
  return names.find((n) => HomeConnectorLabel.safeParse(n).success && safeConnectorQuestion(n)) ?? general;
}

/** These are entry points for the assistant consent form. The assistant choice can narrow them further. */
export function connectorDirectoryIntents(family: ConnectorDirectoryFamily): ConnectorDirectoryIntent[] {
  if (!family.family) return [];
  const intents: ConnectorDirectoryIntent[] = ['compatibility'];
  if (family.family.setup.some((call) => call !== 'push.setup' && call !== 'sources.set'))
    intents.push('find');
  if (family.evidence !== 'family' && family.evidence !== 'hardware') return intents;
  // An address, a button, a code, a cable: whatever its start is, the assistant may point at it.
  const { how, action, look } = family.start;
  if ((action && how !== 'manage' && how !== 'link') || look || family.found.some((f) => f.action))
    intents.push('start');
  if (family.pending.length) intents.push('resume');
  return intents;
}

function scope(
  session: HomeAppSession,
  intent: ConnectorDirectoryIntent,
  family: ConnectorDirectoryFamily,
  locale?: string | null,
): ConnectorQuestionFacts {
  const who = homeIdentity(session);
  const label = connectorPublicName(family, locale);
  const evidence =
    family.evidence === 'simulated'
      ? 'unverified'
      : family.evidence === 'hardware'
        ? 'verified'
        : family.evidence;
  const requires = new Set<Requirement>();
  for (const key of family.family?.requires ?? []) {
    const need = requirements[key];
    if (need) requires.add(need);
  }
  const eligible = family.found.filter((f) => f.action);
  // Nothing says which found devices one built for this home would match. No count is known.
  const equipment =
    intent === 'compatibility' || family.origin === 'this_home'
      ? undefined
      : intent === 'resume'
        ? family.pending.map((p) => ({ id: p.setup, name: `${p.name} · ${p.address}` }))
        : eligible.map(({ item }) => ({ id: item.id, name: `${item.name} · ${item.address}` }));
  equipment?.sort((a, b) => a.id.localeCompare(b.id));
  check(!equipment || equipment.length <= 999);
  const allowed = connectorDirectoryIntents(family).includes(intent);

  // Bind the entire choice set. A bridge's address can change while its count and displayed name stay
  // the same. Keep its identity local. Ignore passive timestamps and the order observations arrived in.
  const pending = family.pending.map(({ action: _action, ...p }) => p);
  const candidates = eligible
    .map(({ item: { seenAt: _seenAt, ...item }, action }) => ({ item, kind: action?.kind }))
    .sort((a, b) => a.item.id.localeCompare(b.item.id));
  const revision = sha256Hex(
    canonicalJson({
      session: directorySession(session),
      who,
      intent,
      allowed,
      family: family.family,
      routes: family.actions.map((a) => a.kind),
      ...(intent === 'resume' && { pending }),
      ...((intent === 'start' || intent === 'find') && { candidates }),
    }),
  );
  return {
    familyId: family.id,
    family: label,
    requires: [...requires],
    evidence,
    allowed,
    equipment,
    revision,
  };
}

function selected(
  session: HomeAppSession,
  data: ConnectorDirectoryData,
  familyId: string,
  intent: ConnectorDirectoryIntent,
  query: string,
  locale?: string | null,
) {
  const view = connectorDirectoryView(data, { locale, query });
  const family = view.families.find((f) => f.id === familyId);
  check(family?.family && (intent === 'compatibility' || intent === 'resume' || !view.discoveryFailed));
  return { family, facts: scope(session, intent, family, locale) };
}

/** Keep this start object for the lifetime of the question. The existing Home form calls read at
 * preview, send, review and confirmation. A changed session cannot reuse the original selection. */
export function connectorDirectoryQuestion(
  connection: HomeConnection,
  intent: ConnectorDirectoryIntent,
  familyId: string,
  query = '',
  locale?: string | null,
): ConnectorQuestionStart {
  const original = connection.session();
  check(original);
  const who = homeIdentity(original);
  return {
    kind: 'connector',
    intent,
    async read(session) {
      const current = () => original === session && sameHome(connection, who) === session;
      check(current());
      const data = await readConnectorDirectory(session, current);
      check(current());
      return selected(session, data, familyId, intent, query, locale).facts;
    },
  };
}

/** Validate a navigation hint again in the destination tab. A draft can never submit its own action.
 * The caller also keeps the short-lived Chat handoff alive until the person leaves the review. */
export async function validateConnectorDirectoryDraft(
  connection: HomeConnection,
  draft: HomeConnectorDraft,
  active: () => boolean = () => true,
  locale?: string | null,
): Promise<ConnectorDirectoryDestination | null> {
  try {
    const session = connection.session();
    check(session);
    const who = homeIdentity(session);
    const stamp = canonicalJson(draft);
    const current = () =>
      active() &&
      connection.session() === session &&
      sameHome(connection, who) === session &&
      canonicalJson(draft) === stamp;
    check(current() && who.box === draft.box && who.person === draft.person && connection.box === draft.box);
    const { familyId, intent, equipment, revision, query, placements } = draft;
    if (familyId === null) {
      check(
        !equipment &&
          revision === null &&
          !placements.length &&
          (query === null || (HomeConnectorLabel.safeParse(query).success && safeConnectorQuestion(query))),
      );
      return { kind: 'search', query: query?.trim() ?? '' };
    }
    check(query === null && revision?.trim() && (intent === 'place' || !placements.length));
    check((await currentHome(connection, who)) === session && current());
    const data = await readConnectorDirectory(session, current);
    check(current());
    if (intent === 'place') {
      // Only Hue knows the revision of the paired step and the actual lights. A directory read
      // must never resume a guide, which could take over another phone's approval.
      const { pending, connected } = connectorDirectoryView(data, { locale });
      const match = hueGuidePendingForDraft({ box: who.box, connection, role: who.role }, pending, draft);
      const item = pending.find((p) => p.setup === match?.setup);
      check(
        item &&
          connected.some(
            (c) =>
              c.family === familyId &&
              c.id === equipment?.id &&
              c.name === item.name &&
              c.address === item.address &&
              c.readiness !== 'needs_setup',
          ),
      );
      return { kind: 'family', family: familyId, discovery: null, action: item.action };
    }

    const { family, facts } = selected(session, data, familyId, intent, '', locale);
    check(facts.allowed && facts.revision === revision);
    const choices = facts.equipment ?? [];
    const pick = choices.find((e) => e.id === equipment?.id);
    check(choices.length ? pick && pick.name === equipment?.name : equipment === null);
    const destination = { kind: 'family' as const, family: familyId, discovery: null, action: null };
    if (!pick) return destination;
    if (intent === 'resume') {
      const pending = family.pending.find((p) => p.setup === pick.id);
      check(pending);
      return { ...destination, action: pending.action };
    }
    const candidate = family.found.find((f) => f.item.id === pick.id);
    check(candidate?.action);
    return { ...destination, discovery: pick.id, action: intent === 'start' ? candidate.action : null };
  } catch {
    return null;
  }
}
