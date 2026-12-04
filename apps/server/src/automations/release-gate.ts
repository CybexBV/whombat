/**
 * Automations the release before them can't run (docs/decisions/automation-recipes.md): one started by incoming mail,
 * by Find My or by something going down or coming back, one that acts without AI or starts on Home Assistant or UniFi
 * Protect, one started by a help desk, and one with a step that proposes or makes changes in the person's connected services. That release would
 * run them as the person, read past the outsiders' mark and send them unchanged to older phones, which then refuse the
 * whole Automations list. A box makes, turns on and runs them only when the release it would go back to after a
 * failed update knows them too: that is what this gate tells.
 *
 * The release it would go back to comes from the manager's update facts: while this release is being tried, the one
 * the box runs as its current release; once it is the current one, the release its last update came from. A release
 * knows them when it is in `runtime_releases`, where every release since this one records itself at its first start.
 * So the first release with them, on a box updated from an older one, keeps them off, and the next turns them on.
 * Development boxes and tests have them on; a box with nothing to go back to (it never updated, or no update helper
 * started its runtime) too.
 */
import type { UpdateFacts } from '@whombat/control-contracts/local';
import { hasDirectParts } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { Config } from '../config';
import type { Database } from '../db/client';
import { migrationTag } from '../db/migrate';
import { runtimeReleases } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { conflict } from '../lib/errors';
import { buildInfo } from '../version';

/** What the person and the assistant are told instead, about an automation started by mail. */
export const MAIL_AUTOMATIONS_LATER = 'Mail automations come with the next update.';
/** The same about one that changes things in their connected services. */
export const ACTION_AUTOMATIONS_LATER =
  'Automations that change things in your connected services come with the next update.';
/** The same about one that starts when someone arrives or leaves on Find My. */
export const FIND_MY_AUTOMATIONS_LATER = 'Find My automations come with the next update.';
/** The same about one that starts when something goes down, has a problem or comes back. */
export const THING_AUTOMATIONS_LATER =
  'Automations that start when something goes down or comes back come with the next update.';
/** The same about one that acts by itself without AI, or starts on Home Assistant or UniFi Protect. */
export const DIRECT_AUTOMATIONS_LATER =
  'Automations that act by themselves or start on Home Assistant or UniFi Protect come with the next update.';
/** The same about one that starts on a new ticket or a customer's answer in Freshdesk or Freshservice. */
export const HELPDESK_AUTOMATIONS_LATER = 'Help desk automations come with the next update.';
/** The same about one that acts on Whombat House. */
export const HOUSE_AUTOMATIONS_LATER = 'House automations come with the next update.';

/**
 * The first schema of a release that runs findmy automations (`runtime_releases.schema`): a release the box would go
 * back to knows them when it recorded this migration or a later one.
 */
export const FIND_MY_SCHEMA = '0017_findmy_places';

/**
 * The first schema of a release that runs automations started by something going down or coming back (`thing`
 * triggers); the release before it can't read their definitions, yet would go on with a run one of them started.
 */
export const THING_SCHEMA = '0027_incident_automation_watches';

/**
 * The first schema of a release that runs automations that act without AI (`run_action` steps, `home_state` and
 * `protect` triggers, a cooldown): the release before it can't read their definitions, yet would advance a run one of
 * them started.
 */
export const DIRECT_SCHEMA = '0047_direct_automations';

/**
 * The first schema of a release that knows a care plan's weekly app updates and restore tests (`apps` with an
 * automation, `restore_test`): the release before it can't read a plan that has them, and would turn an `apps` step into
 * a weekly backup of the machines on *Go ahead*.
 */
export const CARE_STEPS_SCHEMA = '0048_restore_tests';

/**
 * The first schema of a release that knows members: the release before it takes every device enrolled on the box for
 * the owner's, so a member would be let in as the owner.
 */
export const MEMBERS_SCHEMA = '0051_members_channels';

