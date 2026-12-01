/**
 * A help desk automation's run waits while the release the box would go back to can't run it, through the run engine
 * itself (needs Postgres: the run is queued, claimed and started by the engine's own transactions).
 */
import type { UpdateFacts } from '@whombat/control-contracts/local';
import { type AutomationDefinitionInput, agentDefaultGrants } from '@whombat/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { addPersonalAgent, type PersonalSetup } from '../test/personal';
import { deleteAutomation, runAutomationNow } from './commands';
import { NewerAutomationsGate } from './release-gate';

const w = useAutomationWorld();
let chat: PersonalSetup;
let desk: string;

beforeAll(async () => {
  chat = await addPersonalAgent(w.services, w.burrowId, IDS.mara, { grants: agentDefaultGrants(IDS.dusty) });
  desk = await insertConnection(w.services, {
    catalogId: 'freshdesk',
    burrowId: w.burrowId,
    connectedById: IDS.mara,
    label: 'Acme Support',
    fields: { url: 'https://acme.freshdesk.com' },
    secret: 'test-key',
  });
});

describe('a help desk automation after a rollback', () => {
  it('keeps its run queued while only help desk automations wait, and runs it once they may', async () => {
    const definition = {
      version: 1,
      conversationId: chat.dmId,
      triggers: [{ kind: 'helpdesk', connectionId: desk, event: 'ticket_created' }],
      steps: [{ id: 'note', kind: 'post_message', text: 'A ticket came in.' }],
      limits: { runTimeoutMinutes: 60, maxConcurrentRuns: 2, maxRunsPerDay: 20 },
    } as AutomationDefinitionInput;
    const autoId = await w.publish(definition, { name: 'Tell about tickets' });
    const open = w.services.newerAutomations;
    try {
      const made = await w.ok(IDS.mara, runAutomationNow, { automationId: autoId, test: true });
      const runId = made.runId as string;
      // The box was updated from a release whose schema has everything but help desk automations.
      const update: UpdateFacts = {
        state: 'Healthy',
        current: 'rel-now',
        candidate: null,
        lastCheckedAt: null,
        deferredReason: null,
        failure: null,
        lastUpdate: { release: 'rel-now', from: 'rel-before', at: w.now().toISOString() },
      };
      const gate = new NewerAutomationsGate(
        { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: 'rel-now' },
        async () => true,
        async () => '0060_channel_notify',
      );
      gate.follow(() => update);
      const others = [gate.ready(), gate.findMyReady(), gate.thingsReady(), gate.directReady()];
      expect(await Promise.all(others)).toEqual([true, true, true, true]);
      expect(await gate.helpdeskReady()).toBe(false);
      w.services.newerAutomations = gate;
      await w.settle();
      expect((await w.run(runId)).status).toBe('queued');

      w.services.newerAutomations = open;
      await w.settle();
      expect((await w.run(runId)).status).not.toBe('queued');
    } finally {
      w.services.newerAutomations = open;
      await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
    }
  });
});
