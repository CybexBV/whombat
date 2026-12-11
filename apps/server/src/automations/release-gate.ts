/**
 * Automations the release before them can't run (docs/decisions/automation-recipes.md): one started by incoming mail,
 * by Find My or by something going down or coming back, one that acts without AI or starts on Home Assistant or UniFi
 * Protect, one started by a help desk, one with a quiet agent step, and one with a step that proposes or makes changes in the person's connected services. That release would
 * run them as the person, read past the outsiders' mark and send them unchanged to older phones, which then refuse the
 * whole Automations list. A box makes, turns on and runs them only when the release it would go back to after a
 * failed update knows them too: that is what this gate tells.
 */
import { hasDirectParts } from '@whombat/core';
import { migrationTag } from '../db/migrate';
import { conflict } from '../lib/errors';
import type { ReleaseCompatibility } from '../managed/release-compatibility';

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
/** The same about one whose agent step stays quiet until it has something to say. */
export const QUIET_AUTOMATIONS_LATER =
  'Automations that stay quiet until they have something to say come with the next update.';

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
 * The first schema of a release that runs quiet agent steps (`quiet` on a step or a recipe, `messages.quiet`): the
 * release before it can't read such a definition and sends it unchanged to phones that refuse it, and would post every
 * run. Found by its name in this build's migrations, so it follows the migration if it is renumbered before it lands.
 */
export const quietSchema = (): string | null => migrationTag('quiet_requests');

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

/** Whether a definition (or a saved draft, valid or not) sets `quiet` on a step or its recipe, on or off. */
export function setsQuiet(definition: Json): boolean {
  const recipe =
    definition && typeof definition === 'object' ? (definition as { recipe?: Json }).recipe : null;
  if (recipe && typeof recipe === 'object' && (recipe as { quiet?: unknown }).quiet !== undefined)
    return true;
  return listOf(definition, 'steps').some(
    (s) => !!s && typeof s === 'object' && (s as { quiet?: unknown }).quiet !== undefined,
  );
}

/** Whether a definition (or a saved draft, valid or not) has anything the release before these automations lacks. */
export function newerDefinition(definition: Json): boolean {
  if (!definition || typeof definition !== 'object') return false;
  return (
    setsQuiet(definition) ||
    startedByMail(definition) ||
    startedByFindMy(definition) ||
    startedByThing(definition) ||
    startedByHelpdesk(definition) ||
    hasDirectParts(definition) ||
    proposesActions(definition)
  );
}

/** A run's trigger kind from Home Assistant or UniFi Protect. */
const startedByHomeKind = (kind: string): boolean => kind === 'home_state' || kind === 'protect';

/** Whether a run is one of them: started by mail, or of such a definition. */
export function newerRun(run: { trigger: { kind: string }; definition: Json }): boolean {
  return (
    run.trigger.kind === 'mail' ||
    run.trigger.kind === 'findmy' ||
    run.trigger.kind === 'thing' ||
    run.trigger.kind === 'helpdesk' ||
    startedByHomeKind(run.trigger.kind) ||
    newerDefinition(run.definition)
  );
}

/** The line said instead of making, turning on or running such an automation. */
export function laterWords(definition: Json): string {
  if (startedByMail(definition)) return MAIL_AUTOMATIONS_LATER;
  if (startedByFindMy(definition)) return FIND_MY_AUTOMATIONS_LATER;
  if (startedByHelpdesk(definition)) return HELPDESK_AUTOMATIONS_LATER;
  if (hasDirectParts(definition)) return DIRECT_AUTOMATIONS_LATER;
  if (startedByThing(definition)) return THING_AUTOMATIONS_LATER;
  return proposesActions(definition) || !setsQuiet(definition)
    ? ACTION_AUTOMATIONS_LATER
    : QUIET_AUTOMATIONS_LATER;
}

/** A definition with a step that proposes or makes changes in the person's connected services. */
function proposesActions(definition: Json): boolean {
  return listOf(definition, 'steps').some(
    (s) =>
      kindOf(s) === 'connection_actions' ||
      (kindOf(s) === 'dispatch_agent' && (s as { proposeActions?: unknown }).proposeActions !== undefined),
  );
}

export class NewerAutomationsGate {
  constructor(private readonly releases: ReleaseCompatibility) {}

