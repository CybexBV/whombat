import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDiggerLoop } from '../loop/runner.js';
import type { LoopTurnEvent } from '../loop/types.js';
import { MemoryStore } from '../memory/store.ts';
import { FakeModelTransport } from '../model/fake.js';
import type { ModelMessage, ModelTransport } from '../model/types.js';
import { SessionStore } from '../session/store.js';
import { SkillCatalog, SkillManager } from '../skills/index.ts';
import { parseToolPolicy } from '../tools/policy.ts';
import { WriteRecordStore } from '../writes/store.js';
import {
  createInitialCounters,
  createPostTurnReviewer,
  evaluateReviewTrigger,
  REVIEW_MARKER_DIR,
  type ReviewUsageReport,
  resolveReviewInputTokenBudget,
  runPostTurnReview,
} from './index.ts';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tempDirs: string[] = [];

async function makeTempProfile(prefix = 'digger-review-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  await mkdir(join(dir, 'memories'), { recursive: true });
  await mkdir(join(dir, 'skills'), { recursive: true });
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('Review triggers and cadence', () => {
  it('fires memory every N user turns, skills every M iterations, resets on tool use, and hydrates on cold resume', () => {
    let counters = createInitialCounters();
    const cfg = { memoryNudgeInterval: 3, skillNudgeInterval: 4 };

    // Turn 1: 1 iteration -> not due (mem=1, skill=1).
    let d = evaluateReviewTrigger(
      counters,
      {
        turnStatus: 'done',
        finalText: 'Done 1',
        modelCalls: 1,
        memoryAvailable: true,
        skillManageAvailable: true,
      },
      cfg,
    );
    expect(d.shouldRun).toBe(false);
    expect(d.reason).toBe('not_due');
    expect(d.nextCounters).toMatchObject({ turnsSinceMemory: 1, itersSinceSkill: 1 });
    counters = d.nextCounters;

    // Turn 2: 3 iterations -> skill hits 4 (fires skill-only!), memory at 2.
    d = evaluateReviewTrigger(
      counters,
      {
        turnStatus: 'done',
        finalText: 'Done 2',
        modelCalls: 3,
        memoryAvailable: true,
        skillManageAvailable: true,
      },
      cfg,
    );
    expect(d.shouldRun).toBe(true);
    expect(d.reviewMemory).toBe(false);
    expect(d.reviewSkills).toBe(true);
    expect(d.nextCounters).toMatchObject({ turnsSinceMemory: 2, itersSinceSkill: 0 });
    counters = d.nextCounters;

    // Turn 3: 4 iterations -> BOTH memory (3/3) and skills (4/4) fire combined!
    d = evaluateReviewTrigger(
      counters,
      {
        turnStatus: 'done',
        finalText: 'Done 3',
        modelCalls: 4,
        memoryAvailable: true,
        skillManageAvailable: true,
      },
      cfg,
    );
    expect(d.shouldRun).toBe(true);
    expect(d.reviewMemory).toBe(true);
    expect(d.reviewSkills).toBe(true);
    expect(d.nextCounters).toMatchObject({ turnsSinceMemory: 0, itersSinceSkill: 0 });
    counters = d.nextCounters;

    // Calling `memory` mid-turn resets turnsSinceMemory; calling `skill_manage` resets itersSinceSkill.
    d = evaluateReviewTrigger(
      counters,
      {
        turnStatus: 'done',
        finalText: 'Saved it.',
        modelCalls: 5,
        calledMemoryTool: true,
        calledSkillManageTool: true,
        messages: [
          { role: 'user', content: 'remember and make a skill' },
          {
            role: 'assistant',
            content: null,
            toolCalls: [
              { id: 'c1', name: 'memory', input: {} },
              { id: 'c2', name: 'skill_manage', input: {} },
            ],
          },
          { role: 'tool', toolCallId: 'c1', content: '{"success":true}' },
          { role: 'tool', toolCallId: 'c2', content: '{"success":true}' },
          { role: 'assistant', content: 'Saved it.' },
        ],
        memoryAvailable: true,
        skillManageAvailable: true,
      },
      cfg,
    );
    expect(d.shouldRun).toBe(false);
    expect(d.nextCounters).toMatchObject({ turnsSinceMemory: 0, itersSinceSkill: 1 });

    // Cold resume hydrates turnsSinceMemory from prior user turns (2 prior user turns % 3 = 2 -> next turn triggers!).
    const hydrated = evaluateReviewTrigger(
      createInitialCounters(),
      {
        turnStatus: 'done',
        finalText: 'Answer 3',
        modelCalls: 1,
        messages: [
          { role: 'user', content: 'u1' },
          { role: 'assistant', content: 'a1' },
          { role: 'user', content: 'u2' },
          { role: 'assistant', content: 'a2' },
          { role: 'user', content: 'u3' },
          { role: 'assistant', content: 'Answer 3' },
        ],
        memoryAvailable: true,
        skillManageAvailable: false,
      },
      cfg,
    );
    expect(hydrated.shouldRun).toBe(true);
    expect(hydrated.reviewMemory).toBe(true);
    expect(hydrated.reviewSkills).toBe(false);
  });

  it('suppresses review on disabled switch, outside turns, policy review=false, delegate children, and failed/empty turns', () => {
    const cfg = { memoryNudgeInterval: 1, skillNudgeInterval: 1 };
    const base = {
      turnStatus: 'done' as const,
      finalText: 'Answer.',
      modelCalls: 1,
      memoryAvailable: true,
      skillManageAvailable: true,
    };

    expect(evaluateReviewTrigger(createInitialCounters(), { ...base, enabled: false }, cfg)).toMatchObject({
      shouldRun: false,
      reason: 'disabled',
    });
    expect(
      evaluateReviewTrigger(createInitialCounters(), { ...base, skipBackgroundReview: true }, cfg),
    ).toMatchObject({
      shouldRun: false,
      reason: 'disabled',
    });
    expect(evaluateReviewTrigger(createInitialCounters(), { ...base, outside: true }, cfg)).toMatchObject({
      shouldRun: false,
      reason: 'outside',
    });
    expect(
      evaluateReviewTrigger(createInitialCounters(), { ...base, policyReview: false }, cfg),
    ).toMatchObject({
      shouldRun: false,
      reason: 'policy_off',
    });
    expect(evaluateReviewTrigger(createInitialCounters(), { ...base, delegateDepth: 1 }, cfg)).toMatchObject({
      shouldRun: false,
      reason: 'delegate_child',
    });
    expect(
      evaluateReviewTrigger(createInitialCounters(), { ...base, turnStatus: 'cancelled' }, cfg),
    ).toMatchObject({
      shouldRun: false,
      reason: 'turn_not_done',
    });
    expect(
      evaluateReviewTrigger(createInitialCounters(), { ...base, turnStatus: 'error' }, cfg),
    ).toMatchObject({
      shouldRun: false,
      reason: 'turn_not_done',
    });
    expect(evaluateReviewTrigger(createInitialCounters(), { ...base, finalText: '   ' }, cfg)).toMatchObject({
      shouldRun: false,
      reason: 'empty_response',
    });
    expect(
      evaluateReviewTrigger(
        createInitialCounters(),
        { ...base, memoryAvailable: false, skillManageAvailable: false },
        cfg,
      ),
    ).toMatchObject({ shouldRun: false, reason: 'no_tools_available' });
  });

  it('computes Hermes input-token budget defaults and overrides accurately', () => {
    expect(resolveReviewInputTokenBudget({})).toBe(120_000);
    expect(resolveReviewInputTokenBudget({ contextWindow: 200_000 })).toBe(150_000);
    expect(resolveReviewInputTokenBudget({ contextWindow: 1_000_000 })).toBe(600_000);
    expect(resolveReviewInputTokenBudget({ maxInputTokens: 50_000 })).toBe(50_000);
    expect(resolveReviewInputTokenBudget({ maxInputTokens: 0 })).toBeNull();
  });
});

describe('runPostTurnReview tool isolation, prompts, read-before-write, and budgets', () => {
  it('restricts tools strictly to memory/skills, blocks non-whitelisted tools, enforces add-only memory and read-before-write', async () => {
    const profileDir = await makeTempProfile();
    const memoryStore = new MemoryStore({ profileDir });
    await memoryStore.loadFromDisk();
    await memoryStore.add('memory', 'Existing server note on 10.100.0.10');

    const skillsDir = join(profileDir, 'skills');
    const skillCatalog = new SkillCatalog({ profileSkillsDir: skillsDir });
    const skillManager = new SkillManager({ profileSkillsDir: skillsDir });
    await skillManager.create(
      'deploy-notes',
      '---\nname: deploy-notes\ndescription: Use when deploying to 10.100.0.10.\n---\n\n# Deploy\nStep 1: build.\n',
    );

    const parentMessages: ModelMessage[] = [
      { role: 'user', content: 'Always deploy with --frozen-lockfile on 10.100.0.10.' },
      { role: 'assistant', content: 'Got it, deployed cleanly.' },
    ];
    const snapshotBefore = JSON.stringify(parentMessages);

    const transport = new FakeModelTransport([
      // Call 1: model tries a forbidden Bash call, a destructive memory remove, an unread skill patch, AND a valid memory add.
      {
        toolCalls: [
          { id: 't-bash', name: 'Bash', input: { command: 'rm -rf /tmp/nope' } },
          {
            id: 't-mem-rm',
            name: 'memory',
            input: { target: 'memory', operations: [{ action: 'remove', old_text: '10.100.0.10' }] },
          },
          {
            id: 't-mem-add',
            name: 'memory',
            input: {
              target: 'memory',
              operations: [{ action: 'add', content: 'Deploy uses --frozen-lockfile.' }],
            },
          },
          {
            id: 't-patch-unread',
            name: 'skill_manage',
            input: {
              operations: [
                {
                  action: 'patch',
                  name: 'deploy-notes',
                  old_string: 'Step 1: build.',
                  new_string: 'Step 1: check.',
                },
              ],
            },
          },
        ],
        usage: {
          inputTokens: 200,
          uncachedInputTokens: 50,
          cacheReadTokens: 150,
          outputTokens: 40,
          costUsd: 0.002,
        },
      },
      // Call 2: model loads deploy-notes via skill_view first.
      {
        toolCalls: [{ id: 't-view', name: 'skill_view', input: { name: 'deploy-notes' } }],
        usage: {
          inputTokens: 260,
          uncachedInputTokens: 60,
          cacheReadTokens: 200,
          outputTokens: 20,
          costUsd: 0.001,
        },
      },
      // Call 3: now patches deploy-notes (succeeds!) and attempts delete (refused!).
      {
        toolCalls: [
          {
            id: 't-patch-read',
            name: 'skill_manage',
            input: {
              operations: [
                {
                  action: 'patch',
                  name: 'deploy-notes',
                  old_string: 'Step 1: build.',
                  new_string: 'Step 1: run pnpm install --frozen-lockfile and build.',
                },
              ],
            },
          },
          {
            id: 't-del',
            name: 'skill_manage',
            input: { operations: [{ action: 'delete', name: 'deploy-notes' }] },
          },
        ],
        usage: {
          inputTokens: 300,
          uncachedInputTokens: 50,
          cacheReadTokens: 250,
          outputTokens: 30,
          costUsd: 0.001,
        },
      },
      // Call 4: done.
      {
        text: 'Saved memory and updated deploy-notes.',
        usage: {
          inputTokens: 320,
          uncachedInputTokens: 20,
          cacheReadTokens: 300,
          outputTokens: 15,
          costUsd: 0.001,
        },
      },
    ]);

    const outcome = await runPostTurnReview({
      sessionId: 'digger:sess-1',
      dispatchId: 'disp-1',
      transport,
      model: 'claude-sonnet-4-5',
      messages: parentMessages,
      systemPrompt: 'You are Dusty.',
      reviewMemory: true,
      reviewSkills: true,
      memoryStore,
      skillCatalog,
      skillManager,
    });

    expect(outcome.status).toBe('completed');
    expect(outcome.modelCalls).toBe(4);
    expect(outcome.resultKind).toBe('skill+memory');
    expect(outcome.usage).toMatchObject({
      inputTokens: 1080,
      outputTokens: 105,
      cacheReadTokens: 900,
    });

    // Only review tools were advertised to the model.
    const advertisedNames = (transport.requests[0]?.request.tools ?? []).map((t) => t.name).sort();
    expect(advertisedNames).toEqual(['memory', 'skill_manage', 'skill_view', 'skills_list']);

    // Check tool results fed back to call 2 verified denials.
    const call2Msgs = transport.requests[1]?.request.messages ?? [];
    const toolResById = new Map(call2Msgs.filter((m) => m.role === 'tool').map((m) => [m.toolCallId, m]));
    expect(toolResById.get('t-bash')?.isError).toBe(true);
    expect(String(toolResById.get('t-bash')?.content)).toContain('denied non-whitelisted tool: Bash');
    expect(toolResById.get('t-mem-rm')?.isError).toBe(true);
    expect(String(toolResById.get('t-mem-rm')?.content)).toContain('may not delete memory');
    expect(toolResById.get('t-mem-add')?.isError).toBeUndefined();
    expect(toolResById.get('t-patch-unread')?.isError).toBe(true);
    expect(String(toolResById.get('t-patch-unread')?.content)).toContain('_read_before_write_required');

    // Memory kept the existing entry and added the new one.
    expect(memoryStore.entriesFor('memory')).toEqual([
      'Existing server note on 10.100.0.10',
      'Deploy uses --frozen-lockfile.',
    ]);

    // Skill was updated and NOT deleted.
    const skillDisk = await readFile(join(skillsDir, 'deploy-notes', 'SKILL.md'), 'utf8');
    expect(skillDisk).toContain('--frozen-lockfile');

    // Parent messages array was never mutated.
    expect(JSON.stringify(parentMessages)).toBe(snapshotBefore);
  });

  it('enforces maxIterations and maxInputTokens budgets and still reports accumulated usage', async () => {
    const profileDir = await makeTempProfile();
    const memoryStore = new MemoryStore({ profileDir });
    await memoryStore.loadFromDisk();

    // Iteration cap test: model keeps calling memory -> stops at maxIterations=2.
    const iterTransport = new FakeModelTransport([
      {
        toolCalls: [
          {
            id: 'c1',
            name: 'memory',
            input: { target: 'memory', operations: [{ action: 'add', content: 'A' }] },
          },
        ],
        usage: { inputTokens: 100, uncachedInputTokens: 100, outputTokens: 10 },
      },
      {
        toolCalls: [
          {
            id: 'c2',
            name: 'memory',
            input: { target: 'memory', operations: [{ action: 'add', content: 'B' }] },
          },
        ],
        usage: { inputTokens: 120, uncachedInputTokens: 120, outputTokens: 10 },
      },
      { text: 'Should not reach call 3' },
    ]);
    const iterOutcome = await runPostTurnReview({
      sessionId: 'digger:iter-cap',
      transport: iterTransport,
      model: 'claude-sonnet-4-5',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
      reviewMemory: true,
      reviewSkills: false,
      memoryStore,
      maxIterations: 2,
    });
    expect(iterOutcome.status).toBe('max_iterations');
    expect(iterOutcome.modelCalls).toBe(2);
    expect(iterOutcome.usage?.inputTokens).toBe(220);

    // Input-token budget cap test: call 1 exceeds maxInputTokens=150 -> stops before call 2.
    const budgetTransport = new FakeModelTransport([
      {
        toolCalls: [
          {
            id: 'b1',
            name: 'memory',
            input: { target: 'memory', operations: [{ action: 'add', content: 'C' }] },
          },
        ],
        usage: { inputTokens: 180, uncachedInputTokens: 180, outputTokens: 12 },
      },
      { text: 'Should not reach call 2' },
    ]);
    const budgetOutcome = await runPostTurnReview({
      sessionId: 'digger:token-cap',
      transport: budgetTransport,
      model: 'claude-sonnet-4-5',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
      reviewMemory: true,
      reviewSkills: false,
      memoryStore,
      maxInputTokens: 150,
    });
    expect(budgetOutcome.status).toBe('budget_exhausted');
    expect(budgetOutcome.modelCalls).toBe(1);
    expect(budgetOutcome.usage?.inputTokens).toBe(180);
  });

  it('denies non-review tools even when preserveCacheTools advertises parent tools for prompt-cache parity', async () => {
    const profileDir = await makeTempProfile();
    const memoryStore = new MemoryStore({ profileDir });
    await memoryStore.loadFromDisk();

    const transport = new FakeModelTransport([
      {
        toolCalls: [{ id: 'x1', name: 'mcp__whombat__post_message', input: { text: 'spam' } }],
        usage: { inputTokens: 50, uncachedInputTokens: 10, cacheReadTokens: 40, outputTokens: 10 },
      },
      {
        text: 'Nothing to save.',
        usage: { inputTokens: 60, uncachedInputTokens: 10, cacheReadTokens: 50, outputTokens: 5 },
      },
    ]);

    const outcome = await runPostTurnReview({
      sessionId: 'digger:cache-parity',
      transport,
      model: 'claude-sonnet-4-5',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'ok' },
      ],
      advertisedTools: [
        { name: 'Bash', description: 'Run shell', inputSchema: { type: 'object' } },
        { name: 'mcp__whombat__post_message', description: 'Post', inputSchema: { type: 'object' } },
        { name: 'memory', description: 'Memory', inputSchema: { type: 'object' } },
      ],
      preserveCacheTools: true,
      reviewMemory: true,
      reviewSkills: false,
      memoryStore,
    });

    expect(outcome.status).toBe('completed');
    // Wire carried parent tools for cache parity...
    expect((transport.requests[0]?.request.tools ?? []).map((t) => t.name)).toContain('Bash');
    // ...while dispatch refused the non-review tool.
    const call2Msgs = transport.requests[1]?.request.messages ?? [];
    const denied = call2Msgs.find((m) => m.role === 'tool' && m.toolCallId === 'x1');
    expect(denied?.role).toBe('tool');
    if (denied?.role === 'tool') {
      expect(denied.isError).toBe(true);
      expect(String(denied.content)).toContain('denied non-whitelisted tool');
    }
  });

  it('closes a model stream that ended in an error, so its slot is given back', async () => {
    const memoryStore = new MemoryStore({ profileDir: await makeTempProfile() });
    await memoryStore.loadFromDisk();
    let released = 0;
    const transport: ModelTransport = {
      name: 'slot-holding',
      async *stream() {
        try {
          // Like the Claude client: the slot is given back only in the stream's own finally.
          yield {
            type: 'error',
            error: { message: 'Upstream overloaded', code: 'overloaded', retryable: false },
          };
        } finally {
          released += 1;
        }
      },
    };

    const outcome = await runPostTurnReview({
      sessionId: 'digger:failed-call',
      transport,
      model: 'claude-sonnet-4-5',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'ok' },
      ],
      reviewMemory: true,
      reviewSkills: false,
      memoryStore,
    });

    expect(outcome.status).toBe('error');
    await vi.waitFor(() => expect(released).toBe(1));
  });
});

