import { DESK_FLOW_TRAIL_S } from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  commandKind,
  commandLines,
  DOING_FIRST_ITEMS,
  DOING_NEXT_ITEMS,
  doingNow,
  doingStep,
  forgetThreadDoings,
  itemKind,
  type Live,
  type Step,
  saidOf,
  stepOf,
  threadDoings,
  toolKind,
  toolName,
  trailOf,
  withFixing,
} from './software-doing';

const NOW = Date.parse('2026-12-09T07:45:00Z');
const ago = (s: number) => NOW - s * 1000;
const iso = (s: number) => new Date(ago(s)).toISOString();
const RUN = 'run:10';
const live = (over: Partial<Live> = {}): Live => ({
  status: 'running',
  activeRun: RUN,
  helpers: 0,
  commands: [],
  ...over,
});

let position = 0;
function step(doing: Step['doing'], secondsAgo: number, over: Partial<Step> = {}): Step {
  position += 1;
  return {
    position,
    run: RUN,
    doing,
    what: null,
    failed: false,
    running: false,
    start: null,
    at: ago(secondsAgo),
    ...over,
  };
}

describe('a command item', () => {
  it('reads the command, not its output, whichever agent ran it', () => {
    // Gemini's agent marks where the output starts; the setup line before the program is part of the command.
    expect(
      commandLines(
        '$ export PATH=/opt/node/bin:$PATH TMPDIR=/scratch\nfast-test\nDuration: 1m49s\nCommand exited with code 0.',
      ),
    ).toContain('fast-test');
    // Claude's puts the output right after the command: only the first line counts.
    expect(commandLines('$ ls apps\nvitest.config.ts\npnpm test')).toBe('ls apps');
    // Codex runs each command in a login shell.
    expect(commandLines("/bin/bash -lc 'pnpm exec vitest run a.test.ts'")).toBe(
      'pnpm exec vitest run a.test.ts',
    );
  });

  it.each([
    ['fast-test', 'testing', 'checks'],
    ['WEB_VISUAL_PORT=5641 pnpm visual messaging.spec.ts', 'testing', 'screens'],
    ['pnpm --filter @whombat/screen exec vitest run src/flows.test.ts', 'testing', 'tests'],
    ['cd apps/server && pnpm typecheck', 'testing', 'types'],
    ['pnpm check', 'testing', 'fullCheck'],
    ['pnpm e2e:box', 'testing', 'browser'],
    ['go test ./...', 'testing', 'tests'],
    ['fast-test run -- nix build .#image', 'building', 'build'],
    ['pnpm install --frozen-lockfile', 'building', 'install'],
    ['pnpm publish:apk --env prod', 'building', 'apps'],
    ['"$(git config whombat.ops)"/bin/land --what "a fix" --why "it broke"', 'shipping', 'join'],
    ['git add -A && git commit -m "web: fix" && git push origin HEAD', 'shipping', 'push'],
    ['gh pr create --fill', 'shipping', 'pullRequest'],
  ])('%s is %s', (command, doing, what) => {
    expect(commandKind(command)).toEqual({ doing, what });
  });

  it.each([
    ['grep -n "HANDOFF_STAGES\\|HANDOFF_TRACK" packages/core/src -r | head -5', 'reading'],
    ['"$(git config whombat.ops)"/bin/land status', 'reading'],
    ['git log --oneline -5', 'reading'],
    ["cat > apps/web/src/a.test.ts <<'EOF'", 'editing'],
    ["sed -i 's/a/b/' apps/web/src/a.ts", 'editing'],
    ['git commit -m "web: fix"', 'editing'],
    // git's own options before its command.
    ['git -C /srv/site commit -am wip', 'editing'],
    ['git --git-dir=/srv/site/.git --work-tree=/srv/site commit -am wip', 'editing'],
    ['git --git-dir /srv/site/.git add .', 'editing'],
    ['git --no-pager -c core.pager=cat log -5', 'reading'],
    ['git -c user.name=x push origin HEAD', 'shipping'],
    ['curl -s http://localhost:4400/health', 'command'],
  ])('%s is %s', (command, doing) => {
    expect(commandKind(command).doing).toBe(doing);
  });
});

