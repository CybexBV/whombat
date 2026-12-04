import { HOUSE_ROOM_SCREENS_MINOR } from '@whombat/protocol/session';
import { FIXTURE_ROOM_SCREEN_STATE } from '@whombat/screen';
import { describe, expect, it, vi } from 'vitest';
import { sessionOps } from './managed-ops';
import {
  ROOM_SCREEN_CALENDAR_REFRESH_MS,
  ROOM_SCREEN_CAMERA_LINK_RENEW_MS,
  RoomScreenController,
} from './room-screen';
import type {
  ApplianceSession,
  ConnectionState,
  OperationResponse,
  ResourceRef,
  ResourceStream,
  SessionEvent,
  SessionNotice,
  SubscriptionHandlers,
} from './types';

interface TestHarness {
  session: ApplianceSession;
  invocations: Array<{ op: string; input: unknown }>;
  topics: string[][];
  subClosed: number;
  setState(next: ConnectionState): void;
  emitNotice(notice: SessionNotice): void;
  emitEvent(event: SessionEvent): void;
  emitSnapshotRequired(topics: string[]): void;
}

function makeOpenState(): ConnectionState {
  return {
    status: 'open',
    info: {
      protocol: { major: 1, minor: HOUSE_ROOM_SCREENS_MINOR },
      capabilities: ['events', 'stream.export'],
      appliance: { id: '12D3KooWExample', name: 'Maple Box' },
      account: null,
      endpointId: 'ep_room01',
      authzGeneration: 1,
      clearCache: false,
      channel: 'app',
      direct: null,
      edition: 'commercial',
      screenKind: 'room',
    },
  };
}