describe('review keeps the prompt cache and sizes its budget from the model', () => {
  const parentTools = [
    { name: 'Read', description: 'Read a file.', inputSchema: { type: 'object' } },
    { name: 'memory', description: 'Memory', inputSchema: { type: 'object' } },
    { name: 'skills_list', description: 'List skills', inputSchema: { type: 'object' } },
    { name: 'skill_view', description: 'View a skill', inputSchema: { type: 'object' } },
    { name: 'skill_manage', description: 'Manage skills', inputSchema: { type: 'object' } },
  ];

  it('shows the model the parent turn’s own tools by default and still refuses the rest', async () => {
    const profileDir = await makeTempProfile();
    const memoryStore = new MemoryStore({ profileDir });
    await memoryStore.loadFromDisk();
    const transport = new FakeModelTransport([
      { toolCalls: [{ id: 'r1', name: 'Read', input: { file_path: 'notes.md' } }] },
      { text: 'Nothing to save.' },
    ]);
    const outcome = await runPostTurnReview({
      sessionId: 'digger:cache-default',
      transport,
      model: 'sonnet',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'ok' },
      ],
      systemPrompt: 'You are Dusty.',
      advertisedTools: parentTools,
      reviewMemory: true,
      reviewSkills: false,
      memoryStore,
    });
    expect(outcome.status).toBe('completed');
    expect(transport.requests[0]?.request.tools).toEqual(parentTools);
    expect(transport.requests[0]?.request.system).toBe('You are Dusty.');
    const denied = (transport.requests[1]?.request.messages ?? []).find(
      (m) => m.role === 'tool' && m.toolCallId === 'r1',
    );
    expect(denied?.role === 'tool' && denied.isError).toBe(true);
  });

  it('falls back to its own tools when asked to, or when the parent lacks one of them', async () => {
    const profileDir = await makeTempProfile();
    const memoryStore = new MemoryStore({ profileDir });
    await memoryStore.loadFromDisk();
    const base = {
      model: 'sonnet',
      messages: [{ role: 'user' as const, content: 'hi' }],
      reviewMemory: true,
      reviewSkills: false,
      memoryStore,
    };

    const optedOut = new FakeModelTransport([{ text: 'Nothing to save.' }]);
    await runPostTurnReview({
      ...base,
      sessionId: 'digger:opt-out',
      transport: optedOut,
      advertisedTools: parentTools,
      preserveCacheTools: false,
    });
    expect((optedOut.requests[0]?.request.tools ?? []).map((t) => t.name)).toEqual(['memory']);

    const noMemoryInParent = new FakeModelTransport([{ text: 'Nothing to save.' }]);
    await runPostTurnReview({
      ...base,
      sessionId: 'digger:no-memory',
      transport: noMemoryInParent,
      advertisedTools: parentTools.filter((t) => t.name !== 'memory'),
    });
    expect((noMemoryInParent.requests[0]?.request.tools ?? []).map((t) => t.name)).toEqual(['memory']);
  });

  it('takes 75% of a known model’s window (at most 600k) and stays at 120k for unknown models', () => {
    expect(resolveReviewInputTokenBudget({ model: 'sonnet' })).toBe(600_000);
    expect(resolveReviewInputTokenBudget({ model: 'claude-haiku-4-5-20251001' })).toBe(150_000);
    // The plan's default opens a 200k window on Claude Code, and its `[1m]` form an unknown one.
    expect(resolveReviewInputTokenBudget({ model: 'default' })).toBe(150_000);
    expect(resolveReviewInputTokenBudget({ model: 'default[1m]' })).toBe(120_000);
    expect(resolveReviewInputTokenBudget({ model: 'gpt-5.5' })).toBe(120_000);
    expect(resolveReviewInputTokenBudget({ model: 'sonnet', contextWindow: 200_000 })).toBe(150_000);
    expect(resolveReviewInputTokenBudget({ model: 'sonnet', maxInputTokens: 0 })).toBeNull();
  });

  it('has room on a long chat to list, read and save a skill', async () => {
    const profileDir = await makeTempProfile();
    const skillsDir = join(profileDir, 'skills');
    const skillCatalog = new SkillCatalog({ profileSkillsDir: skillsDir });
    const skillManager = new SkillManager({ profileSkillsDir: skillsDir });
    await skillManager.create(
      'deploy-notes',
      '---\nname: deploy-notes\ndescription: Use when deploying.\n---\n\n# Deploy\nStep 1: build.\n',
    );
    const longChatCall = {
      inputTokens: 150_000,
      uncachedInputTokens: 2_000,
      cacheReadTokens: 148_000,
      outputTokens: 20,
    };
    const transport = new FakeModelTransport([
      { toolCalls: [{ id: 'l1', name: 'skills_list', input: {} }], usage: longChatCall },
      { toolCalls: [{ id: 'v1', name: 'skill_view', input: { name: 'deploy-notes' } }], usage: longChatCall },
      {
        toolCalls: [
          {
            id: 'm1',
            name: 'skill_manage',
            input: {
              operations: [
                {
                  action: 'patch',
                  name: 'deploy-notes',
                  old_string: 'Step 1: build.',
                  new_string: 'Step 1: test.',
                },
              ],
            },
          },
        ],
        usage: longChatCall,
      },
      { text: 'Updated deploy-notes.', usage: longChatCall },
    ]);
    const outcome = await runPostTurnReview({
      sessionId: 'digger:long-chat',
      transport,
      model: 'sonnet',
      messages: [
        { role: 'user', content: 'Deploy it, and test before building from now on.' },
        { role: 'assistant', content: 'Done.' },
      ],
      reviewMemory: false,
      reviewSkills: true,
      skillCatalog,
      skillManager,
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.resultKind).toBe('skill');
    expect(await readFile(join(skillsDir, 'deploy-notes', 'SKILL.md'), 'utf8')).toContain('Step 1: test.');
  });
});

