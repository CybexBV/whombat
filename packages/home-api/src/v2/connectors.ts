/**
 * Home API 2.9: device connectors (HOM-225…HOM-233). Every device family speaks one connector contract on the Home
 * box; this is what the apps see of it. A found device says what Home can do with it (`DiscoveredDevice.support`);
 * the owner adds a ready-made connector (`connectors.install`) or asks Home to learn one (`connectors.build.start`,
 * with the builder of `builder.ts`), sees what it read, and starts reading (`connectors.enable`). Each action of a
 * ready-made or learned connector has its own Off, Ask me or Allowed (`connectors.permission.set`). A connector this
 * Home box built can be shared, after the owner saw what goes (`connectors.share.preview`, `connectors.share.send`).
 *
 * Every word here may reach the person, so it is Home's own: connector ids, titles, setup steps and problems never
 * name where a connector came from (HOM-231). Build progress has fixed steps; no AI text is carried.
 *
 * Owners and admins only; sharing and the builder's switch and sign-in are the owner's. An asker below 2.9 hears none
 * of it: no connector devices (`maker: 'connector'`), no `support`, no items found by `ssdp`, `dhcp` or `usb`, and
 * none of 2.9's live messages (`for-minor.ts`); the Home box answers its `device` call for a connector's device with
 * `not_found`.
 */
import { z } from 'zod';
import {
  ActionPermission,
  BrandSlug,
  ConnectorActionKey,
  ConnectorId,
  ConnectorVersion,
  Count,
  DeviceKind,
  Name,
  Reading,
  RoomId,
  Timestamp,
  Unit,
} from '../common.js';
import { ConnectorRef, DeviceRow } from '../model.js';
import { HaComponentName } from './build-reference.js';
import { DiscoveryId } from './discovery.js';

/** The minor of major 2 that brought device connectors and the builder (`builder.ts`). */
export const HOME_CONNECTORS_MINOR = 9;

/** The most connectors one Home box lists (built-in families included). */
export const CONNECTORS_MAX = 64;

/** The most code connectors a Home box runs: 4 on a 4 GB box, 8 on an 8 GB box (HOM-228). */
export const CODE_CONNECTORS_MAX = 8;

/* Connectors ----------------------------------------------------------------------------------------------------- */

/**
 * How a connector runs. `built_in`: Home's own drivers; `profile`: a description Home's drivers run (no code of its
 * own); `python`: a small program in a sandbox of its own (a code connector, which counts against the box's limit).
 */
export const CONNECTOR_RUNTIMES = ['built_in', 'profile', 'python'] as const;
export const ConnectorRuntime = z.enum(CONNECTOR_RUNTIMES);
export type ConnectorRuntime = z.infer<typeof ConnectorRuntime>;

/** Where it came from: part of Home, the signed catalog, or built on this Home box ("Built for this home"). */
export const CONNECTOR_ORIGINS = ['built_in', 'catalog', 'this_home'] as const;
export const ConnectorOrigin = z.enum(CONNECTOR_ORIGINS);
export type ConnectorOrigin = z.infer<typeof ConnectorOrigin>;

/** Whether it reads now; `degraded`: it stopped three times in ten minutes, and its devices show "not reachable". */
export const CONNECTOR_STATES = ['reading', 'degraded', 'stopped'] as const;
export const ConnectorState = z.enum(CONNECTOR_STATES);
export type ConnectorState = z.infer<typeof ConnectorState>;

/**
 * What is wrong with it, in fixed words: a device doesn't answer (`unreachable`), wants its password again (`auth`),
 * answers differently than when Home learned it (`changed`: "Teach it again?"), or the connector kept stopping
 * (`crashed`).
 */
export const CONNECTOR_PROBLEMS = ['unreachable', 'auth', 'changed', 'crashed'] as const;
export const ConnectorProblem = z.enum(CONNECTOR_PROBLEMS);
export type ConnectorProblem = z.infer<typeof ConnectorProblem>;

/** Words a connector's own steps and actions show: Home's, never upstream text (HOM-231). */
export const ConnectorText = z.string().trim().min(1).max(120);

/** An action of a connector, its permission on this Home box, and how often a person confirmed it. */
export const ConnectorActionRow = z.object({
  action: ConnectorActionKey,
  label: Name,
  permission: ActionPermission,
  /** Presses a person confirmed under Ask me. */
  confirmedUses: Count,
  /** Allowed may be chosen: three confirmed uses (HOM-230). */
  allowedOffered: z.boolean(),
});
export type ConnectorActionRow = z.infer<typeof ConnectorActionRow>;

