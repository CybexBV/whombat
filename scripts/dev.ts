/**
 * `pnpm dev` (hermes-engine.md HE-49): the server, the runner, the commands' network (`whombat-agent-net`,
 * one-person.md OP-S106) and the house service (`@whombat/house`) as one development box, in the one runtime
 * mode, with development's stand-ins. What this adds to the root `.env` and the environment (each only when neither sets
 * it): the scripted Hermes as the engine (`WHOMBAT_HERMES_BIN`; `pnpm hermes:install` and `WHOMBAT_HERMES_BIN` for the
 * real one) and `WHOMBAT_ALLOW_SCRIPTED=1`, so its turns run without anyone's sign-in. The rest stands in by itself
 * outside production: no licence, the box's identity made at the first start and a stand-in manager under
 * `WHOMBAT_HOME`, no relay, FakeGitHub, a stand-in 1Password for `ops_dev_…` tokens (`pnpm --filter @whombat/server
 * onepassword:dev` changes its items), the agent's commands in the same wrapper as on the appliance (the host's tools
 * without `WHOMBAT_AGENT_TOOLS`, Docker only with `WHOMBAT_CONTAINERS_SOCKET`), the boot migrating the database,
 * which is made first when it isn't there (`db:ensure`, for a worktree with a database of its own).
 *
 * `WHOMBAT_EDITION=community pnpm dev` runs it as a community box (hermes-engine.md HE-S221): claimed on its own page,
 * `http://localhost:<PORT + 80>/`, with the claim code the server logs; a stand-in Tailscale that signs itself in.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

const root = resolve(import.meta.dirname, '..');
/** The scripted ACP stand-in for Hermes (hermes-engine.md HE-33, HE-S100), as `@whombat/agent-runtime/testing/hermes` names it. */
const SCRIPTED_HERMES = join(root, 'packages/agent-runtime/src/hermes/testing/scripted-hermes.ts');
const dotEnv = existsSync(join(root, '.env')) ? parseEnv(readFileSync(join(root, '.env'), 'utf8')) : {};
const isSet = (key: string) => Boolean(process.env[key]?.trim() || dotEnv[key]?.trim());

function findLocalClaudeSignIn(env: NodeJS.ProcessEnv): string | null {
  const candidate = env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude');
  try {
    const resolved = realpathSync(candidate);
    return existsSync(join(resolved, '.credentials.json')) ? resolved : null;
  } catch {
    return null;
  }
}

// The root `.env` goes to every part, not only to those that read it themselves: the commands' network finds its
// socket under `WHOMBAT_HOME`, so two checkouts with their own `.env` never share one.
const env: NodeJS.ProcessEnv = { ...dotEnv, ...process.env };
if (!isSet('WHOMBAT_HERMES_BIN')) {
  env.WHOMBAT_HERMES_BIN = SCRIPTED_HERMES;
  if (!isSet('WHOMBAT_ALLOW_SCRIPTED')) env.WHOMBAT_ALLOW_SCRIPTED = '1';
}
const whombatHome = env.WHOMBAT_HOME?.trim() || join(homedir(), '.whombat');
const houseRoot = join(whombatHome, 'house');
if (!isSet('WHOMBAT_HOUSE_STATE')) env.WHOMBAT_HOUSE_STATE = join(houseRoot, 'state');
if (!isSet('WHOMBAT_HOUSE_SOCKET')) env.WHOMBAT_HOUSE_SOCKET = join(houseRoot, 'api.sock');
if (!isSet('WHOMBAT_HOUSE_BACKUP')) env.WHOMBAT_HOUSE_BACKUP = join(houseRoot, 'backup');
if (!isSet('WHOMBAT_HOUSE_KEY_FILE')) env.WHOMBAT_HOUSE_KEY_FILE = join(houseRoot, 'house.key');
// The house service's ports follow the server's, so two development boxes on one machine never share them: listeners
// at PORT+20…PORT+69 and serial bridges at PORT+81…PORT+99 (PORT+80 is the box's own page).
const serverPort = Number.parseInt(env.PORT?.trim() || '4400', 10) || 4400;
if (!isSet('WHOMBAT_HOUSE_LISTEN_PORTS'))
  env.WHOMBAT_HOUSE_LISTEN_PORTS = `${serverPort + 20}-${serverPort + 69}`;
if (!isSet('WHOMBAT_HOUSE_BRIDGE_PORTS'))
  env.WHOMBAT_HOUSE_BRIDGE_PORTS = `${serverPort + 81}-${serverPort + 99}`;
const forceScriptedDigger = env.WHOMBAT_DIGGER_SCRIPTED === '1' || dotEnv.WHOMBAT_DIGGER_SCRIPTED === '1';
if (!forceScriptedDigger && !isSet('WHOMBAT_DEV_CLAUDE_CONFIG_DIR') && env.NODE_ENV !== 'production') {
  const localClaude = findLocalClaudeSignIn(env);
  if (localClaude) env.WHOMBAT_DEV_CLAUDE_CONFIG_DIR = localClaude;
}
console.log(
  `[dev] engine: ${env.WHOMBAT_HERMES_BIN === SCRIPTED_HERMES ? 'the scripted Hermes' : (env.WHOMBAT_HERMES_BIN ?? dotEnv.WHOMBAT_HERMES_BIN)}`,
);
console.log(
  `[dev] digger: ${env.WHOMBAT_DEV_CLAUDE_CONFIG_DIR ? 'Claude Code (local sign-in)' : 'scripted fake model'}`,
);

// A worktree's own database (its root `.env`) is made the first time.
await new Promise<void>((done) => {
  spawn('pnpm', ['--filter', '@whombat/server', '--silent', 'db:ensure'], {
    cwd: root,
    env,
    stdio: 'inherit',
  }).on('exit', () => done());
});

const child = spawn(
  'pnpm',
  [
    'exec',
    'concurrently',
    '-k',
    '-n',
    'server,runner,agent-net,house',
    '-c',
    'blue,green,magenta,cyan',
    'pnpm --filter @whombat/server dev',
    'pnpm --filter @whombat/runner dev',
    'pnpm --filter @whombat/agent-net dev',
    'pnpm --filter @whombat/house dev',
  ],
  { cwd: root, env, stdio: 'inherit' },
);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