/**
 * The first schema of a release that knows who sees which channel: the release before it shows every channel to
 * everyone, so a channel for only some people would be open to all on the way back.
 */
export const CHANNEL_ACCESS_SCHEMA = '0055_channel_access';

/**
 * The first schema of a release that runs automations started by a help desk (`helpdesk` triggers): the release before
 * it can't read their definitions, yet would go on with a run one of them started, as the person's own turn rather than
 * an outsiders' one.
 */
export const HELPDESK_SCHEMA = '0061_helpdesk_triggers';

/**
 * The first schema of a release whose VAT gates and role masking know release B's account roles (`transit`,
 * `vat_settlement`, `vpb_payable`, `private_withdrawals`, `private_deposits`): release B writes them only when the
 * release the box would go back to recorded this migration or a later one in `runtime_releases`.
 */
export const FINANCE_ROLES_SCHEMA = '0075_finance_roles_marker';

/**
 * The first schema of a release carrying the native house service: native setup and attaching native sources wait
 * until the release a box would go back to recorded this migration or a later one in `runtime_releases`.
 */
export const HOUSE_SERVICE_SCHEMA = '0088_house_service';

/**
 * The first schema of a release that runs automations on a device in House (`house` triggers and steps, written when a
 * device moves off Home Assistant): the release before it can't read their definitions, yet would go on with a run.
 */
export const HOUSE_MOVING_SCHEMA = '0092_house_moving';

/**
 * The first schema of a release that runs house automations (`AutomationDefinition.house`): earlier releases
 * cannot read their definitions or coordinate house-service ownership.
 */
export const HOUSE_AUTOMATIONS_SCHEMA = '0095_house_automations';

/**
 * The first schema of the release whose VAT gates and role masking know Finance's `cash` role (receipts with their
 * payment): the release before it reads an account with that role as a purchase account, so the role is written only
 * while the release the box would go back to recorded this migration or a later one.
 */
export const FINANCE_RECEIPTS_SCHEMA = '0097_finance_receipts';

/**
 * The first schema of a release with Finance's double check on costs (`finance_purchase_pairs`): the cost answers
 * (*Receipt lost*, *No receipt for this kind*) are offered only when the release the box would go back to recorded this
 * migration or a later one, so a box that goes back never has the answers without the check.
 */
export const FINANCE_COST_CHECK_SCHEMA = '0099_finance_purchase_pairs';

/**
 * The first schema of a release that reads Finance documents with AI (`finance_read` turns, suggestions kept apart from
 * a dossier's fields): the release before it doesn't know such a turn, and would run one still waiting as an ordinary
 * turn of the assistant, with its memory and tools. Found by its name in this build's migrations; a build without it
 * never starts such a read in production.
 */
export const financeAiReadingSchema = (): string | null => migrationTag('finance_ai_reading');

type Json = unknown;

const kindOf = (value: Json): unknown =>
  value && typeof value === 'object' ? (value as { kind?: unknown }).kind : undefined;
const listOf = (value: Json, key: string): unknown[] => {
  const list = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return Array.isArray(list) ? list : [];
};

/** A definition (or a saved draft, valid or not) started by mail. */
function startedByMail(definition: Json): boolean {
  const recipe =
    definition && typeof definition === 'object' ? (definition as { recipe?: Json }).recipe : null;
  const when = recipe && typeof recipe === 'object' ? (recipe as { when?: Json }).when : null;
  return listOf(definition, 'triggers').some((t) => kindOf(t) === 'mail') || kindOf(when) === 'mail';
}

/** A definition (or a saved draft, valid or not) started when someone arrives or leaves on Find My. */
export function startedByFindMy(definition: Json): boolean {
  const recipe =
    definition && typeof definition === 'object' ? (definition as { recipe?: Json }).recipe : null;
  const when = recipe && typeof recipe === 'object' ? (recipe as { when?: Json }).when : null;
  return listOf(definition, 'triggers').some((t) => kindOf(t) === 'findmy') || kindOf(when) === 'findmy';
}