  /** Mail and proposed actions need a fallback release that recorded itself. */
  ready(): Promise<boolean> {
    return this.releases.recorded();
  }

  /**
   * Whether findmy automations may be made, turned on and run, and their connections keep places: as `ready`, with a
   * release to go back to that recorded a schema from `FIND_MY_SCHEMA` on (the release before them would refuse the
   * whole definition of one, and send it unchanged to phones that can't read it).
   */
  findMyReady(): Promise<boolean> {
    return this.releases.schemaReady(FIND_MY_SCHEMA);
  }

  /**
   * Whether automations started by something going down or coming back may be made, turned on and run: as
   * `findMyReady`, with `THING_SCHEMA` (the release before them can't read such a definition, yet would advance a run
   * one of them started, shutdown steps and all).
   */
  thingsReady(): Promise<boolean> {
    return this.releases.schemaReady(THING_SCHEMA);
  }

  /**
   * Whether automations that act without AI (or start on Home Assistant or UniFi Protect) may be made, turned on and
   * run: as `thingsReady`, with `DIRECT_SCHEMA`.
   */
  directReady(): Promise<boolean> {
    return this.releases.schemaReady(DIRECT_SCHEMA);
  }

  /**
   * Whether automations started by a help desk may be made, turned on and run, and the box reads help desks for them:
   * as `directReady`, with `HELPDESK_SCHEMA`.
   */
  helpdeskReady(): Promise<boolean> {
    return this.releases.schemaReady(HELPDESK_SCHEMA);
  }

  /**
   * Whether a care plan may offer (and so store) its weekly app updates and restore tests: as `directReady`, with
   * `CARE_STEPS_SCHEMA`. Until then the plan offers what the release before them knows.
   */
  careStepsReady(): Promise<boolean> {
    return this.releases.schemaReady(CARE_STEPS_SCHEMA);
  }

  /**
   * Whether people may be invited and join (the members' gate, beside the automations' ones): only while the release
   * the box would go back to after a failed update knows members (`MEMBERS_SCHEMA`), so no member ever exists on a
   * database a release that would let them in as the owner may run on again.
   */
  membersReady(): Promise<boolean> {
    return this.releases.schemaReady(MEMBERS_SCHEMA);
  }

  /**
   * Whether a channel may be for only some people (made or changed to that, who sees it set, an invitation naming such
   * a channel): only while the release the box would go back to knows who sees which channel
   * (`CHANNEL_ACCESS_SCHEMA`), as that release shows every channel to everyone.
   */
  channelAccessReady(): Promise<boolean> {
    return this.releases.schemaReady(CHANNEL_ACCESS_SCHEMA);
  }

  /**
   * Whether automations with a quiet agent step may be made, turned on and run: as `helpdeskReady`, with the quiet
   * steps' schema (`quietSchema`).
   */
  quietReady(): Promise<boolean> {
    return this.releases.schemaReady(quietSchema);
  }

  /** Whether `definition` waits for the next update now: such an automation isn't made, turned on or run. */
  async holds(definition: Json): Promise<boolean> {
    return (await this.heldWords(definition)) !== null;
  }

  /** The line the person is told while `definition` waits for the next update, or null when it doesn't wait. */
  async heldWords(definition: Json): Promise<string | null> {
    if (!newerDefinition(definition)) return null;
    if (
      !(await this.ready()) ||
      (startedByFindMy(definition) && !(await this.findMyReady())) ||
      (startedByThing(definition) && !(await this.thingsReady())) ||
      (hasDirectParts(definition) && !(await this.directReady())) ||
      (startedByHelpdesk(definition) && !(await this.helpdeskReady()))
    )
      return laterWords(definition);
    return setsQuiet(definition) && !(await this.quietReady()) ? QUIET_AUTOMATIONS_LATER : null;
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
    if (
      (startedByHomeKind(run.trigger.kind) || hasDirectParts(run.definition)) &&
      !(await this.directReady())
    )
      return true;
    return setsQuiet(run.definition) && !(await this.quietReady());
  }

  /** Refuses `definition` with the line the person is told, while such automations wait for the next update. */
  async refuse(definition: Json): Promise<void> {
    const words = await this.heldWords(definition);
    if (words) throw conflict(words);
  }
}