export const ConnectorRow = z.object({
  id: ConnectorId,
  version: ConnectorVersion,
  title: Name,
  brand: BrandSlug,
  runtime: ConnectorRuntime,
  origin: ConnectorOrigin,
  state: ConnectorState,
  problem: ConnectorProblem.nullable(),
  /** Devices read through it. */
  devices: Count,
  /** Empty for a built-in family: its controls are the device's own. */
  actions: z.array(ConnectorActionRow).max(16),
  /** The owner shared it with other Whombat Homes (HOM-233); always false for built-in and catalog ones. */
  shared: z.boolean(),
  since: Timestamp,
});
export type ConnectorRow = z.infer<typeof ConnectorRow>;

export const HOME_CONNECTOR_SETUP_MINOR = 47;

export const ConnectorsList = z.object({
  /** Only offer these calls when the current box advertises them. Earlier 2.47 boxes omit setup. */
  setup: z
    .object({
      knx: z.literal(true).optional(),
      directory: z.literal(true).optional(),
      hue: z.literal(true).optional(),
      /** 2.60: `connections.setup`, `weather.setup` and `events.setup`. */
      connections: z.literal(true).optional(),
      weather: z.literal(true).optional(),
      events: z.literal(true).optional(),
      /** 2.61: `connectors.address`. */
      address: z.literal(true).optional(),
      /** 2.62: `connections.setup` takes a login sealed by the person's Whombat, and `assistant.choice` keeps `bring`. */
      bring: z.literal(true).optional(),
    })
    .optional(),
  connectors: z.array(ConnectorRow).max(CONNECTORS_MAX),
  /** Code connectors running, and how many this box may run (HOM-228). */
  code: z.object({ used: Count, max: z.number().int().min(0).max(CODE_CONNECTORS_MAX) }),
});
export type ConnectorsList = z.infer<typeof ConnectorsList>;

/* Setting a connector's device up -------------------------------------------------------------------------------- */

export const ConnectorSetupId = z.string().regex(/^cs_[A-Za-z0-9_-]{8,40}$/);
export type ConnectorSetupId = z.infer<typeof ConnectorSetupId>;

/** A field a setup step asks for; `secret` ones are write-only and never shown again. */
export const ConnectorFieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
export const ConnectorSetupField = z.object({
  key: ConnectorFieldKey,
  label: ConnectorText,
  secret: z.boolean(),
  /** What an answer must look like, as a JavaScript regular expression; null for anything. */
  pattern: z.string().min(1).max(200).nullable(),
});
export type ConnectorSetupField = z.infer<typeof ConnectorSetupField>;

/**
 * One step of a connector's setup, in its order (`index` of `of`): confirm, fill in fields, press a button on the
 * device, type the code it shows, or wait while Home does something. Generalises 2.8's `hue.pair`.
 */
export const ConnectorSetupStep = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('confirm'), text: ConnectorText }),
  z.object({ kind: z.literal('fields'), fields: z.array(ConnectorSetupField).min(1).max(8) }),
  z.object({
    kind: z.literal('press_button'),
    where: ConnectorText,
    waitSeconds: z.number().int().min(5).max(300),
  }),
  z.object({ kind: z.literal('code_on_device'), digits: z.number().int().min(4).max(12) }),
  z.object({ kind: z.literal('wait'), label: ConnectorText }),
]);
export type ConnectorSetupStep = z.infer<typeof ConnectorSetupStep>;

/** Why setup stopped: a wrong answer, no button press or code in time, the device stopped answering, or it said no. */
export const CONNECTOR_SETUP_PROBLEMS = ['wrong_answer', 'timed_out', 'unreachable', 'refused'] as const;
export const ConnectorSetupProblem = z.enum(CONNECTOR_SETUP_PROBLEMS);
export type ConnectorSetupProblem = z.infer<typeof ConnectorSetupProblem>;

/** Where a connector's setup stands: a step to answer, done with the devices it added, or stopped. */
export const ConnectorSetup = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('step'),
    setup: ConnectorSetupId,
    connector: ConnectorRef,
    step: ConnectorSetupStep,
    index: z.number().int().min(1).max(16),
    of: z.number().int().min(1).max(16),
  }),
  z.object({
    state: z.literal('done'),
    setup: ConnectorSetupId,
    connector: ConnectorRef,
    /** On first installation each action starts at Ask me. */
    added: z.array(DeviceRow).max(32),
  }),
  z.object({
    state: z.literal('failed'),
    setup: ConnectorSetupId,
    connector: ConnectorRef,
    problem: ConnectorSetupProblem,
  }),
]);
export type ConnectorSetup = z.infer<typeof ConnectorSetup>;