/** A definition (or a saved draft, valid or not) started when something goes down, has a problem or comes back. */
export function startedByThing(definition: Json): boolean {
  const recipe =
    definition && typeof definition === 'object' ? (definition as { recipe?: Json }).recipe : null;
  const when = recipe && typeof recipe === 'object' ? (recipe as { when?: Json }).when : null;
  return listOf(definition, 'triggers').some((t) => kindOf(t) === 'thing') || kindOf(when) === 'thing';
}

/** A definition (or a saved draft, valid or not) started by a new ticket or a customer's answer in a help desk. */
export function startedByHelpdesk(definition: Json): boolean {
  return listOf(definition, 'triggers').some((t) => kindOf(t) === 'helpdesk');
}

/** A definition (or a saved draft, valid or not) with a trigger or a step on a device in House. */
export function usesHouse(definition: Json): boolean {
  return (
    listOf(definition, 'triggers').some((t) => kindOf(t) === 'house') ||
    listOf(definition, 'steps').some((s) => kindOf(s) === 'house')
  );
}

/** A definition (or a saved draft, valid or not) that carries a house automation program. */
export function carriesHouseProgram(definition: Json): boolean {
  return Boolean(
    definition && typeof definition === 'object' && (definition as { house?: unknown }).house != null,
  );
}

/** Whether a definition (or a saved draft, valid or not) has anything the release before these automations lacks. */
export function newerDefinition(definition: Json): boolean {
  if (!definition || typeof definition !== 'object') return false;
  return (
    startedByMail(definition) ||
    startedByFindMy(definition) ||
    startedByThing(definition) ||
    startedByHelpdesk(definition) ||
    carriesHouseProgram(definition) ||
    hasDirectParts(definition) ||
    listOf(definition, 'steps').some(
      (s) =>
        kindOf(s) === 'connection_actions' ||
        (kindOf(s) === 'dispatch_agent' && (s as { proposeActions?: unknown }).proposeActions !== undefined),
    )
  );
}

/** A run's trigger kind from Home Assistant or UniFi Protect. */
const startedByHomeKind = (kind: string): boolean =>
  kind === 'home_state' || kind === 'protect' || kind === 'house';

/** Whether a run is one of them: started by mail, or of such a definition. */
export function newerRun(run: { trigger: { kind: string }; definition: Json }): boolean {
  return (
    run.trigger.kind === 'mail' ||
    run.trigger.kind === 'findmy' ||
    run.trigger.kind === 'thing' ||
    run.trigger.kind === 'helpdesk' ||
    run.trigger.kind === 'house' ||
    startedByHomeKind(run.trigger.kind) ||
    newerDefinition(run.definition)
  );
}

/** The line said instead of making, turning on or running such an automation. */
export function laterWords(definition: Json): string {
  if (carriesHouseProgram(definition)) return HOUSE_AUTOMATIONS_LATER;
  if (startedByMail(definition)) return MAIL_AUTOMATIONS_LATER;
  if (startedByFindMy(definition)) return FIND_MY_AUTOMATIONS_LATER;
  if (startedByHelpdesk(definition)) return HELPDESK_AUTOMATIONS_LATER;
  if (hasDirectParts(definition)) return DIRECT_AUTOMATIONS_LATER;
  return startedByThing(definition) ? THING_AUTOMATIONS_LATER : ACTION_AUTOMATIONS_LATER;
}

/**
 * The release the box would go back to if this one failed, from the manager's update facts: `none` when it has nothing
 * to go back to (it never updated, or no update helper started this runtime), `unknown` when the facts don't say (none
 * yet, this runtime started before its release was recorded, or this release came back another way than an update,
 * such as a fallback at boot).
 */
export type RollbackTarget = { kind: 'none' } | { kind: 'unknown' } | { kind: 'release'; id: string };

/** `WHOMBAT_RELEASE_ID` of a runtime that started before the update helper recorded the box's release: not a release. */
export const BEFORE_FIRST_RELEASE = 'factory';

