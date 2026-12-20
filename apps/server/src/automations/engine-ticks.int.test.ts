/**
 * The automations engine without a 1-second loop (docs/decisions/server-efficiency.md SV-03): a burrow is scanned only
 * while a live automation reads events (no cursor, no lock otherwise), publishing one starts at the latest event (no
 * history replays, also while the cursor waits for another automation), and a started engine passes when something may
 * have brought work — a nudge, a commit while it has work — and otherwise on its safety tick.
 */
import type { AutomationDefinitionInput } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { sendMessage } from '../commands/messages';
import { runInCommandScope } from '../commit/scope';
import { automationCursors, automationVersions, events } from '../db/schema/index';
import { IDS, useAutomationWorld } from '../test/automations';
import { publishAutomationDraft, saveAutomationDraft, setAutomationEnabled } from './commands';
import { AutomationEngine } from './engine';
import { loadAutomationRow } from './store';
import { settleUntilQuiet } from './testing/settle';

const w = useAutomationWorld();
settleUntilQuiet(w);

const def = (extra: Partial<AutomationDefinitionInput>) =>
  ({
    version: 1,
    conversationId: IDS.incidents,
    triggers: [{ kind: 'manual' }],
    steps: [{ id: 'note', kind: 'post_message', text: 'Tick.' }],
    ...extra,
  }) as AutomationDefinitionInput;

const cursor = async () =>
  (await w.services.db.select().from(automationCursors).where(eq(automationCursors.burrowId, w.burrowId)))[0]
    ?.seq ?? null;
const head = async () =>
  Math.max(
    0,
    ...(
      await w.services.db.select({ seq: events.seq }).from(events).where(eq(events.burrowId, w.burrowId))
    ).map((e) => e.seq),
  );

describe('scanning only what reads events (SV-03)', () => {
  it('leaves a burrow alone while its automations don’t read events, and never replays history after', async () => {
    await w.publish(def({}), { name: 'By hand' });
    const started = await cursor();
    expect(started).not.toBeNull();
    await w.ok(IDS.mara, sendMessage, {
      conversationId: IDS.incidents,
      text: 'watch-word before anyone listens',
    });
    await w.settle();
    // Nothing reads events: the cursor waited.
    expect(await cursor()).toBe(started);

    const watcher = await w.publish(
      def({
        triggers: [{ kind: 'message_posted', conversationId: IDS.incidents, contains: ['watch-word'] }],
      }),
      { name: 'Watcher' },
    );
    // Published: the cursor is at the latest event before the publish's own, so the message before it starts nothing.
    expect(await cursor()).toBe((await head()) - 1);
    await w.settle();
    expect(await w.runs(watcher)).toEqual([]);
    await w.ok(IDS.mara, sendMessage, { conversationId: IDS.incidents, text: 'watch-word now' });
    await w.settle();
    expect(await w.runs(watcher)).toHaveLength(1);

    // Switched off and on again with nobody else listening: what was said meanwhile starts nothing either.
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: watcher, enabled: false });
    await w.ok(IDS.mara, sendMessage, { conversationId: IDS.incidents, text: 'watch-word while off' });
    await w.settle();
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: watcher, enabled: true });
    expect(await cursor()).toBe((await head()) - 1);
    await w.settle();
    expect(await w.runs(watcher)).toHaveLength(1);

    // This is the only listener. Turning it on again must leave its own unread messages in reach.
    const unread = await w.ok(IDS.mara, sendMessage, {
      conversationId: IDS.incidents,
      text: 'watch-word again',
    });
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: watcher, enabled: true });
    await w.settle();
    expect((await w.runs(watcher)).map((r) => r.trigger.messageId)).toContain(unread.id);
  });

  it('starts each automation from when it began listening, while another keeps the cursor behind', async () => {
    const listener = (word: string, text = 'Tick.') =>
      def({
        triggers: [{ kind: 'message_posted', conversationId: IDS.incidents, contains: [word] }],
        steps: [{ id: 'note', kind: 'post_message', text }],
      });
    const post = async (text: string) =>
      (await w.ok(IDS.mara, sendMessage, { conversationId: IDS.incidents, text })).id;
    const toggle = (automationId: string, enabled: boolean) =>
      w.ok(IDS.mara, setAutomationEnabled, { automationId, enabled });
    const runs = async (id: string) => (await w.runs(id)).map((r) => r.trigger.messageId);
    // Everything at one instant: only the order of the events tells them apart.
    const first = await w.publish(listener('beacon'), { name: 'First' });
    await post('beacon and lantern before the second listens');
    const second = await w.publish(listener('lantern'), { name: 'Second' });
    await w.settle();
    expect(await runs(first)).toHaveLength(1);
    expect(await runs(second)).toEqual([]);

    // Switched off and on again before the first has read what was said meanwhile: still nothing for the second.
    await toggle(second, false);
    await post('beacon and lantern while the second is off');
    await toggle(second, true);
    await w.settle();
    expect(await runs(first)).toHaveLength(2);
    expect(await runs(second)).toEqual([]);

    // Switched on again by someone who didn't publish it (published again as theirs): the same.
    await toggle(second, false);
    await post('beacon and lantern while off again');
    await w.services.db
      .update(automationVersions)
      .set({ publishedById: IDS.dusty })
      .where(eq(automationVersions.automationId, second));
    await toggle(second, true);
    await w.settle();
    expect((await loadAutomationRow(w.services.db, w.burrowId, second)).currentVersion).toBe(2);
    expect(await runs(first)).toHaveLength(3);
    expect(await runs(second)).toEqual([]);

    // What came while it listened still counts after an edit of its words and a switch on while it is on.
    const meanwhile = await post('lantern while the second listens');
    await w.ok(IDS.mara, saveAutomationDraft, {
      automationId: second,
      definition: JSON.parse(JSON.stringify(listener('lantern', 'Tock.'))),
    });
    await w.ok(IDS.mara, publishAutomationDraft, {
      automationId: second,
      enable: true,
      definitionHash: await w.draftHash(second),
    });
    await toggle(second, true);
    await w.settle();
    expect(await runs(second)).toEqual([meanwhile]);

    // Another word is another listening: what was said before it starts nothing, what comes after does.
    await post('lighthouse before the change');
    await w.ok(IDS.mara, saveAutomationDraft, {
      automationId: second,
      definition: JSON.parse(JSON.stringify(listener('lighthouse'))),
    });
    await w.ok(IDS.mara, publishAutomationDraft, {
      automationId: second,
      enable: true,
      definitionHash: await w.draftHash(second),
    });
    const after = await post('lighthouse after the change');
    await w.settle();
    expect(await runs(second)).toEqual([meanwhile, after]);
    expect(await runs(first)).toHaveLength(3);
  });
});