/** Where the found device goes once added. */
const Placing = {
  name: Name.optional(),
  room: RoomId.nullable().optional(),
};

/** Add a found device whose `support` is `ready` with its ready-made connector, and start its setup. */
export const ConnectorsInstallInput = z.strictObject({ discovery: DiscoveryId, ...Placing });
export type ConnectorsInstallInput = z.infer<typeof ConnectorsInstallInput>;

/** An answer to the setup's current step: field values by key, or the code; nothing for confirm, press and wait. */
export const ConnectorsSetupStepInput = z.strictObject({
  setup: ConnectorSetupId,
  answers: z.record(ConnectorFieldKey, z.string().max(256)).default({}),
});
export type ConnectorsSetupStepInput = z.infer<typeof ConnectorsSetupStepInput>;

/* Learning a device ---------------------------------------------------------------------------------------------- */

export const BuildId = z.string().regex(/^cb_[A-Za-z0-9_-]{8,40}$/);
export type BuildId = z.infer<typeof BuildId>;

/** The fixed steps a build shows: "Looking at it", "Reading from it", "Checking it", "Ready to try". */
export const BUILD_STEPS = ['looking', 'reading', 'checking', 'ready'] as const;
export const BuildStep = z.enum(BUILD_STEPS);
export type BuildStep = z.infer<typeof BuildStep>;

export const BUILD_STATES = ['running', 'ready', 'failed', 'cancelled'] as const;
export const BuildState = z.enum(BUILD_STATES);
export type BuildState = z.infer<typeof BuildState>;

/**
 * Why Home couldn't learn it, one plain reason: it is reached only through the maker's cloud (`not_local`), needs an
 * account or app of the maker's (`needs_vendor_account`), Home couldn't read from it (`cannot_read`), what it needs
 * isn't under a licence Home may use (`licence`), it would be too big for the box (`too_big`), what Home read didn't
 * match what it should (`did_not_match`), the box runs as many code connectors as it may (`no_room`), the build ran
 * past its time (`took_too_long`), or the AI stopped answering or the plan has nothing left (`ai_unavailable`).
 */
export const BUILD_PROBLEMS = [
  'not_local',
  'needs_vendor_account',
  'cannot_read',
  'licence',
  'too_big',
  'did_not_match',
  'no_room',
  'took_too_long',
  'ai_unavailable',
  'client_unverified',
] as const;
export const BuildProblem = z.enum(BUILD_PROBLEMS);
export type BuildProblem = z.infer<typeof BuildProblem>;

/** What a finished build read: "Home read 14 values for 10 minutes. They match what your current system shows." */
export const BuildResult = z.object({
  /** A description Home's drivers run, or a code connector. */
  runtime: ConnectorRuntime.exclude(['built_in']),
  title: Name,
  minutes: z.number().int().min(1).max(60),
  values: z
    .array(z.object({ name: Name, kind: DeviceKind, unit: Unit.nullable(), reading: Reading.nullable() }))
    .max(64),
  /** What it saw and left out, because Home has no word for it yet. */
  leftOut: z.array(Name).max(32),
  /** From 2.21 a repair holds added or widened actions at Off until the owner reviews them. */
  actions: z
    .array(z.object({ action: ConnectorActionKey, label: Name, widened: z.boolean().optional() }))
    .max(16),
  /** Whether its readings match what the home's current system shows; null when there is none to compare with. */
  matchesCurrent: z.boolean().nullable(),
});
export type BuildResult = z.infer<typeof BuildResult>;

/** A build, as the app shows it. One runs at a time; it ends ready, failed or cancelled. */
export const Build = z.object({
  build: BuildId,
  discovery: DiscoveryId,
  /** The found device's name. */
  name: Name,
  step: BuildStep,
  state: BuildState,
  startedAt: Timestamp,
  endedAt: Timestamp.nullable(),
  problem: BuildProblem.nullable(),
  /** Set once `ready`. */
  result: BuildResult.nullable(),
  /** From 2.21: the installed connector this build repairs (`connector-repair.ts`); absent for a new one. */
  repairs: ConnectorId.optional(),
});
export type Build = z.infer<typeof Build>;

/**
 * Teach Home a found device whose `support` is `can_learn`. `understood`: the person saw "While learning, readings
 * from this device are sent to Claude." (HOM-227), which the app shows before every build.
 */