export function rollbackTarget(update: UpdateFacts | null | undefined, me: string | null): RollbackTarget {
  // Every runtime the appliance starts names its release (`runtime.nix`). One that names none wasn't started by the
  // update helper, so no manager rolls it back after a failed update: nothing to go back to.
  if (!me) return { kind: 'none' };
  if (!update) return { kind: 'unknown' };
  // Being tried: a failure goes back to the release the box runs as its current one.
  if (update.candidate === me && update.current !== me) return { kind: 'release', id: update.current };
  if (update.current !== me) return { kind: 'unknown' };
  if (!update.lastUpdate) return { kind: 'none' };
  if (update.lastUpdate.release !== me) return { kind: 'unknown' };
  return update.lastUpdate.from ? { kind: 'release', id: update.lastUpdate.from } : { kind: 'none' };
}

/**
 * Records the running release in `runtime_releases` (once, at its first start), on a managed box that names it. A
 * runtime that started before the box's release was recorded names none yet: it is restarted once it is
 * (`provisioning.nix`), and records itself then.
 */
export async function recordRuntimeRelease(
  db: Database,
  config: Pick<Config, 'WHOMBAT_RELEASE_ID'>,
  now: Date,
): Promise<void> {
  const releaseId = config.WHOMBAT_RELEASE_ID?.trim();
  if (!releaseId || releaseId === BEFORE_FIRST_RELEASE) return;
  const build = buildInfo();
  await dbWrite(db, (w) =>
    w
      .insert(runtimeReleases)
      .values({ releaseId, version: build.version, schema: build.schema, firstStartedAt: now })
      .onConflictDoNothing(),
  );
}

/** Whether `releaseId` recorded itself in `runtime_releases`. */
export async function knownRelease(db: Database, releaseId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: runtimeReleases.releaseId })
    .from(runtimeReleases)
    .where(eq(runtimeReleases.releaseId, releaseId));
  return !!row;
}

/** The newest migration `releaseId` had when it recorded itself, or null (not recorded, or it didn't say). */
export async function releaseSchema(db: Database, releaseId: string): Promise<string | null> {
  const [row] = await db
    .select({ schema: runtimeReleases.schema })
    .from(runtimeReleases)
    .where(eq(runtimeReleases.releaseId, releaseId));
  return row?.schema ?? null;
}

/** Whether a recorded schema (`0017_findmy_places`) is `FIND_MY_SCHEMA` or later: migrations are numbered in order. */
export const schemaKnowsFindMy = (schema: string | null): boolean =>
  schema !== null && schema >= FIND_MY_SCHEMA;

/** Whether a recorded schema is `THING_SCHEMA` or later. */
export const schemaKnowsThings = (schema: string | null): boolean =>
  schema !== null && schema >= THING_SCHEMA;

/** Whether a recorded schema is `DIRECT_SCHEMA` or later. */
export const schemaKnowsDirect = (schema: string | null): boolean =>
  schema !== null && schema >= DIRECT_SCHEMA;

/** Whether a recorded schema is `MEMBERS_SCHEMA` or later. */
export const schemaKnowsMembers = (schema: string | null): boolean =>
  schema !== null && schema >= MEMBERS_SCHEMA;

/** Whether a recorded schema is `CHANNEL_ACCESS_SCHEMA` or later. */
export const schemaKnowsChannelAccess = (schema: string | null): boolean =>
  schema !== null && schema >= CHANNEL_ACCESS_SCHEMA;

/** Whether a recorded schema is `HELPDESK_SCHEMA` or later. */
export const schemaKnowsHelpdesk = (schema: string | null): boolean =>
  schema !== null && schema >= HELPDESK_SCHEMA;

/** Whether a recorded schema is `CARE_STEPS_SCHEMA` or later. */
export const schemaKnowsCareSteps = (schema: string | null): boolean =>
  schema !== null && schema >= CARE_STEPS_SCHEMA;

