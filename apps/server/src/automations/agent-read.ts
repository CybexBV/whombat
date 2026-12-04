/**
 * What the agent reads of the person's automations (MCP `automation_read`, docs/decisions/automation-chat.md):
 * each one in a line, and one in full to change it — its live definition, the plan waiting for a yes and its keys. Only
 * in the person's own turns, like `draft_automation`.
 */
import {
  type AgentAutomationDetail,
  type AgentAutomationSummary,
  type AgentChannel,
  type AgentFindMyPerson,
  type AgentHelpdeskConnection,
  type AgentHomeConnection,
  type AgentHouseContext,
  type AgentMailConnection,
  type AgentTrackerConnection,
  type AgentUpsServer,
  AUTOMATION_AUTHORING_GUIDE,
  AUTOMATION_PLAN_NOT_HERE,
  type Automation,
  CONNECTOR_PROVIDER_LABELS,
  HELPDESK_CATALOG_IDS,
  type JsonObject,
  type McpToolOutput,
  powerCutDefinition,
} from '@whombat/core';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { channelRows } from '../channels/view';
import type { Db } from '../db/client';
import { automationPlans, automations, catalogConnections } from '../db/schema/index';
import { HOSTS_API, seg } from '../hosts/client';
import { findMyFor } from '../hosts/findmy';
import { findMyConnections, macOf } from '../hosts/findmy-connection';
import { keptPlaces } from '../hosts/findmy-places';
import { toHostServerDetail } from '../hosts/map';
import { serverThingId } from '../hosts/quiet-lines';
import { hostsFor, WHOMBAT_ACTOR } from '../hosts/service';
import { houseContextForAgent } from '../house/automations-agent';
import { burrowLocale } from '../i18n/locale';
import { forbidden } from '../lib/errors';
import { personMailConnections } from '../mail-triggers/index';
import type { ToolContext } from '../mcp/tools';
import { askedByMember } from '../runtime/asker';
import { outsidersTurn } from '../runtime/person';
import { TRACKER_CATALOG_ID } from '../trackers/connection';
import {
  ACTION_AUTOMATIONS_LATER,
  DIRECT_AUTOMATIONS_LATER,
  FIND_MY_AUTOMATIONS_LATER,
  HELPDESK_AUTOMATIONS_LATER,
  HOUSE_AUTOMATIONS_LATER,
  MAIL_AUTOMATIONS_LATER,
  THING_AUTOMATIONS_LATER,
} from './release-gate';
import { loadAutomationRow, toAutomation } from './store';

function summaryOf(a: Automation): AgentAutomationSummary {
  return {
    id: a.id,
    name: a.name,
    state: a.currentVersion === null ? 'waiting' : a.status === 'published' ? 'on' : 'off',
    description: a.description,
    summary: a.summary,
    lastRun: a.lastRun
      ? {
          number: a.lastRun.number,
          status: a.lastRun.status,
          at: a.lastRun.finishedAt ?? a.lastRun.startedAt,
        }
      : null,
  };
}

/**
 * The burrow's tracker connections, for a tracker trigger's `connectionId`: an agent's own connections leave them out
 * (it never calls a tracker itself), so without this list it can't name one.
 */
async function trackerConnectionsOf(db: Db, burrowId: string): Promise<AgentTrackerConnection[]> {
  const rows = await db
    .select({
      id: catalogConnections.id,
      label: catalogConnections.label,
      baseUrl: catalogConnections.baseUrl,
      status: catalogConnections.status,
    })
    .from(catalogConnections)
    .where(
      and(eq(catalogConnections.burrowId, burrowId), eq(catalogConnections.catalogId, TRACKER_CATALOG_ID)),
    )
    .orderBy(asc(catalogConnections.createdAt));
  return rows.map((r) => ({
    connectionId: r.id,
    label: r.label,
    address: r.baseUrl,
    working: r.status === 'active',
  }));
}

/** The channels an automation can post in (its `conversationId`): the ones that aren't archived, by name. */
async function channelsOf(db: Db, burrowId: string): Promise<AgentChannel[]> {
  return (await channelRows(db, burrowId, false)).map((r) => ({ conversationId: r.id, name: r.title }));
}

/** The person's connected mailboxes, for a mail trigger's `connectionId`. */
async function mailConnectionsOf(db: Db, burrowId: string): Promise<AgentMailConnection[]> {
  const rows = await personMailConnections(db, burrowId);
  return rows.map((r) => ({
    connectionId: r.id,
    provider: r.provider,
    email: r.email,
    label: `${CONNECTOR_PROVIDER_LABELS[r.provider]} (${r.email})`,
    working: r.status === 'active',
  }));
}