describe('a started engine passes when work may have come (SV-03)', () => {
  it('kicked by commits while it has work, idle otherwise', async () => {
    const engine = new AutomationEngine(w.services, {
      tickMs: 60_000,
      idleTickMs: 60_000,
      kickMs: 20,
      lockCheckMs: 20,
      lockRetryMs: 30,
    });
    // The world's own engine was never started: this one takes the lock.
    const passes = vi.spyOn(engine, 'scanSchedules');
    try {
      engine.start();
      await expect.poll(() => engine.isActive, { timeout: 5_000 }).toBe(true);
      await expect.poll(() => passes.mock.calls.length, { timeout: 2_000 }).toBeGreaterThanOrEqual(1);
      // A watcher from the test above reads events: a message (a signed event) kicks a pass at once.
      const before = passes.mock.calls.length;
      await w.ok(IDS.mara, sendMessage, { conversationId: IDS.incidents, text: 'anything at all' });
      await expect.poll(() => passes.mock.calls.length, { timeout: 2_000 }).toBeGreaterThan(before);
      // Nothing more happens: no pass on its own until the safety tick.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const quiet = passes.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(passes.mock.calls.length).toBe(quiet);
      // A nudge (a publish, a decision) is a pass.
      engine.nudge();
      await expect.poll(() => passes.mock.calls.length, { timeout: 2_000 }).toBeGreaterThan(quiet);
    } finally {
      await engine.close();
    }
  });
});

describe('a nudge from inside a command (RN-S1)', () => {
  it('runs the pass outside the command’s scope, so a receipt settled meanwhile doesn’t roll its scan back', async () => {
    const watcher = await w.publish(
      def({
        triggers: [{ kind: 'message_posted', conversationId: IDS.incidents, contains: ['scoped-word'] }],
      }),
      { name: 'Scoped watcher' },
    );
    const engine = new AutomationEngine(w.services, {
      // Only the nudge passes: no safety tick and no kick from the message's own frame within the test.
      tickMs: 60_000,
      idleTickMs: 60_000,
      kickMs: 60_000,
      lockCheckMs: 20,
      lockRetryMs: 30,
    });
    try {
      engine.start();
      await expect.poll(() => engine.isActive, { timeout: 5_000 }).toBe(true);
      await engine.tick();
      await w.ok(IDS.mara, sendMessage, { conversationId: IDS.incidents, text: 'scoped-word, please' });
      // A command that is still running (its receipt was settled elsewhere: every commit in its scope rolls back)
      // nudges the engine from its `after` hook, as `runNow` and `approvals.decide` do.
      let finish = () => {};
      const held = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const command = runInCommandScope(
        {
          active: true,
          accepted: true,
          beforeCommit: async () => {
            throw new Error('the command receipt was settled elsewhere');
          },
          afterCommit: () => {},
        },
        async () => {
          engine.nudge();
          await held;
        },
      );
      // The pass its nudge started commits as the engine's own: the message starts its run.
      await expect.poll(async () => (await w.runs(watcher)).length, { timeout: 5_000 }).toBe(1);
      finish();
      await command;
    } finally {
      await engine.close();
    }
  });
});