/** Whether a recorded schema is `FINANCE_RECEIPTS_SCHEMA` or later. */
export const schemaKnowsFinanceReceipts = (schema: string | null): boolean =>
  schema !== null && schema >= FINANCE_RECEIPTS_SCHEMA;

/** Whether a recorded schema is `FINANCE_ROLES_SCHEMA` or later. */
export const schemaKnowsFinanceRoles = (schema: string | null): boolean =>
  schema !== null && schema >= FINANCE_ROLES_SCHEMA;

/** Whether a recorded schema is `HOUSE_SERVICE_SCHEMA` or later. */
export const schemaKnowsHouseService = (schema: string | null): boolean =>
  schema !== null && schema >= HOUSE_SERVICE_SCHEMA;

/** Whether a recorded schema is `HOUSE_MOVING_SCHEMA` or later. */
export const schemaKnowsHouseMoving = (schema: string | null): boolean =>
  schema !== null && schema >= HOUSE_MOVING_SCHEMA;

/** Whether a recorded schema is `HOUSE_AUTOMATIONS_SCHEMA` or later. */
export const schemaKnowsHouseAutomations = (schema: string | null): boolean =>
  schema !== null && schema >= HOUSE_AUTOMATIONS_SCHEMA;
/** Whether a recorded schema is `FINANCE_COST_CHECK_SCHEMA` or later. */
export const schemaKnowsFinanceCostCheck = (schema: string | null): boolean =>
  schema !== null && schema >= FINANCE_COST_CHECK_SCHEMA;

/** Whether a recorded schema has the migration of Finance's AI reading or a later one. */
export const schemaKnowsFinanceAiReading = (schema: string | null): boolean => {
  const first = financeAiReadingSchema();
  return schema !== null && first !== null && schema >= first;
};

/**
 * Whether this box may make, turn on and run automations the release before them can't run. Off in production until
 * the managed runtime follows the manager's update facts (`follow`) and they name a release that knows them.
 */
export class NewerAutomationsGate {
  #facts: (() => UpdateFacts | null) | null = null;
  /** Releases found in `runtime_releases`: a recorded one stays recorded. */
  readonly #known = new Set<string>();
  /** Releases found there with a schema that runs findmy automations. */
  readonly #knowsFindMy = new Set<string>();
  /** Releases found there with a schema that runs thing automations. */
  readonly #knowsThings = new Set<string>();
  /** Releases found there with a schema that runs automations that act without AI. */
  readonly #knowsDirect = new Set<string>();
  /** Releases found there with a schema that runs help desk automations. */
  readonly #knowsHelpdesk = new Set<string>();
  /** Releases found there with a schema that knows a care plan's app updates and restore tests. */
  readonly #knowsCareSteps = new Set<string>();
  /** Releases found there with a schema that knows members. */
  readonly #knowsMembers = new Set<string>();
  /** Releases found there with a schema that knows who sees which channel. */
  readonly #knowsChannelAccess = new Set<string>();
  /** Releases found there with a schema that masks and gates release B's Finance account roles. */
  readonly #knowsFinanceRoles = new Set<string>();
  /** Releases found there with a schema that carries the native house service. */
  readonly #knowsHouseService = new Set<string>();
  /** Releases found there with a schema that runs automations on a device in House. */
  readonly #knowsHouseMoving = new Set<string>();

  /** Releases found there with a schema that runs house automations. */
  readonly #knowsHouseAutomations = new Set<string>();

  /** Releases found there with a schema that knows Finance's `cash` role. */
  readonly #knowsFinanceReceipts = new Set<string>();
  /** Releases found there with a schema that holds Finance's double check on costs. */
  readonly #knowsFinanceCostCheck = new Set<string>();
  /** Releases found there with a schema that knows Finance's AI reads. */
  readonly #knowsFinanceAiReading = new Set<string>();