/**
 * The people the person's Find My connections know, for a findmy trigger's `connectionId`, `person` and `name`: from
 * the last read of each connection's Mac in the box's memory, and the places kept for its automations (someone the
 * last read didn't have). Their place as Find My words it; never a street or coordinates.
 */
async function findMyPeopleOf(ctx: ToolContext): Promise<AgentFindMyPerson[]> {
  const out: AgentFindMyPerson[] = [];
  for (const c of await findMyConnections(ctx.services.db, { burrowId: ctx.burrowId })) {
    const mac = macOf(c);
    const read = mac ? (findMyFor(ctx.services).peek(mac)?.people ?? []) : [];
    const seen = new Set<string>();
    for (const p of read) {
      seen.add(p.id);
      out.push({ connectionId: c.id, person: p.id, name: p.name, place: p.place?.slice(0, 200) || null });
    }
    for (const k of await keptPlaces(ctx.services.db, c.id))
      if (!seen.has(k.person))
        out.push({ connectionId: c.id, person: k.person, name: k.name, place: k.place });
  }
  return out.slice(0, 500);
}

/** The person's Home Assistant and UniFi Protect connections, for `home_state` and `protect` triggers. */
async function homeConnectionsOf(db: Db, burrowId: string): Promise<AgentHomeConnection[]> {
  const rows = await db
    .select({
      id: catalogConnections.id,
      catalogId: catalogConnections.catalogId,
      label: catalogConnections.label,
      status: catalogConnections.status,
    })
    .from(catalogConnections)
    .where(
      and(
        eq(catalogConnections.burrowId, burrowId),
        inArray(catalogConnections.catalogId, ['homeassistant', 'unifi_protect']),
      ),
    )
    .orderBy(asc(catalogConnections.createdAt))
    .limit(50);
  return rows.map((r) => ({
    connectionId: r.id,
    catalogId: r.catalogId as AgentHomeConnection['catalogId'],
    label: r.label,
    working: r.status === 'active',
  }));
}

/** The person's Freshdesk and Freshservice connections, for `helpdesk` triggers. */
async function helpdeskConnectionsOf(db: Db, burrowId: string): Promise<AgentHelpdeskConnection[]> {
  const rows = await db
    .select({
      id: catalogConnections.id,
      catalogId: catalogConnections.catalogId,
      label: catalogConnections.label,
      status: catalogConnections.status,
    })
    .from(catalogConnections)
    .where(
      and(
        eq(catalogConnections.burrowId, burrowId),
        inArray(catalogConnections.catalogId, [...HELPDESK_CATALOG_IDS]),
      ),
    )
    .orderBy(asc(catalogConnections.createdAt))
    .limit(50);
  return rows.map((r) => ({
    connectionId: r.id,
    catalogId: r.catalogId as AgentHelpdeskConnection['catalogId'],
    label: r.label,
    working: r.status === 'active',
  }));
}

const UPS_SERVERS_READ = 20;

/**
 * The servers whose UPS Whombat sees (their page's UPS readings), each with the ready-made automation that shuts the
 * servers down safely when the power has been out 10 minutes: every server but the one this Whombat runs on, the UPS's
 * own last. Empty when Whombat has no servers or can't read them now.
 */
async function upsServersOf(ctx: ToolContext): Promise<AgentUpsServer[]> {
  const hosts = hostsFor(ctx.services);
  if (!hosts.present || !(await hosts.serves(ctx.burrowId).catch(() => false))) return [];
  const fleet = await hosts.fleet().catch(() => null);
  if (!fleet) return [];
  const servers = fleet.servers.slice(0, UPS_SERVERS_READ);
  const named = servers
    .filter((s) => !s.hostsThisWhombat)
    .map((s) => ({ thing: serverThingId(s.id), name: s.name }));
  const out: AgentUpsServer[] = [];
  // Its message is the person's to read: in their language.
  const locale = await burrowLocale(ctx.services, ctx.burrowId);
  for (const s of servers) {
    const raw = await hosts
      .call<unknown>({ path: `${HOSTS_API}/servers/${seg(s.id)}`, actor: WHOMBAT_ACTOR })
      .catch(() => null);
    if (!raw) continue;
    const ups = toHostServerDetail(raw, [], null, ctx.services.clock()).health?.ups;
    if (!Array.isArray(ups) || !ups.length) continue;
    const thing = serverThingId(s.id);
    const definition = powerCutDefinition({
      conversationId: ctx.dispatch.conversationId,
      ups: { thing, name: s.name },
      servers: named,
      locale,
    });
    if (definition.steps.length < 2) continue;
    out.push({ thing, name: s.name, powerCut: definition as unknown as JsonObject });
  }
  return out;
}