describe('review tools read like the chat’s', () => {
  it('fills the chat’s session id into a skill the review loads', async () => {
    const profileDir = await makeTempProfile();
    const skillsDir = join(profileDir, 'skills');
    const skillCatalog = new SkillCatalog({ profileSkillsDir: skillsDir });
    const skillManager = new SkillManager({ profileSkillsDir: skillsDir });
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the skill's own token, not a template
    const sessionToken = '${HERMES_SESSION_ID}';
    await skillManager.create(
      'session-notes',
      `---\nname: session-notes\ndescription: Use when saving notes.\n---\n\n# Notes\nSave to notes/${sessionToken}.md\n`,
    );
    const transport = new FakeModelTransport([
      { toolCalls: [{ id: 'v1', name: 'skill_view', input: { name: 'session-notes' } }] },
      { text: 'Nothing to save.' },
    ]);
    const outcome = await runPostTurnReview({
      sessionId: 'digger:chat-42',
      transport,
      model: 'sonnet',
      messages: [
        { role: 'user', content: 'Save notes for this chat.' },
        { role: 'assistant', content: 'Done.' },
      ],
      reviewMemory: false,
      reviewSkills: true,
      skillCatalog,
      skillManager,
    });
    expect(outcome.status).toBe('completed');
    const viewed = transport.requests[1]?.request.messages.find(
      (m) => m.role === 'tool' && m.toolCallId === 'v1',
    );
    expect(String(viewed?.content)).toContain('notes/digger:chat-42.md');
    expect(String(viewed?.content)).not.toContain('HERMES_SESSION_ID');
  });
});