  constructor(
    private readonly config: Pick<Config, 'NODE_ENV' | 'WHOMBAT_RELEASE_ID'>,
    /** Whether a release is in `runtime_releases` (`knownRelease`). */
    private readonly known: (releaseId: string) => Promise<boolean>,
    /** The schema a release recorded there (`releaseSchema`); absent: none is known to run findmy automations. */
    private readonly schemaOf: (releaseId: string) => Promise<string | null> = async () => null,
  ) {}

  /** The managed runtime's update facts, as the manager last pushed them. */
  follow(facts: () => UpdateFacts | null): void {
    this.#facts = facts;
  }

  async ready(): Promise<boolean> {
    if (this.config.NODE_ENV !== 'production') return true;
    const target = rollbackTarget(this.#facts?.() ?? null, this.config.WHOMBAT_RELEASE_ID?.trim() || null);
    if (target.kind !== 'release') return target.kind === 'none';
    if (this.#known.has(target.id)) return true;
    if (!(await this.known(target.id))) return false;
    this.#known.add(target.id);
    return true;
  }

  /**
   * Whether findmy automations may be made, turned on and run, and their connections keep places: as `ready`, with a
   * release to go back to that recorded a schema from `FIND_MY_SCHEMA` on (the release before them would refuse the
   * whole definition of one, and send it unchanged to phones that can't read it).
   */
  async findMyReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsFindMy, this.#knowsFindMy);
  }

  /**
   * Whether automations started by something going down or coming back may be made, turned on and run: as
   * `findMyReady`, with `THING_SCHEMA` (the release before them can't read such a definition, yet would advance a run
   * one of them started, shutdown steps and all).
   */
  async thingsReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsThings, this.#knowsThings);
  }

