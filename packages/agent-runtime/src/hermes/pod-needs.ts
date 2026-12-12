/**
 * Shared pod shape builder for both Hermes and Digger turns in the person's pod.
 * Both engines produce the exact same `PodNeeds` so switching threads between engines never restarts the pod.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandInstall, resolveCommand } from '../access/managed/sandbox';
import type { PodNeeds, TurnInput } from '../contract';
import { runsApart } from '../outside';
import { providerExecutable } from '../providers/drift';
import {
  HERMES_PRIVATE_DIRS,
  hermesInstalls,
  hermesPersonProfile,
  prepareHermesProfile,
  realCommand,
} from './profile';

/** The stdio MCP bridge Hermes starts for Whombat's tools, shipped next to the runtime bundles. */
export const HERMES_MCP_BRIDGE = fileURLToPath(new URL('./mcp-bridge.mjs', import.meta.url));

export interface PersonPodNeedsOptions {
  root: string;
  bin?: string;
  env: NodeJS.ProcessEnv;
}

/**
 * Returns the person's pod shape (`PodNeeds`) independent of which engine runs the turn, or null for an outsiders'
 * turn (which never runs in the person's pod).
 */
export async function personPodNeeds(
  options: PersonPodNeedsOptions,
  input: Pick<TurnInput, 'context' | 'credential'>,
): Promise<PodNeeds | null> {
  if (runsApart(input.context)) return null;
  const profile = hermesPersonProfile(options.root);
  await prepareHermesProfile(options.root, profile);
  const { env } = options;
  const bin = options.bin && resolveCommand(options.bin, env.PATH) ? realCommand(options.bin, env) : '';
  const hasHermes = Boolean(bin);
  const claude = resolveCommand(providerExecutable('claude', env), env.PATH)
    ? realCommand(providerExecutable('claude', env), env)
    : null;
  return {
    profile,
    bin,
    installs: [
      ...(claude ? commandInstall(claude, env.PATH) : []),
      ...(hasHermes ? hermesInstalls(bin) : []),
    ],
    readable: [dirname(HERMES_MCP_BRIDGE)],
    denied: HERMES_PRIVATE_DIRS.map((d) => join(profile, d)),
    path: hasHermes ? [dirname(bin)] : [],
    env: {
      HERMES_HOME: profile,
      ...(claude ? { CLAUDE_SUBSCRIPTION_DIRECTSDK_COMMAND: claude } : {}),
    },
    credentialEnv: { ...(input.credential?.env ?? {}) },
  };
}
