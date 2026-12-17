/** Needs Postgres for the enrolled owner, pairing stamp and signed history of a ticket refused at redemption. */
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConnectionWriteResponse, ThingPage } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { changes, events } from '../db/schema/index';
import { TEST_WAYS } from '../managed/testing';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { closeLinkGatewayBrowser, linkGatewayBrowserBusy, linkGatewayBrowserTarget } from './browser';
import { exampleStatus, startFakeLinkGateway } from './testing';

const dir = mkdtempSync(join(tmpdir(), 'px-'));
const control = join(dir, 'control.sock');
const m = useManagedRuntime({ seed: true, env: { WHOMBAT_LINK_GATEWAY_SOCKET: control } });

it('keeps the signed request private and spends the ticket if texting begins before redemption', async ({
  onTestFinished,
}) => {
  const { services } = m.t;
  const gateway = await startFakeLinkGateway(control);
  onTestFinished(() => gateway.close());
  m.runtime.trust.ways = () => TEST_WAYS;
  const owner = await m.client(await m.enroll(IDS.mara));
  const burrow = 'burrow-hq';
  const secret = '35'.repeat(16);
  gateway.pixelCode = secret;
  const added = await owner.request('connections.create', {
    params: { burrow },
    body: { catalogId: 'link_gateway', secret },
  });
  if (added.t !== 'result') throw new Error('Could not pair');
  const { connection } = ConnectionWriteResponse.parse(added.output);
  const params = { burrow, thing: `connection:${connection.id}` };
  gateway.adb = { enabled: true, state: 'ready', session: 'closed', remaining_s: 0 };
  const page = await owner.request('things.page', { params, query: {} });
  if (page.t !== 'result') throw new Error('Could not read the page');
  const { pixel } = ThingPage.parse(page.output);
  if (!pixel?.manage) throw new Error('Missing owner controls');
  const token = '42'.repeat(32);
  const target = linkGatewayBrowserTarget(token);
  const body = { action: 'adb_browser', target, pixelPairing: pixel.pairing };
  const press = () => owner.request('things.action', { params, body });

  const privateData = 'private-file.txt';
  gateway.raw.status = { status: 200, body: JSON.stringify({ unexpected: privateData }) };
  const rejected = await press();
  expect(rejected).toMatchObject({ t: 'error', code: 'conflict' });
  expect(gateway.calls.some((c) => c.op === 'adb')).toBe(false);

  const socket = createServer((peer) => peer.write(Buffer.from(`\x01${privateData}`)));
  onTestFinished(() => {
    closeLinkGatewayBrowser(services);
    socket.close();
  });
  socket.listen(join(dir, 'browser.sock'));
  await once(socket, 'listening');
  gateway.raw = {
    adb: {
      status: 200,
      body: JSON.stringify({ adb: { ...gateway.adb, session: 'waiting', remaining_s: 10 } }),
    },
  };
  const accepted = await press();
  expect(accepted).toMatchObject({ t: 'result', output: { changeId: expect.any(String) } });

  const status = exampleStatus();
  if (!status.phone.report) throw new Error('Missing report');
  status.phone.report.link.line = 'texting';
  status.adb = { ...gateway.adb, session: 'connected', remaining_s: 300 };
  gateway.raw.status = { status: 200, body: JSON.stringify(status) };
  const spec = { kind: 'console' as const, burrow, sessionId: `pixel-${target}`, token };
  const { answer, stream } = await owner.open(spec);
  expect(answer).toMatchObject({ t: 'error', code: 'stream_refused' });
  expect(owner.streamData.get(stream) ?? []).toHaveLength(0);
  expect(linkGatewayBrowserBusy(services)).toBe(false);
  gateway.raw = {};
  expect((await owner.open(spec)).answer).toMatchObject({ t: 'error', code: 'stream_refused' });

  const history = await services.db.select().from(changes).where(eq(changes.subjectId, connection.id));
  const audit = await services.db.select().from(events).where(eq(events.type, 'thing.action'));
  expect(history.filter((c) => c.kind === 'thing.adb_browser')).toHaveLength(1);
  expect(audit.filter((e) => e.payload.connectionId === connection.id).map((e) => e.payload)).toEqual([
    { connectionId: connection.id, action: 'adb_browser' },
  ]);
  const recorded = JSON.stringify({ rejected, accepted, answer, history, audit });
  for (const value of [privateData, secret, token, target, pixel.pairing])
    expect(recorded).not.toContain(value);
});
