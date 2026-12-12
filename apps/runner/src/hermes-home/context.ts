/** Digger and the profile service share the existing homes, skill folders and profile lock. */
import { basename, dirname, join } from 'node:path';
import {
  hermesFeedbackProfile,
  hermesPersonProfile,
  LockBusyError,
  lockHermesProfile,
  prepareHermesProfile,
} from '@whombat/agent-runtime';
import type { HermesHome, HermesHomeErrorCode } from '@whombat/core';
import type { HermesSkillsSteps } from './skills-plugin';

/** A step's failure, with the code the server acts on (`HermesHomeErrorCode`). */
export class HermesHomeError extends Error {
  constructor(
    readonly code: HermesHomeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'HermesHomeError';
  }
}

export interface HermesHomeOptions {
  /** `WHOMBAT_HERMES_ROOT`: the person's home, with `locks/` and the service's own `transfers/` and `pending/`. */
  root: string;
  /** Optional scripted development fixture. */
  bin?: string;
  /** Runner environment, including the release catalog path. */
  env?: NodeJS.ProcessEnv;
  /** How long a step waits for a turn to let go of the profile before it answers `busy` (default 5 s). */
  lockWaitMs?: number;
  /** The person's skills folder (OP-08), default `<root>/skills`; its archive is `home.export` of `{kind: 'skills'}`. */
  skillsDir?: string;
  /** The runner's private cache, outside the profile and its backups. */
  skillsState?: string;
  /** Alternate catalog for tests. */
  skillsSteps?: HermesSkillsSteps;
  /**
   * The person's pod (hermes-native.md HN-W11): a step quiesces it first — no new turn, the running ones end, the pod
   * stops and lets go of the profile's lock — and a `polite` one is refused while a turn runs there.
   */
  pods?: ProfilePods;
  /**
   * Optional hook wired to the Digger engine so forgetting a `digger:` session also drops any warm in-memory copy
   * (`id` is the bare session id without the `digger:` prefix).
   */
  digger?: DiggerSessionForgetter;
  log?: (level: 'info' | 'warn', msg: string) => void;
}

/** What a step needs of the pod (`PodManager`). */
export interface ProfilePods {
  quiesce(signal?: AbortSignal): Promise<() => void>;
  busy(): boolean;
  /** Drops a Digger session's warm in-memory copy from a running pod without waking a cold one. */
  forgetDiggerSession?(podKey: string, sessionId: string, signal?: AbortSignal): Promise<boolean>;
}

/** Hook for the Digger engine to drop any warm in-memory copy of a forgotten session. */
export interface DiggerSessionForgetter {
  forgetSession(id: string): Promise<void> | void;
}

export class HermesHomeContext {
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly lockWaitMs: number;
  /** The person's Hermes home. */
  readonly profile: string;
  readonly skillsDir: string;
  readonly skillsState: string;
  readonly skillsSteps: HermesSkillsSteps | null;
  readonly pods: ProfilePods | null;
  readonly digger: DiggerSessionForgetter | null;
  readonly log: (level: 'info' | 'warn', msg: string) => void;

  constructor(options: HermesHomeOptions) {
    this.root = options.root;
    this.env = options.env ?? process.env;
    this.lockWaitMs = options.lockWaitMs ?? 5_000;
    this.profile = hermesPersonProfile(options.root);
    this.skillsDir = options.skillsDir ?? join(this.profile, 'skills');
    this.skillsState = options.skillsState ?? join(dirname(options.root), `${basename(options.root)}-skills`);
    this.skillsSteps = options.skillsSteps ?? null;
    this.pods = options.pods ?? null;
    this.digger = options.digger ?? null;
    this.log = options.log ?? (() => {});
  }

  /** The service's own private directories under the root. */
  dir(name: 'transfers' | 'pending'): string {
    return join(this.root, name);
  }

  /** A home's directory: the person's profile, or the outsiders'. */
  profileDir(home: HermesHome = 'person'): string {
    return home === 'person' ? this.profile : hermesFeedbackProfile(this.root);
  }

  /**
   * Runs `fn` on a home (made private if missing; the person's unless `home` says) while holding its lock, so no Hermes
   * runs on it meanwhile; `busy` when a turn holds it longer than `waitMs`, or (`polite`) while a turn waits for it.
   */
  async withProfile<T>(
    fn: (dir: string) => Promise<T>,
    options: { waitMs?: number; holder?: string; polite?: boolean; home?: HermesHome } = {},
  ): Promise<T> {
    const dir = this.profileDir(options.home);
    await prepareHermesProfile(this.root, dir);
    const busy = () => new HermesHomeError('busy', 'The agent is working in this home right now.');
    // The person's pod first (HN-W11): its Hermes holds the profile while it lives. The outsiders' has none.
    const pods = dir === this.profile ? this.pods : null;
    if (options.polite && pods?.busy()) throw busy();
    let lift: (() => void) | null = null;
    if (pods) {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(busy()), options.waitMs ?? this.lockWaitMs);
      timer.unref?.();
      try {
        lift = await pods.quiesce(stop.signal);
      } catch (err) {
        throw err instanceof HermesHomeError ? err : busy();
      } finally {
        clearTimeout(timer);
      }
    }
    try {
      let lock: Awaited<ReturnType<typeof lockHermesProfile>>;
      try {
        lock = await lockHermesProfile(this.root, dir, {
          holder: options.holder ?? 'hermes-home',
          waitMs: options.waitMs ?? this.lockWaitMs,
          ...(options.polite ? { polite: true } : {}),
        });
      } catch (err) {
        if (err instanceof LockBusyError) throw busy();
        throw err;
      }
      try {
        return await fn(dir);
      } finally {
        await lock.release();
      }
    } finally {
      lift?.();
    }
  }
}
