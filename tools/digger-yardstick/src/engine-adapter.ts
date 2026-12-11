/**
 * Adapter that checks which agent engine the running development box's runner will execute turns on.
 *
 * Digger is the default engine for every eligible turn whenever a Digger-capable runner is connected, and the
 * server falls back to dormant Hermes only when no connected runner advertises Digger (for example a runner
 * started with `WHOMBAT_DIGGER=0`). Because the deprecated `diggerNewChats` setting no longer switches engines
 * at claim time, this adapter reads the live runner capabilities via `host.agents` and refuses loudly when the
 * connected runner does not match the engine requested for the run.
 */
import type { ApplianceSession } from '@whombat/client/session';
import type { AgentEngine } from '@whombat/core/domain';

export interface EngineSwitchAdapter {
  /** Ensures new private Chat threads on this box will execute on `engine`, or throws if the runner cannot. */
  setEngineForNewChats(engine: AgentEngine): Promise<void>;
  /** Reads which engine the connected development runner will execute new private Chat threads on. */
  getEngineForNewChats(): Promise<AgentEngine>;
}

export interface CreateRunnerEngineAdapterOptions {
  session: ApplianceSession;
  burrowSlug: string;
}

interface HostAgentsStatusBody {
  runner?: { connected?: boolean };
  hermes?: { ready?: boolean } | null;
  digger?: { ready?: boolean } | null;
}

function isOk(res: { status: number }): boolean {
  return res.status >= 200 && res.status < 300;
}

/**
 * Inspects the running development box's connected runner (`host.agents`) so yardstick never silently
 * attributes Digger turns to Hermes (or vice versa).
 */
export function createRunnerEngineAdapter(options: CreateRunnerEngineAdapterOptions): EngineSwitchAdapter {
  const { session, burrowSlug } = options;

  async function readActiveEngine(): Promise<AgentEngine> {
    const res = await session.invoke('host.agents', {
      params: { burrow: burrowSlug },
      query: {},
      body: undefined,
    });
    if (!isOk(res)) {
      throw new Error(`Could not read runner engine status via host.agents (HTTP ${res.status}).`);
    }
    const body = (res.body ?? null) as HostAgentsStatusBody | null;
    if (!body?.runner?.connected) {
      throw new Error(
        'No runner is connected to this development box. Start `pnpm dev` for Digger or `WHOMBAT_DIGGER=0 pnpm dev` for Hermes.',
      );
    }
    if (body.digger?.ready) return 'digger';
    if (body.hermes?.ready) return 'hermes';
    throw new Error('Neither Digger nor Hermes is ready on the connected development runner.');
  }

  return {
    async getEngineForNewChats(): Promise<AgentEngine> {
      return readActiveEngine();
    },

    async setEngineForNewChats(engine: AgentEngine): Promise<void> {
      const active = await readActiveEngine();
      if (active === engine) return;

      if (engine === 'hermes') {
        throw new Error(
          'Cannot run Hermes tasks while a Digger-capable runner is connected: the server routes all eligible turns to Digger. ' +
            'Restart the development box with `WHOMBAT_DIGGER=0 pnpm dev` and run `--engine hermes` into the same `--out` directory.',
        );
      }

      throw new Error(
        'Cannot run Digger tasks while no Digger-capable runner is connected (`WHOMBAT_DIGGER=0` or Digger not ready). ' +
          'Restart the development box with `pnpm dev` (`WHOMBAT_DIGGER=1`) and run `--engine digger` into the same `--out` directory.',
      );
    },
  };
}