  /**
   * Whether automations that act without AI (or start on Home Assistant or UniFi Protect) may be made, turned on and
   * run: as `thingsReady`, with `DIRECT_SCHEMA`.
   */
  async directReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsDirect, this.#knowsDirect);
  }

  /**
   * Whether automations started by a help desk may be made, turned on and run, and the box reads help desks for them:
   * as `directReady`, with `HELPDESK_SCHEMA`.
   */
  async helpdeskReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsHelpdesk, this.#knowsHelpdesk);
  }

  /**
   * Whether a care plan may offer (and so store) its weekly app updates and restore tests: as `directReady`, with
   * `CARE_STEPS_SCHEMA`. Until then the plan offers what the release before them knows.
   */
  async careStepsReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsCareSteps, this.#knowsCareSteps);
  }

  /**
   * Whether people may be invited and join (the members' gate, beside the automations' ones): only while the release
   * the box would go back to after a failed update knows members (`MEMBERS_SCHEMA`), so no member ever exists on a
   * database a release that would let them in as the owner may run on again.
   */
  async membersReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsMembers, this.#knowsMembers);
  }

  /**
   * Whether a channel may be for only some people (made or changed to that, who sees it set, an invitation naming such
   * a channel): only while the release the box would go back to knows who sees which channel
   * (`CHANNEL_ACCESS_SCHEMA`), as that release shows every channel to everyone.
   */
  async channelAccessReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsChannelAccess, this.#knowsChannelAccess);
  }

  /**
   * Whether release B's Finance account roles may be written: only while the release the box would go back to recorded
   * `FINANCE_ROLES_SCHEMA` or later in `runtime_releases`, so a rollback keeps them out of VAT purchase gates and
   * masks them instead of failing or wiping them.
   */
  async financeRolesReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsFinanceRoles, this.#knowsFinanceRoles);
  }

  /**
   * Whether native House integrations may be set up or attached: only while the release the box would go back to
   * recorded `HOUSE_SERVICE_SCHEMA` or later in `runtime_releases`, so a rollback never leaves native house state
   * without a house service to run it.
   */
  async houseServiceReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsHouseService, this.#knowsHouseService);
  }

  /**
   * Whether a device may move off Home Assistant, and automations on a device in House run: only while the release the
   * box would go back to recorded `HOUSE_MOVING_SCHEMA` or later, as the release before it can't read the automations a
   * move rewrites.
   */
  async houseMovingReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsHouseMoving, this.#knowsHouseMoving);
  }

  /** Whether house automations may be created, turned on, and run. */
  async houseAutomationsReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsHouseAutomations, this.#knowsHouseAutomations);
  }

  /**
   * Whether the `cash` role may be written: only while the release the box would go back to recorded
   * `FINANCE_RECEIPTS_SCHEMA` or later, as `financeRolesReady` for release B's roles.
   */
  async financeReceiptsReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsFinanceReceipts, this.#knowsFinanceReceipts);
  }

  /**
   * Whether Finance may offer and take the cost answers: only while the release the box would go back to recorded
   * `FINANCE_COST_CHECK_SCHEMA` or later, so its drafts stay held by the double check after a rollback.
   */
  async financeCostAnswersReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsFinanceCostCheck, this.#knowsFinanceCostCheck);
  }

  /**
   * Whether a Finance AI read may start (its quiet `finance_read` turn queued): only while the release the box would go
   * back to after a failed update knows such reads, so none is left waiting for a release that would run it as an
   * ordinary turn.
   */
  async financeAiReadingReady(): Promise<boolean> {
    return this.#schemaReady(schemaKnowsFinanceAiReading, this.#knowsFinanceAiReading);
  }

  async #schemaReady(knows: (schema: string | null) => boolean, found: Set<string>): Promise<boolean> {
    if (this.config.NODE_ENV !== 'production') return true;
    const target = rollbackTarget(this.#facts?.() ?? null, this.config.WHOMBAT_RELEASE_ID?.trim() || null);
    if (target.kind !== 'release') return target.kind === 'none';
    if (found.has(target.id)) return true;
    if (!knows(await this.schemaOf(target.id))) return false;
    found.add(target.id);
    return true;
  }

  /** Whether `definition` waits for the next update now: such an automation isn't made, turned on or run. */
  async holds(definition: Json): Promise<boolean> {
    if (!newerDefinition(definition)) return false;
    return (
      !(await this.ready()) ||
      (startedByFindMy(definition) && !(await this.findMyReady())) ||
      (startedByThing(definition) && !(await this.thingsReady())) ||
      (hasDirectParts(definition) && !(await this.directReady())) ||
      (startedByHelpdesk(definition) && !(await this.helpdeskReady())) ||
      (usesHouse(definition) && !(await this.houseMovingReady())) ||
      (carriesHouseProgram(definition) && !(await this.houseAutomationsReady()))
    );
  }

  /** Whether a run waits for the next update now, kept as it is until it may go on. */
  async holdsRun(run: { trigger: { kind: string }; definition: Json }): Promise<boolean> {
    if (!newerRun(run)) return false;
    if (!(await this.ready())) return true;
    if ((run.trigger.kind === 'findmy' || startedByFindMy(run.definition)) && !(await this.findMyReady()))
      return true;
    if ((run.trigger.kind === 'thing' || startedByThing(run.definition)) && !(await this.thingsReady()))
      return true;
    if (
      (run.trigger.kind === 'helpdesk' || startedByHelpdesk(run.definition)) &&
      !(await this.helpdeskReady())
    )
      return true;
    const houseRun = run.trigger.kind === 'house';
    if ((houseRun || usesHouse(run.definition)) && !(await this.houseMovingReady())) return true;
    // A house automation's run: its definition carries the program, or the run names none of a moved device's parts.
    if (
      (carriesHouseProgram(run.definition) || (houseRun && !usesHouse(run.definition))) &&
      !(await this.houseAutomationsReady())
    )
      return true;
    return (
      (startedByHomeKind(run.trigger.kind) || hasDirectParts(run.definition)) && !(await this.directReady())
    );
  }

  /** Refuses `definition` with the line the person is told, while such automations wait for the next update. */
  async refuse(definition: Json): Promise<void> {
    if (await this.holds(definition)) throw conflict(laterWords(definition));
  }
}