/**
 * The guide while automations the release before them can't run wait for the next update (release-gate.ts): what the
 * person is told when they ask for one, before the rest. draft_automation refuses them with the same line.
 */
const LATER_GUIDE = `Not on this Whombat yet: ${MAIL_AUTOMATIONS_LATER} ${ACTION_AUTOMATIONS_LATER} ${THING_AUTOMATIONS_LATER} ${DIRECT_AUTOMATIONS_LATER} ${HELPDESK_AUTOMATIONS_LATER} ${HOUSE_AUTOMATIONS_LATER} Draft none of these until then; when the person asks for one, tell them that line.

${AUTOMATION_AUTHORING_GUIDE}`;

/** The guide while some kinds wait for the next update: their lines first. */
function laterGuide(lines: readonly string[]): string {
  const draft = lines.length === 1 ? 'Don’t draft one' : 'Draft none of these';
  return `Not on this Whombat yet: ${lines.join(' ')} ${draft} until then; when the person asks for one, tell them that line.

${AUTOMATION_AUTHORING_GUIDE}`;
}

export async function automationsForAgent(
  ctx: ToolContext,
  input: { automationId?: string | undefined },
): Promise<McpToolOutput<'automation_read'>> {
  const turn = ctx.dispatch;
  if (turn.trigger === 'automation' || turn.trigger === 'feedback' || outsidersTurn(turn))
    throw forbidden(AUTOMATION_PLAN_NOT_HERE);
  const db = ctx.services.db;
  // A member's turn in a channel: automations are the owner's to read and change.
  if (await askedByMember(db, turn)) throw forbidden(AUTOMATION_PLAN_NOT_HERE);
  if (input.automationId) {
    const row = await loadAutomationRow(db, ctx.burrowId, input.automationId);
    const automation = await toAutomation(db, row);
    const [waiting] = await db
      .select({ id: automationPlans.id, definition: automationPlans.definition })
      .from(automationPlans)
      .where(and(eq(automationPlans.automationId, row.id), eq(automationPlans.status, 'waiting')));
    const detail: AgentAutomationDetail = {
      ...summaryOf(automation),
      definition: (automation.definition as unknown as JsonObject | null) ?? null,
      waitingPlan: waiting
        ? { planId: waiting.id, definition: waiting.definition as unknown as JsonObject }
        : null,
      keys: automation.grants,
    };
    return { automation: detail };
  }
  const rows = await db
    .select()
    .from(automations)
    .where(and(eq(automations.burrowId, ctx.burrowId), isNull(automations.deletedAt)))
    .orderBy(asc(automations.createdAt));
  const list: AgentAutomationSummary[] = [];
  for (const row of rows) list.push(summaryOf(await toAutomation(db, row)));
  return {
    automations: list,
    trackerConnections: await trackerConnectionsOf(db, ctx.burrowId),
    mailConnections: await mailConnectionsOf(db, ctx.burrowId),
    findMyPeople: await findMyPeopleOf(ctx),
    homeConnections: await homeConnectionsOf(db, ctx.burrowId),
    helpdeskConnections: await helpdeskConnectionsOf(db, ctx.burrowId),
    upsServers: await upsServersOf(ctx),
    channels: await channelsOf(db, ctx.burrowId),
    ...(await houseOf(ctx)),
    guide: await guideNow(ctx),
  };
}

/** The house Dusty writes house automations for, once this Whombat runs them. */
async function houseOf(ctx: ToolContext): Promise<{ house?: AgentHouseContext }> {
  if (!(await ctx.services.newerAutomations.houseAutomationsReady())) return {};
  const house = await houseContextForAgent(ctx.services.db, ctx.services, ctx.burrowId);
  return house ? { house } : {};
}

/** The authoring guide, led by what waits for the next update on this Whombat. */
async function guideNow(ctx: ToolContext): Promise<string> {
  const gate = ctx.services.newerAutomations;
  if (!(await gate.ready())) return LATER_GUIDE;
  const later = [
    ...((await gate.findMyReady()) ? [] : [FIND_MY_AUTOMATIONS_LATER]),
    ...((await gate.thingsReady()) ? [] : [THING_AUTOMATIONS_LATER]),
    ...((await gate.directReady()) ? [] : [DIRECT_AUTOMATIONS_LATER]),
    ...((await gate.helpdeskReady()) ? [] : [HELPDESK_AUTOMATIONS_LATER]),
    ...((await gate.houseAutomationsReady()) ? [] : [HOUSE_AUTOMATIONS_LATER]),
  ];
  return later.length ? laterGuide(later) : AUTOMATION_AUTHORING_GUIDE;
}
