/** Real owner and non-owner dispatches against the same saved connection and maintenance preferences. */
import { InfrastructureView, MCP_TOOLS } from '@whombat/core';
import { expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import { rootAnswer } from '../managed/root-socket';
import { IDS } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { addPersonalAgent } from '../test/personal';
import { agentTokenFor, sessionFor } from '../test/tokens';

const t = useTestServer({ seed: true, listen: true });

it('shares the owner’s map with their private assistant only and keeps settings out of it', async () => {
  const { agentId, dmId } = await addPersonalAgent(t.services, t.burrowId, IDS.mara);
  const label = 'Studio lighting';
  const id = await insertConnection(t.services, {
    burrowId: t.burrowId,
    catalogId: 'homeassistant',
    label,
    handle: 'studio',
    fields: { url: 'http://127.0.0.1:9' },
    secret: 'studio-private-setting',
  });
  const result = await t.api.inject({
    method: 'GET',
    url: '/api/v1/burrows/burrow-hq/infrastructure',
    headers: { cookie: (await sessionFor(t.services, IDS.mara)).cookie },
  });
  expect(result.statusCode).toBe(200);
  const view = InfrastructureView.parse(result.json());
  const target = `connection:${id}`;
  expect(view.nodes.find((n) => n.id === target)).toMatchObject({ name: label });
  expect(view.risks).toBeDefined();
  expect(view.gaps).toBeDefined();
  expect(result.body).not.toContain('studio-private-setting');
  expect(result.body).not.toContain('127.0.0.1');
  const member = await addTestMember(t, 'Noor', 'work', IDS.mara);
  const hidden = await t.api.inject({
    method: 'GET',
    url: '/api/v1/burrows/burrow-hq/infrastructure',
    headers: { cookie: (await sessionFor(t.services, member)).cookie },
  });
  expect(hidden.statusCode).toBe(403);
  expect(hidden.body).not.toContain(label);
  for (const [conversation, outside] of [
    [dmId, false],
    [IDS.billing, false],
    [dmId, true],
  ] as const) {
    const { token } = await agentTokenFor(t.services, t.burrowId, agentId, conversation, {
      trigger: 'dm',
      ...(outside ? { onBehalfOfAccountId: null } : {}),
    });
    const client = await mcpClient(t.baseUrl, token);
    try {
      const allowed = conversation === dmId && !outside;
      const name = 'infrastructure_map';
      expect((await client.client.listTools()).tools.some((tool) => tool.name === name)).toBe(allowed);
      const answer = await client.call(name, { thing: label });
      expect(answer.isError).toBe(!allowed);
      if (allowed)
        expect(MCP_TOOLS.infrastructure_map.output.parse(answer.body)).toMatchObject({
          status: 'ok',
          selection: 'one',
          target,
          changeWindow: view.changeWindow,
        });
    } finally {
      await client.close();
    }
  }
  const diagnostic = await rootAnswer(t.services, 'GET', '/infrastructure', null);
  expect(diagnostic.status).toBe(200);
  expect(diagnostic.body).toMatchObject({
    gaps: { byReason: expect.any(Object), items: expect.any(Number), unscoped: expect.any(Number) },
    risks: { ranked: expect.any(Number), mostServices: expect.any(Number) },
    sharedProblems: 0,
  });
  expect(JSON.stringify(diagnostic.body)).not.toContain(label);
  expect(JSON.stringify(diagnostic.body)).not.toContain(id);
  expect((await rootAnswer(t.services, 'POST', '/infrastructure', {})).status).toBe(405);
});