export const ConnectorsBuildStartInput = z.strictObject({
  discovery: DiscoveryId,
  understood: z.literal(true),
  /** From 2.21, the owner's: the public Home Assistant component the build reads as its reference (`build-reference.ts`). */
  reference: HaComponentName.optional(),
  /** From 2.21, the owner's: build a fix for this installed connector from this home (`connector-repair.ts`). */
  repair: ConnectorId.optional(),
});
export type ConnectorsBuildStartInput = z.infer<typeof ConnectorsBuildStartInput>;

export const ConnectorsBuildCancelInput = z.strictObject({ build: BuildId });

/** "Start reading": add a ready build's device, reading only (each action Off), and start its setup. */
export const ConnectorsEnableInput = z.strictObject({ build: BuildId, ...Placing });
export type ConnectorsEnableInput = z.infer<typeof ConnectorsEnableInput>;

/* Actions, removing and sharing ---------------------------------------------------------------------------------- */

/** Set one action's permission. Off to Allowed in one go isn't offered: switching on makes it Ask me (HOM-230). */
export const ConnectorsPermissionSetInput = z.strictObject({
  connector: ConnectorId,
  action: ConnectorActionKey,
  permission: ActionPermission,
});
export type ConnectorsPermissionSetInput = z.infer<typeof ConnectorsPermissionSetInput>;

/** Remove a ready-made or learned connector and its devices; a built-in family isn't removed. */
export const ConnectorsRemoveInput = z.strictObject({ connector: ConnectorId });
export const ConnectorsRemoveOutput = z.object({ removed: z.literal(true), devices: Count });

/** What sharing scrubs out before anything goes: each kind replaced, and how many. */
export const SHARE_SCRUBBED = ['address', 'mac', 'serial', 'name', 'token'] as const;

export const ShareToken = z.string().regex(/^sh_[A-Za-z0-9_-]{16,64}$/);

/** Exactly what would be sent to Whombat for review, after scrubbing (HOM-233). */
export const ConnectorsSharePreview = z.object({
  connector: ConnectorRef,
  /** Pass it to `connectors.share.send`; it is good until `until`. */
  share: ShareToken,
  until: Timestamp,
  files: z
    .array(z.object({ path: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/), bytes: Count }))
    .min(1)
    .max(64),
  scrubbed: z.array(z.object({ what: z.enum(SHARE_SCRUBBED), count: Count })).max(SHARE_SCRUBBED.length),
  /** Recordings of the device's answers that go along. */
  recordings: Count,
});
export type ConnectorsSharePreview = z.infer<typeof ConnectorsSharePreview>;

export const ConnectorsShareSendInput = z.strictObject({ connector: ConnectorId, share: ShareToken });
export const ConnectorsShareSent = z.object({ sent: z.literal(true), at: Timestamp });

/* Errors and live messages --------------------------------------------------------------------------------------- */

/**
 * Why a connectors call or a builder call changed nothing (the `connector` error): "Let Home learn devices" is off
 * (`learning_off`), no AI is signed in (`signed_out`), a build runs already (`build_running`), the box has less than
 * 1.5 GiB free (`low_memory`, HOM-228), it runs as many code connectors as it may (`no_room`), the found device isn't
 * one Home can learn or add (`not_learnable`), the build isn't ready (`not_ready`), a built-in family can't be removed
 * (`built_in`), Allowed isn't offered yet (`allowed_not_offered`), sharing needs the box's own Link (`link_off`), or a
 * build or setup already ended (`ended`).
 */
export const CONNECTOR_CALL_PROBLEMS = [
  'learning_off',
  'signed_out',
  'build_running',
  'low_memory',
  'no_room',
  'not_learnable',
  'not_ready',
  'built_in',
  'allowed_not_offered',
  'link_off',
  'ended',
] as const;
export const ConnectorCallProblem = z.enum(CONNECTOR_CALL_PROBLEMS);
export type ConnectorCallProblem = z.infer<typeof ConnectorCallProblem>;

/** Live: a build moved on, ended or failed, to owners and admins. Fixed steps only; nothing the AI wrote. */
export const ConnectorBuildLive = z.object({
  kind: z.literal('connector_build'),
  build: BuildId,
  step: BuildStep,
  state: BuildState,
  problem: BuildProblem.nullable(),
});
export type ConnectorBuildLive = z.infer<typeof ConnectorBuildLive>;

/**
 * Live: a connector's setup needs an answer (while a build reads the device, or after the device itself moved on, a
 * button pressed), to the owner or admin who started it; answer with `connectors.setup.step`.
 */
export const ConnectorSetupLive = z.object({ kind: z.literal('connector_setup'), setup: ConnectorSetup });
export type ConnectorSetupLive = z.infer<typeof ConnectorSetupLive>;