describe('createPostTurnReviewer lifecycle: non-blocking answer, no session overlap, engine stop, and usage reporting', () => {
  it('never delays the answered event of a real runDiggerLoop turn, writes/cleans markers, and reports usage', async () => {
    const profileDir = await makeTempProfile();
    const sessionStore = new SessionStore(profileDir);
    const writeStore = new WriteRecordStore(profileDir);
    const memoryStore = new MemoryStore({ profileDir });
    await memoryStore.loadFromDisk();

    const reviewStarted = createDeferred<void>();
    const releaseReview = createDeferred<void>();
    const usageReports: ReviewUsageReport[] = [];

    const reviewer = createPostTurnReviewer({
      profileDir,
      memoryNudgeInterval: 1,
      skillNudgeInterval: 0,
      onUsage: (report) => {
        usageReports.push(report);
      },
    });

    const turnTransport = new FakeModelTransport([
      {
        text: 'Here is your answer.',
        usage: { inputTokens: 100, uncachedInputTokens: 100, outputTokens: 20 },
      },
    ]);
    const reviewTransport = new FakeModelTransport([
      {
        waitFor: async () => {
          reviewStarted.resolve();
          await releaseReview.promise;
        },
        toolCalls: [
          {
            id: 'r1',
            name: 'memory',
            input: {
              target: 'user',
              operations: [{ action: 'add', content: 'User prefers concise replies.' }],
            },
          },
        ],
        usage: {
          inputTokens: 150,
          uncachedInputTokens: 30,
          cacheReadTokens: 120,
          outputTokens: 25,
          costUsd: 0.001,
        },
      },
      {
        text: 'Saved preference.',
        usage: {
          inputTokens: 190,
          uncachedInputTokens: 20,
          cacheReadTokens: 170,
          outputTokens: 10,
          costUsd: 0.0005,
        },
      },
    ]);

    const events: LoopTurnEvent[] = [];
    const turnResult = await runDiggerLoop({
      transport: turnTransport,
      sessionStore,
      writeStore,
      dispatchId: 'disp-turn-1',
      model: 'claude-sonnet-4-5',
      prompt: 'Remember I always prefer concise replies.',
      emit: (ev) => {
        events.push(ev);
      },
    });

    // Turn finished and emitted `answered`.
    expect(turnResult.status).toBe('done');
    expect(events.map((e) => e.type)).toContain('answered');
    const session = await sessionStore.resume(turnResult.sessionId as string);
    expect(session).not.toBeNull();
    if (!session) throw new Error('expected session to exist');

    // Integration invokes the reviewer function right after `answered`.
    const scheduled = reviewer({
      turnResult,
      dispatchId: 'disp-turn-1',
      transport: reviewTransport,
      model: 'claude-sonnet-4-5',
      messages: session.messages,
      memoryStore,
    });

    // Returned synchronously while review is STILL running — never delayed the answer!
    expect(scheduled.scheduled).toBe(true);
    expect(reviewer.activeCount).toBe(1);

    // Marker file was written synchronously before `reviewer(...)` returned.
    const markersDuring = await readdir(join(profileDir, REVIEW_MARKER_DIR));
    expect(markersDuring.length).toBe(1);

    // Wait until the review model call is actually in flight, confirm it hasn't completed yet, then release.
    await reviewStarted.promise;
    expect(usageReports.length).toBe(0);
    releaseReview.resolve();

    const outcome = await scheduled.done;
    expect(outcome?.status).toBe('completed');
    expect(outcome?.resultKind).toBe('memory');
    expect(memoryStore.entriesFor('user')).toContain('User prefers concise replies.');
    expect(reviewer.activeCount).toBe(0);

    // Marker was cleaned up on completion.
    const markersAfter = await readdir(join(profileDir, REVIEW_MARKER_DIR));
    expect(markersAfter.length).toBe(0);

    // Usage was reported.
    expect(usageReports).toHaveLength(1);
    expect(usageReports[0]).toMatchObject({
      sessionId: turnResult.sessionId,
      dispatchId: 'disp-turn-1',
      modelCalls: 2,
      resultKind: 'memory',
      usage: { inputTokens: 340, outputTokens: 35, cacheReadTokens: 290 },
    });

    // Parent session file on disk was NEVER modified by the review.
    const reloaded = await sessionStore.resume(turnResult.sessionId as string);
    expect(reloaded?.messages.length).toBe(session.messages.length);
  });

  it('never overlaps another turn of the same session while leaving other sessions reviews running', async () => {
    const profileDir = await makeTempProfile();
    const memoryStore = new MemoryStore({ profileDir });
    await memoryStore.loadFromDisk();

    const reviewer = createPostTurnReviewer({
      profileDir,
      memoryNudgeInterval: 1,
      skillNudgeInterval: 0,
      cancelGraceMs: 2_000,
    });

    const sessAStarted = createDeferred<void>();
    const sessBStarted = createDeferred<void>();
    const sessBRelease = createDeferred<void>();

    const transportA = new FakeModelTransport([
      {
        waitFor: async (signal) => {
          sessAStarted.resolve();
          await new Promise<void>((resolve) => {
            if (signal?.aborted) return resolve();
            signal?.addEventListener('abort', () => resolve(), { once: true });
          });
        },
        text: 'Should be cancelled before finishing',
      },
    ]);

    const transportB = new FakeModelTransport([
      {
        waitFor: async () => {
          sessBStarted.resolve();
          await sessBRelease.promise;
        },
        text: 'Session B review finished.',
      },
    ]);

    const msgs: ModelMessage[] = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ];

    const schedA = reviewer({
      turnResult: { status: 'done', sessionId: 'digger:sess-A', finalText: 'hi', modelCalls: 1 },
      dispatchId: 'disp-A1',
      transport: transportA,
      model: 'claude-sonnet-4-5',
      messages: msgs,
      memoryStore,
    });
    const schedB = reviewer({
      turnResult: { status: 'done', sessionId: 'digger:sess-B', finalText: 'hi', modelCalls: 1 },
      dispatchId: 'disp-B1',
      transport: transportB,
      model: 'claude-sonnet-4-5',
      messages: msgs,
      memoryStore,
    });

    await Promise.all([sessAStarted.promise, sessBStarted.promise]);
    expect(reviewer.activeCount).toBe(2);

    // Duplicate review on session A while one is running is refused.
    const dupA = reviewer({
      turnResult: { status: 'done', sessionId: 'digger:sess-A', finalText: 'hi', modelCalls: 1 },
      transport: transportA,
      model: 'claude-sonnet-4-5',
      messages: msgs,
      memoryStore,
    });
    expect(dupA.scheduled).toBe(false);
    expect(dupA.reason).toBe('review_already_running');

    // A new turn starts on session A -> cancels session A's review BEFORE turn 2 runs, leaves session B alive!
    await reviewer.beginTurn('digger:sess-A', 'disp-A2');
    const outcomeA = await schedA.done;
    expect(outcomeA?.status).toBe('cancelled');
    expect(reviewer.isReviewRunning('digger:sess-A')).toBe(false);
    expect(reviewer.isReviewRunning('digger:sess-B')).toBe(true);

    // While turn disp-A2 is live on session A, a late review for another dispatch is refused (`session_busy`).
    const lateA = reviewer({
      turnResult: { status: 'done', sessionId: 'digger:sess-A', finalText: 'late', modelCalls: 1 },
      dispatchId: 'disp-A-stale',
      transport: transportA,
      model: 'claude-sonnet-4-5',
      messages: msgs,
      memoryStore,
    });
    expect(lateA.scheduled).toBe(false);
    expect(lateA.reason).toBe('session_busy');

    // Release session B -> finishes cleanly.
    sessBRelease.resolve();
    const outcomeB = await schedB.done;
    expect(outcomeB?.status).toBe('completed');
    expect(reviewer.activeCount).toBe(0);
  });

  it('stops all running reviews cleanly on engine stop and honours policy review=false and forgetSession', async () => {
    const profileDir = await makeTempProfile();
    const memoryStore = new MemoryStore({ profileDir });
    await memoryStore.loadFromDisk();

    const engineController = new AbortController();
    const usageReports: ReviewUsageReport[] = [];
    const reviewer = createPostTurnReviewer({
      profileDir,
      memoryNudgeInterval: 1,
      skillNudgeInterval: 0,
      signal: engineController.signal,
      onUsage: (r) => {
        usageReports.push(r);
      },
    });

    const msgs: ModelMessage[] = [
      { role: 'user', content: 'test' },
      { role: 'assistant', content: 'ok' },
    ];

    // Policy with `review: false` (e.g. capped turn / Looks ahead) suppresses review completely.
    const noReviewPolicy = parseToolPolicy({
      default: 'block',
      review: false,
      rules: [{ tools: ['memory'], action: 'allow' }],
    });
    const skippedPolicy = reviewer({
      turnResult: { status: 'done', sessionId: 'digger:capped', finalText: 'ok', modelCalls: 1 },
      transport: new FakeModelTransport([{ text: 'never called' }]),
      model: 'claude-sonnet-4-5',
      messages: msgs,
      memoryStore,
      policy: noReviewPolicy,
    });
    expect(skippedPolicy.scheduled).toBe(false);
    expect(skippedPolicy.reason).toBe('policy_off');

    // Start two in-flight reviews: forget one, then stop the engine to cancel the other.
    const started1 = createDeferred<void>();
    const started2 = createDeferred<void>();
    const waitingTransport = (started: Deferred<void>) =>
      new FakeModelTransport([
        {
          waitFor: async (signal) => {
            started.resolve();
            await new Promise<void>((resolve) => {
              if (signal?.aborted) return resolve();
              signal?.addEventListener('abort', () => resolve(), { once: true });
            });
          },
          text: 'cancelled',
        },
      ]);

    const r1 = reviewer({
      turnResult: { status: 'done', sessionId: 'digger:forget-me', finalText: 'ok', modelCalls: 1 },
      transport: waitingTransport(started1),
      model: 'claude-sonnet-4-5',
      messages: msgs,
      memoryStore,
    });
    const r2 = reviewer({
      turnResult: { status: 'done', sessionId: 'digger:shutdown-me', finalText: 'ok', modelCalls: 1 },
      transport: waitingTransport(started2),
      model: 'claude-sonnet-4-5',
      messages: msgs,
      memoryStore,
    });

    await Promise.all([started1.promise, started2.promise]);
    expect(reviewer.activeCount).toBe(2);

    // Forget session 1 -> cancels immediately and drops its counters.
    await reviewer.forgetSession('digger:forget-me');
    expect((await r1.done)?.status).toBe('cancelled');
    expect(reviewer.activeCount).toBe(1);

    // Aborting engine signal stops remaining reviews and cleans up all markers.
    engineController.abort('shutdown');
    await reviewer.stop();
    expect((await r2.done)?.status).toBe('cancelled');
    expect(reviewer.activeCount).toBe(0);
    expect(reviewer.stopped).toBe(true);
    expect(await readdir(join(profileDir, REVIEW_MARKER_DIR))).toEqual([]);

    // No new review can be scheduled after stop.
    const afterStop = reviewer({
      turnResult: { status: 'done', sessionId: 'digger:late', finalText: 'ok', modelCalls: 1 },
      transport: new FakeModelTransport([{ text: 'never' }]),
      model: 'claude-sonnet-4-5',
      messages: msgs,
      memoryStore,
    });
    expect(afterStop.scheduled).toBe(false);
    expect(afterStop.reason).toBe('engine_stopped');
    expect(usageReports).toHaveLength(0);
  });
});