describe('a tool call', () => {
  it('goes by the tool’s own name, whatever server or agent it came through', () => {
    expect(toolName('{\n  "toolName": "mcp__t3-code__delegate_task",')).toBe('delegate_task');
    expect(toolName('{"toolName": "t3-code.tool_search"}')).toBe('tool_search');
    expect(toolName('{"toolName": "Run manage_task"}')).toBe('manage_task');
    expect(toolKind('delegate_task')?.doing).toBe('helpers');
    expect(toolKind('tool_search')?.doing).toBe('reading');
    expect(toolKind('edit')?.doing).toBe('editing');
    expect(toolKind('write_file')?.doing).toBe('editing');
    expect(toolKind('preview_snapshot')).toEqual({ doing: 'testing', what: 'browser' });
    // Asking how a background command does says nothing of its own.
    expect(toolKind('manage_task')).toBeNull();
  });

  it('reads the other items by their type', () => {
    expect(itemKind({ type: 'file_change', text: '/x/a.ts' })?.doing).toBe('editing');
    expect(itemKind({ type: 'reasoning', text: 'Looking at it' })?.doing).toBe('thinking');
    expect(itemKind({ type: 'assistant_message', text: 'Done.' })).toBeNull();
    expect(itemKind({ type: 'command_execution', text: '$ Preparing workspace' })).toBeNull();
  });

  it('counts only an action as running: a plan stays open while its steps are', () => {
    const base = { position: 3, runId: RUN, updatedAt: iso(5), status: 'running' };
    expect(stepOf({ ...base, type: 'command_execution', text: '$ fast-test' })?.running).toBe(true);
    expect(stepOf({ ...base, type: 'todo_list', text: '[completed] Plan' })?.running).toBe(false);
    expect(stepOf({ ...base, position: undefined, type: 'reasoning' })).toBeNull();
  });
});

describe('what a thread does now', () => {
  it('runs a test: since it started, while it thinks and reads in between', () => {
    const steps = [
      step('editing', 400),
      step('testing', 300, { running: true, start: ago(300), what: 'screens' }),
      step('thinking', 100),
      step('reading', 60),
    ];
    expect(doingNow(steps, live(), NOW)).toEqual({ doing: 'testing', what: 'screens', since: ago(300) });
  });

  it('fixes what a failed test found until the next test passes', () => {
    const steps = withFixing([
      step('testing', 600, { what: 'screens', failed: true }),
      step('reading', 500),
      step('editing', 30),
    ]);
    expect(doingNow(steps, live(), NOW)).toMatchObject({ doing: 'fixing', what: 'screens', since: ago(600) });
    const again = withFixing([...steps, step('testing', 10, { what: 'screens' }), step('reading', 5)]);
    expect(doingNow(again, live(), NOW)?.doing).toBe('reading');
  });

  it('works with its helpers while T3 Code holds it for them, and runs its background command', () => {
    const steps = [step('helpers', 900), step('thinking', 800)];
    expect(doingNow(steps, live({ status: 'waiting', activeRun: null, helpers: 2 }), NOW)?.doing).toBe(
      'helpers',
    );
    expect(doingNow(steps, live({ status: 'waiting', commands: ['pnpm visual'] }), NOW)).toMatchObject({
      doing: 'testing',
      what: 'screens',
    });
  });

  it('says a command in the words its agent gave it, and that it waits for one it left running', () => {
    const run = { position: 4, runId: RUN, type: 'command_execution', status: 'running', updatedAt: iso(20) };
    const said = stepOf({ ...run, text: '$ node x.mjs', commandDescription: 'Compare the two readings' });
    const now = doingNow(said ? [said] : [], live(), NOW);
    expect(now).toMatchObject({ doing: 'command', say: 'Compare the two readings' });
    expect(doingStep('en', now)).toBe('Compare the two readings');
    const held = live({
      status: 'waiting',
      activeRun: null,
      commands: ['Follow the rest of the first check'],
    });
    expect(doingNow([step('reading', 900)], held, NOW)).toMatchObject({
      held: true,
      say: 'Follow the rest of the first check',
      since: ago(900),
    });
    // A command isn't a description of itself.
    for (const raw of ['D=/x; for i in 1 2; do echo $i; done', 'tail -f /var/log/x', 'node ./run.mjs', 'ls'])
      expect(saidOf(raw), raw).toBeUndefined();
  });

  it('thinks when nothing moved for a while but its turn goes on', () => {
    const steps = [step('reading', 600)];
    expect(doingNow(steps, live(), NOW)).toMatchObject({ doing: 'thinking', since: ago(600) });
    // A command still marked running from an ended turn says nothing.
    const stale = [step('testing', 900, { running: true, run: 'run:9', start: ago(900) })];
    expect(doingNow(stale, live({ activeRun: RUN }), NOW)?.doing).toBe('thinking');
  });
});

