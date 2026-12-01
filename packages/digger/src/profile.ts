/**
 * Per-turn profile resolution and outsider isolation for Digger.
 *
 * The owner's turns use the person's profile (`HERMES_HOME`) with memory, skills and sessions stored there.
 * Outsiders' turns (`outside: true` — Feedback assessments, tracker customer reports, incoming mail) must use the
 * outsiders' own profile folder (`profiles/_feedback`) with memory, user profile, owner skills and post-answer review
 * turned off, and are refused if pointed at the owner's profile.
 */
import { realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { type DiggerTurnStart, HERMES_HOME_PROFILES } from '@whombat/core';
import { MemoryStore } from './memory/store.ts';
import { SessionStore } from './session/store.js';
import { compileToolPolicy } from './tools/policy.js';
import type { CompiledToolPolicy } from './tools/types.js';
import { WriteRecordStore } from './writes/store.js';

const OUTSIDE_PROFILE_SUFFIX = `${sep}profiles${sep}${HERMES_HOME_PROFILES.outside}`;

export class OutsiderProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutsiderProfileError';
  }
}

export interface TurnProfileOptions {
  /** Fallback profile directory when `turn.start.profileDir` is omitted (owner turns only). */
  defaultProfileDir?: string;
  /** Owner's profile directory when known; an outsider turn pointing here is refused. */
  ownerProfileDir?: string;
  /** Process environment used to read `HERMES_HOME` when `profileDir` is omitted. */
  env?: Readonly<NodeJS.ProcessEnv>;
}

export interface ResolvedTurnProfile {
  /** Absolute profile directory that owns `digger/sessions/`, `digger/writes/` and `memories/`. */
  profileDir: string;
  outside: boolean;
  memoryEnabled: boolean;
  userProfileEnabled: boolean;
  skillsEnabled: boolean;
  reviewEnabled: boolean;
}

function isOutsideProfilePath(profileDir: string): boolean {
  const normalized = resolve(profileDir);
  return normalized.endsWith(OUTSIDE_PROFILE_SUFFIX);
}

function canonicalOrResolved(dir: string): string {
  const resolved = resolve(dir);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Resolves the profile folder and feature flags for a Digger turn.
 * Fails closed (`OutsiderProfileError`) if an outsider turn is missing an isolated profile directory or targets the
 * owner's profile (including through a symlink).
 */
export function resolveTurnProfile(
  start: Pick<DiggerTurnStart, 'outside' | 'profileDir' | 'policy'>,
  options: TurnProfileOptions = {},
): ResolvedTurnProfile {
  const env = options.env ?? process.env;
  const outside = start.outside === true;
  const rawProfile = start.profileDir?.trim() || options.defaultProfileDir?.trim() || env.HERMES_HOME?.trim();
  if (!rawProfile) {
    throw new OutsiderProfileError('No profile directory is configured for this Whombat Engine turn.');
  }
  const profileDir = resolve(rawProfile);

  if (outside) {
    const realProfileDir = canonicalOrResolved(profileDir);
    const realOwnerDir = options.ownerProfileDir ? canonicalOrResolved(options.ownerProfileDir) : null;
    if (
      options.ownerProfileDir &&
      (profileDir === resolve(options.ownerProfileDir) || realProfileDir === realOwnerDir)
    ) {
      throw new OutsiderProfileError('An outsider turn cannot run against the owner’s profile directory.');
    }
    if (!start.profileDir?.trim() && !isOutsideProfilePath(profileDir)) {
      throw new OutsiderProfileError('An outsider turn requires an isolated outsider profile directory.');
    }
    if (!isOutsideProfilePath(profileDir) || !isOutsideProfilePath(realProfileDir)) {
      throw new OutsiderProfileError(
        `An outsider turn must use the ${HERMES_HOME_PROFILES.outside} profile directory.`,
      );
    }
  }

  return {
    profileDir,
    outside,
    memoryEnabled: !outside,
    userProfileEnabled: !outside,
    skillsEnabled: !outside,
    reviewEnabled: !outside && start.policy.review !== false,
  };
}

export interface TurnProfileStores {
  profile: ResolvedTurnProfile;
  sessions: SessionStore;
  memory: MemoryStore;
  writes: WriteRecordStore;
  writesDir: string;
  policy: CompiledToolPolicy;
}

/**
 * Creates the per-turn stores (`SessionStore`, `MemoryStore`, `WriteRecordStore`) and compiled tool policy bound to
 * the resolved profile directory. For outsider turns, memory and user profile are disabled and all files stay inside
 * the outsider profile folder.
 */
export function createTurnStores(
  start: Pick<DiggerTurnStart, 'outside' | 'profileDir' | 'policy'>,
  options: TurnProfileOptions = {},
): TurnProfileStores {
  const profile = resolveTurnProfile(start, options);
  const env = options.env ?? process.env;
  const sessions = new SessionStore(profile.profileDir);
  const memory = new MemoryStore({
    profileDir: profile.profileDir,
    memoryEnabled: profile.memoryEnabled,
    userProfileEnabled: profile.userProfileEnabled,
  });
  const writesDir = join(profile.profileDir, 'digger', 'writes');
  const writes = new WriteRecordStore(profile.profileDir);
  const policy = compileToolPolicy(start.policy, {
    env: { ...env, HERMES_HOME: profile.profileDir },
    hermesHome: profile.profileDir,
  });
  return { profile, sessions, memory, writes, writesDir, policy };
}