function createHarness(
  onInvoke: (op: string, input: unknown) => Promise<OperationResponse> | OperationResponse,
  onOpenResource?: (ref: ResourceRef) => Promise<ResourceStream>,
): TestHarness {
  let state: ConnectionState = makeOpenState();
  const stateListeners = new Set<(s: ConnectionState) => void>();
  const noticeListeners = new Set<(n: SessionNotice) => void>();
  const invocations: Array<{ op: string; input: unknown }> = [];
  const topics: string[][] = [];
  let activeHandlers: SubscriptionHandlers | null = null;
  let subClosed = 0;

  const session: ApplianceSession = {
    state: () => state,
    onState(fn) {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    onNotice(fn) {
      noticeListeners.add(fn);
      return () => noticeListeners.delete(fn);
    },
    connect: vi.fn(),
    reconnectNow: vi.fn(),
    close: vi.fn(),
    supports: () => true,
    call: vi.fn(),
    async invoke(op, input) {
      invocations.push({ op, input });
      return onInvoke(op, input);
    },
    status: vi.fn(),
    subscribe(t, handlers) {
      topics.push([...t]);
      activeHandlers = handlers;
      return {
        setTopics(next) {
          topics.push([...next]);
        },
        close() {
          subClosed += 1;
          if (activeHandlers === handlers) activeHandlers = null;
        },
      };
    },
    async openResource(ref) {
      if (!onOpenResource) throw new Error('openResource not mocked');
      return onOpenResource(ref);
    },
    upload: vi.fn(),
    openCollab: () => null,
    openConsole: () => null,
  };

  return {
    session,
    invocations,
    topics,
    get subClosed() {
      return subClosed;
    },
    setState(next) {
      state = next;
      for (const fn of stateListeners) fn(next);
    },
    emitNotice(notice) {
      for (const fn of noticeListeners) fn(notice);
    },
    emitEvent(ev) {
      activeHandlers?.onEvent(ev);
    },
    emitSnapshotRequired(t) {
      activeHandlers?.onSnapshotRequired({ topics: t, reason: 'gap' });
    },
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe('RoomScreenController & room-screen sessionOps', () => {
  it('loads screen.house.state, subscribes to house:<burrowId>, merges live updates, and reloads on seq gap / reset / reconnect', async () => {
    let stateReply = structuredClone(FIXTURE_ROOM_SCREEN_STATE);
    const h = createHarness((op, input) => {
      if (op === 'screen.house.state') {
        return { status: 200, body: stateReply, requestId: 'req_state' };
      }
      if (op === 'screen.house.act') {
        return {
          status: 200,
          body: { outcome: 'done', actionIds: ['hac_01'], errorCode: null, detail: null },
          requestId: 'req_act',
        };
      }
      throw new Error(`unexpected op ${op}: ${JSON.stringify(input)}`);
    });

    const controller = new RoomScreenController(h.session, { size: { width: 1280, height: 800 } });
    await flushMicrotasks();

    expect(controller.snapshot().status).toBe('ready');
    expect(controller.snapshot().state?.screen.name).toBe('Kitchen tablet');
    expect(h.invocations[0]).toEqual({
      op: 'screen.house.state',
      input: { size: { width: 1280, height: 800 } },
    });
    expect(h.topics).toEqual([[`house:${FIXTURE_ROOM_SCREEN_STATE.burrowId}`]]);

    // 1. Live `house.update` merges updated blind state without triggering a reload.
    const loadsBefore = h.invocations.filter((i) => i.op === 'screen.house.state').length;
    const fixtureRoom = FIXTURE_ROOM_SCREEN_STATE.room;
    const blindSource = FIXTURE_ROOM_SCREEN_STATE.devices[2];
    if (!fixtureRoom || !blindSource) throw new Error('fixture missing room or blind');
    const updatedBlind = structuredClone(blindSource);
    const updatedBlindCap = updatedBlind.capabilities[0];
    if (!updatedBlindCap) throw new Error('fixture missing blind cap');
    updatedBlindCap.state.coverState = 'closed';
    updatedBlindCap.state.position = 0;

    h.emitEvent({
      topic: `house:${FIXTURE_ROOM_SCREEN_STATE.burrowId}`,
      at: '2026-10-21T19:51:00.000Z',
      cursor: null,
      event: {
        type: 'house.update',
        houseId: FIXTURE_ROOM_SCREEN_STATE.houseId,
        serverStartId: FIXTURE_ROOM_SCREEN_STATE.serverStartId,
        seq: 1,
        revision: FIXTURE_ROOM_SCREEN_STATE.revision,
        liveVersion: FIXTURE_ROOM_SCREEN_STATE.liveVersion + 1,
        watchedRoom: {
          room: fixtureRoom,
          devices: [updatedBlind],
        },
      },
    });
    expect(controller.snapshot().state?.devices[2]?.capabilities[0]?.state.coverState).toBe('closed');
    expect(h.invocations.filter((i) => i.op === 'screen.house.state').length).toBe(loadsBefore);

    // 2. Sequence gap (seq 1 -> seq 4) triggers reload.
    stateReply = { ...stateReply, liveVersion: stateReply.liveVersion + 5 };
    h.emitEvent({
      topic: `house:${FIXTURE_ROOM_SCREEN_STATE.burrowId}`,
      at: '2026-10-21T19:51:10.000Z',
      cursor: null,
      event: {
        type: 'house.update',
        houseId: FIXTURE_ROOM_SCREEN_STATE.houseId,
        serverStartId: FIXTURE_ROOM_SCREEN_STATE.serverStartId,
        seq: 4,
        revision: FIXTURE_ROOM_SCREEN_STATE.revision,
        liveVersion: FIXTURE_ROOM_SCREEN_STATE.liveVersion + 4,
      },
    });
    await flushMicrotasks();
    expect(h.invocations.filter((i) => i.op === 'screen.house.state').length).toBe(loadsBefore + 1);

    // 3. `house.reset` triggers reload (e.g., room renamed).
    stateReply = {
      ...stateReply,
      revision: stateReply.revision + 1,
      screen: { ...stateReply.screen, roomName: 'Back Kitchen' },
    };
    h.emitEvent({
      topic: `house:${FIXTURE_ROOM_SCREEN_STATE.burrowId}`,
      at: '2026-10-21T19:52:00.000Z',
      cursor: null,
      event: { type: 'house.reset', houseId: FIXTURE_ROOM_SCREEN_STATE.houseId },
    });
    await flushMicrotasks();
    expect(controller.snapshot().state?.screen.roomName).toBe('Back Kitchen');

    // 4. `act` sends `screen.house.act`.
    const res = await controller.act({
      kind: 'capability',
      deviceId: 'hdv_klight01',
      capabilityId: 'hcp_klight01',
      action: { kind: 'toggle' },
    });
    expect(res).toEqual({ outcome: 'done', actionIds: ['hac_01'], errorCode: null, detail: null });

    // 5. Reconnect transitions through `reconnecting` and reloads on `open`.
    const loadsBeforeReconnect = h.invocations.filter((i) => i.op === 'screen.house.state').length;
    h.setState({ status: 'reconnecting', attempt: 1, reason: 'lost', retryAt: Date.now() + 1000 });
    expect(controller.snapshot().status).toBe('reconnecting');
    expect(controller.snapshot().state).not.toBeNull();
    h.setState(makeOpenState());
    await flushMicrotasks();
    expect(controller.snapshot().status).toBe('ready');
    expect(h.invocations.filter((i) => i.op === 'screen.house.state').length).toBe(loadsBeforeReconnect + 1);

    // 6. Endpoint revocation wipes state and tears down subscription immediately.
    h.emitNotice({ kind: 'revoked', scope: 'endpoint' });
    expect(controller.snapshot()).toEqual({ status: 'revoked', state: null, error: null });
    expect(h.subClosed).toBeGreaterThanOrEqual(1);

    controller.close();
  });

  it('loads camera stills inline and falls back to export stream on use_export_stream', async () => {
    const encoded = new TextEncoder().encode(JSON.stringify({ type: 'image/png', data: 'iVBORw0KGgo=' }));
    const h = createHarness(
      (op) => {
        if (op === 'screen.house.state') {
          return { status: 200, body: FIXTURE_ROOM_SCREEN_STATE, requestId: 'req_state' };
        }
        if (op === 'screen.house.image') {
          return {
            status: 413,
            body: {
              error: {
                code: 'too_large',
                message: 'Image exceeds message limit.',
                details: { code: 'use_export_stream' },
              },
            },
            requestId: 'req_img',
          };
        }
        throw new Error(`unexpected ${op}`);
      },
      async (ref) => {
        const cam = FIXTURE_ROOM_SCREEN_STATE.camera;
        expect(ref).toEqual({
          kind: 'export',
          op: 'screen.house.image',
          input: {
            deviceId: cam?.deviceId,
            ref: cam?.imageRef,
          },
        });
        return {
          meta: { contentType: 'application/json', size: encoded.byteLength, name: null, sha256: null },
          chunks: (async function* () {
            yield encoded;
          })(),
          cancel: () => undefined,
          summary: () => ({ size: encoded.byteLength, sha256: 'abc' }),
        };
      },
    );

    const controller = new RoomScreenController(h.session);
    await flushMicrotasks();
    const img = await controller.loadCameraImage();
    expect(img).toEqual({ type: 'image/png', data: 'iVBORw0KGgo=' });
    controller.close();
  });

  it('reads the room again for a new picture link when the box refuses the old one, and tries once more', async () => {
    let states = 0;
    const images: string[] = [];
    const h = createHarness((op, input) => {
      if (op === 'screen.house.state') {
        states += 1;
        const state = structuredClone(FIXTURE_ROOM_SCREEN_STATE);
        if (state.camera) state.camera.imageRef = `${'r'.repeat(16)}${states}.${'s'.repeat(16)}`;
        return { status: 200, body: state, requestId: `req_state_${states}` };
      }
      if (op === 'screen.house.image') {
        const ref = (input as { ref: string }).ref;
        images.push(ref);
        if (ref.includes('r1.')) {
          return {
            status: 404,
            body: { error: { code: 'not_found', message: 'Picture not found.' } },
            requestId: 'req_img_old',
          };
        }
        return { status: 200, body: { type: 'image/png', data: 'iVBORw0KGgo=' }, requestId: 'req_img' };
      }
      throw new Error(`unexpected ${op}`);
    });
    const controller = new RoomScreenController(h.session);
    await flushMicrotasks();
    expect(await controller.loadCameraImage()).toEqual({ type: 'image/png', data: 'iVBORw0KGgo=' });
    expect(states).toBe(2);
    expect(images).toHaveLength(2);
    expect(images[1]).toContain('r2.');
    controller.close();
  });

  it('renews the picture link on a screen that stays connected, before the box’s day-long link runs out', async () => {
    let now = 1_000_000;
    let states = 0;
    const h = createHarness((op) => {
      if (op === 'screen.house.state') {
        states += 1;
        return { status: 200, body: FIXTURE_ROOM_SCREEN_STATE, requestId: `req_state_${states}` };
      }
      if (op === 'screen.house.image') {
        return { status: 200, body: { type: 'image/png', data: 'iVBORw0KGgo=' }, requestId: 'req_img' };
      }
      throw new Error(`unexpected ${op}`);
    });
    const controller = new RoomScreenController(h.session, { now: () => now });
    await flushMicrotasks();
    expect(states).toBe(1);
    await controller.loadCameraImage();
    expect(states).toBe(1);
    now += ROOM_SCREEN_CAMERA_LINK_RENEW_MS;
    await controller.loadCameraImage();
    expect(states).toBe(2);
    controller.close();
  });

  it('reads the room again every few minutes while it shows a calendar, and stops once closed', async () => {
    vi.useFakeTimers();
    try {
      let states = 0;
      const h = createHarness((op) => {
        if (op !== 'screen.house.state') throw new Error(`unexpected ${op}`);
        states += 1;
        return { status: 200, body: FIXTURE_ROOM_SCREEN_STATE, requestId: `req_state_${states}` };
      });
      const controller = new RoomScreenController(h.session);
      await vi.advanceTimersByTimeAsync(0);
      expect(states).toBe(1);
      await vi.advanceTimersByTimeAsync(ROOM_SCREEN_CALENDAR_REFRESH_MS);
      expect(states).toBe(2);
      controller.close();
      await vi.advanceTimersByTimeAsync(ROOM_SCREEN_CALENDAR_REFRESH_MS * 2);
      expect(states).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a door command with the screen’s own confirmation', async () => {
    const h = createHarness((op) => {
      if (op === 'screen.house.state') {
        return { status: 200, body: FIXTURE_ROOM_SCREEN_STATE, requestId: 'req_state' };
      }
      if (op === 'screen.house.door') {
        return { status: 200, body: { outcome: 'done', actionIds: ['hac_1'] }, requestId: 'req_door' };
      }
      throw new Error(`unexpected ${op}`);
    });
    const controller = new RoomScreenController(h.session);
    await flushMicrotasks();
    await expect(
      controller.door({
        deviceId: 'hdv_gate01',
        capabilityId: 'hcp_gate01',
        command: 'open',
        confirmed: true,
      }),
    ).resolves.toMatchObject({ outcome: 'done' });
    expect(h.invocations.find((i) => i.op === 'screen.house.door')?.input).toMatchObject({
      deviceId: 'hdv_gate01',
      command: 'open',
      confirmed: true,
    });
    controller.close();
  });

  it('validates owner management sessionOps for house.roomScreens.*', async () => {
    const sampleScreen = {
      id: 'hrs_kitchen01',
      houseId: 'hse_example01',
      roomId: 'hrm_kitchen01',
      roomName: 'Kitchen',
      name: 'Kitchen tablet',
      device: 'iPad',
      cameraDeviceId: null,
      cameraName: null,
      size: { width: 1024, height: 768 },
      online: true,
      lastSeenAt: '2026-10-21T19:50:00.000Z',
      createdAt: '2026-10-21T18:00:00.000Z',
    };

    const h = createHarness((op) => {
      if (op === 'house.roomScreens.list') {
        return {
          status: 200,
          body: { screens: [sampleScreen], canAdd: true, cameras: [] },
          requestId: 'req_1',
        };
      }
      if (op === 'house.roomScreens.add' || op === 'house.roomScreens.update') {
        return { status: 200, body: sampleScreen, requestId: 'req_2' };
      }
      if (op === 'house.roomScreens.remove') {
        return { status: 200, body: { ok: true }, requestId: 'req_3' };
      }
      throw new Error(`unexpected ${op}`);
    });

    const list = await sessionOps.houseRoomScreensList(h.session);
    expect(list.screens).toHaveLength(1);
    expect(list.canAdd).toBe(true);

    const added = await sessionOps.houseRoomScreensAdd(h.session, {
      code: 'ABCDEF',
      name: 'Kitchen tablet',
      roomId: 'hrm_kitchen01',
    });
    expect(added.id).toBe('hrs_kitchen01');

    const updated = await sessionOps.houseRoomScreensUpdate(h.session, {
      screenId: 'hrs_kitchen01',
      name: 'Wall tablet',
      cameraDeviceId: null,
    });
    expect(updated.id).toBe('hrs_kitchen01');

    const removed = await sessionOps.houseRoomScreensRemove(h.session, 'hrs_kitchen01');
    expect(removed).toEqual({ ok: true });
  });
});