describe('what a thread did over the last half hour', () => {
  it('fills the half hour, the heaviest thing in each slice, a failed test marked', () => {
    const steps = withFixing([
      step('reading', 1500),
      step('editing', 1200),
      step('testing', 900, { what: 'tests', failed: true, start: ago(1100) }),
      step('thinking', 890),
      step('editing', 700),
      step('testing', 400, { what: 'tests', start: ago(600) }),
    ]);
    const parts = trailOf(steps, NOW, doingNow(steps, live(), NOW)) ?? [];
    expect(parts.reduce((sum, p) => sum + p.s, 0)).toBe(DESK_FLOW_TRAIL_S);
    expect(parts[0]).toEqual({ s: expect.any(Number) });
    const order = parts.flatMap((p) => (p.doing ? [p.failed ? 'failed' : p.doing] : []));
    expect(order).toEqual(['reading', 'editing', 'failed', 'fixing', 'testing', 'thinking']);
  });

  it('is nothing when the thread did nothing the page knows of', () => {
    expect(trailOf([], NOW, null)).toBeUndefined();
  });
});

describe('reading the threads', () => {
  afterEach(() => forgetThreadDoings());
  const body = (items: Record<string, unknown>[], thread: Record<string, unknown> = {}) => ({
    thread: { status: 'running', activeRunId: RUN, pendingBackgroundTasks: [], ...thread },
    items,
  });
  const item = (p: number, type: string, text: string, secondsAgo: number, status = 'completed') => ({
    position: p,
    runId: RUN,
    type,
    text,
    status,
    updatedAt: iso(secondsAgo),
  });

  it('reads a thread again only when T3 Code’s list says it moved, the newest items only', async () => {
    const asked: number[] = [];
    let answer = body([item(1, 'command_execution', '$ fast-test', 40, 'running')]);
    const read = async (_id: string, limit: number) => {
      asked.push(limit);
      return answer;
    };
    const t = { id: 't1', items: 1, updatedAt: iso(40) };
    const first = await threadDoings('con_a', [t], read, ago(30));
    expect(first.get('t1')?.doing).toMatchObject({ doing: 'testing', what: 'checks', since: ago(40) });
    await threadDoings('con_a', [t], read, ago(20));
    expect(asked).toEqual([DOING_FIRST_ITEMS]);
    // The test ended and the agent read a file: it keeps when the test started.
    answer = body([
      item(1, 'command_execution', '$ fast-test', 10, 'failed'),
      item(2, 'dynamic_tool', '{"toolName": "Read"}', 5),
    ]);
    const after = await threadDoings('con_a', [{ ...t, items: 2, updatedAt: iso(5) }], read, NOW);
    expect(asked).toEqual([DOING_FIRST_ITEMS, DOING_NEXT_ITEMS]);
    expect(after.get('t1')?.doing).toMatchObject({ doing: 'fixing', what: 'checks' });
    expect(after.get('t1')?.trail?.some((p) => p.failed)).toBe(true);
  });

  it('lets a thread go once it is no longer at work, and keeps nothing it couldn’t read', async () => {
    const read = async () => {
      throw new Error('T3 Code is away');
    };
    const out = await threadDoings('con_b', [{ id: 't1', items: 1, updatedAt: iso(5) }], read, NOW);
    expect(out.size).toBe(0);
    expect((await threadDoings('con_b', [], read, NOW)).size).toBe(0);
  });
});
