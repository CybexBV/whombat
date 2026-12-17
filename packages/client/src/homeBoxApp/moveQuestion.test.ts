import { DEFAULT_PREFERENCES, Message } from '@whombat/core';
import type { DashboardPage, MigrationStatus, MoveInRow } from '@whombat/home-api/v2';
import { MOVE_IN_EXAMPLES, MOVE_IN_ROWS } from '@whombat/home-api/v2/examples';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplianceSession } from '../session/types';
import { createFakeHomeApp } from './fake';
import { homeDestinations } from './homeQuestion';
import { homeIdentity } from './homeSnapshot';
import {
  moveAskShown,
  moveGapRows,
  moveLayoutFacts,
  moveQuestionText,
  moveRowChoice,
  moveRowFacts,
  moveScreenshotFit,
  moveScreenshotName,
  moveScreenshotProblem,
  moveStatusFacts,
} from './moveQuestion';
import { askMoveFromHome, MovePictureUnsent } from './moveQuestionSend';

const at = '2026-12-16T09:30:00.000Z';
const owner = 'prn_mara';
const agent = 'prn_dusty';
const room = 'cnv_chat';
const status = MOVE_IN_EXAMPLES.status.output as unknown as MigrationStatus;
const rows = MOVE_IN_ROWS as unknown as Record<keyof typeof MOVE_IN_ROWS, MoveInRow>;
/** What never leaves the device: names, rooms, keys, Home ids, the discovered device, who switched compatibility. */
const PRIVATE =
  /Bedside|Bedroom|Garden gate|Attic|Kitchen|Mara|mk_|bedroom-bedside|hue:|kitchen-ceiling|garage-climate/i;

const layout = {
  madeBy: 'bring_in' as const,
  missing: 2,
  notCopied: [
    { what: 'custom:mushroom-card', why: 'custom_card' },
    { what: 'sensor.secret_meter', why: 'no_home_value' },
    { what: 'custom:bubble', why: 'custom_card' },
  ] as const,
  pages: [
    {
      key: 'hall',
      title: 'Hall tablet',
      icon: 'home',
      accent: 'blue',
      room: 'hall',
      bar: true,
      sections: [
        { kind: 'note', title: 'Family notes', text: 'Alarm code is in the drawer' },
        { kind: 'lights', title: 'Downstairs', lights: ['hall-ceiling.on', 'hall-lamp.on'] },
        { kind: 'people', title: 'Who’s home' },
      ],
    },
  ] as unknown as DashboardPage[],
};

function chatBox() {
  const auth = {
    channel: 'app',
    account: { id: 'acc_mara' },
    appliance: { id: 'appliance' },
    endpointId: 'ep_browser',
    authzGeneration: 1,
  };
  const membership = {
    burrowId: 'bur_home',
    burrowSlug: 'home',
    burrowName: 'Home',
    role: 'owner',
    principalId: owner,
  };
  const chat = {
    id: room,
    title: 'Dusty',
    default: true,
    homeAssistantId: agent,
    room: 'chat',
    unread: 0,
    lastAt: null,
  };
  const attachment = {
    id: 'att_shot',
    name: 'old-dashboard.jpg',
    contentType: 'image/jpeg',
    size: 1200,
    url: '/files/att_shot',
    kind: 'image',
    width: 800,
    height: 600,
  };
  const message = (over: Partial<Record<string, unknown>>) =>
    Message.parse({
      id: 'msg_root',
      text: '',
      conversationId: room,
      authorId: owner,
      createdAt: at,
      editedAt: null,
      mentions: [],
      attachments: [],
      reactions: [],
      threadRootId: null,
      replyCount: 0,
      lastReplyAt: null,
      threadParticipantIds: [],
      clientId: null,
      card: null,
      ...over,
    });
  const failUpload = { now: false, reply: false, missing: false };
  const call = vi.fn(async (ep: { id: string }, input: { body: Record<string, unknown> }) => {
    switch (ep.id) {
      case 'me.get':
        return {
          status: 200,
          body: {
            account: { id: 'acc_mara', email: 'mara@example.com', name: 'Mara', title: '', createdAt: at },
            preferences: DEFAULT_PREFERENCES,
            memberships: [membership],
          },
        };
      case 'chats.list':
        return { status: 200, body: { chats: [chat] } };
      case 'uploads.create':
        return {
          status: 201,
          body: {
            attachment: { ...attachment, kind: 'file' },
            uploadUrl: '/uploads/att_shot',
            method: 'PUT',
            headers: {},
            maxBytes: 10_000_000,
          },
        };
      case 'uploads.discard':
        return { status: 200, body: { ok: true } };
      case 'chats.start': {
        const q = input.body.homeQuestion as { topic: string };
        return {
          status: 201,
          body: {
            message: message({
              text: input.body.text,
              card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral', homeQuestion: q.topic },
            }),
            conversation: {
              id: room,
              burrowId: 'bur_home',
              kind: 'dm',
              slug: 'chat',
              title: 'Chat',
              topic: '',
              actions: [],
              prNumber: null,
              repoId: null,
              createdAt: at,
              lastMessageAt: null,
            },
          },
        };
      }
      case 'messages.send':
        if (failUpload.reply) throw new Error('lost');
        return {
          status: 201,
          body: {
            message: message({
              id: 'msg_shot',
              text: input.body.text,
              threadRootId: input.body.threadRootId,
              attachments: failUpload.missing ? [] : [attachment],
            }),
            dispatches: [],
          },
        };
      default:
        throw new Error(ep.id);
    }
  });
  const upload = vi.fn(async () => {
    if (failUpload.now) throw new Error('lost');
    return { attachment };
  });
  const session = {
    state: () => ({ status: 'open', info: auth }),
    call,
    upload,
  } as unknown as ApplianceSession;
  return {
    session,
    call,
    upload,
    failUpload,
    source: { session, owner: true, name: 'My box', device: 'device' },
  };
}

async function setup() {
  const app = createFakeHomeApp({ health: 'fine' });
  const api = app.session;
  const before = api.state();
  const way = (await api.call('me', {})).ways.find((w) => w.thisOne);
  if (before.state !== 'open' || !way) throw new Error('test app');
  const state: typeof before = { ...before, route: 'own_link', way: way.way };
  vi.spyOn(api, 'state').mockImplementation(() => state);
  const peer = chatBox();
  const [destination] = await homeDestinations([peer.source]);
  if (!destination) throw new Error('no destination');
  const share = {
    connection: app.connection,
    who: homeIdentity(api),
    destination,
    topic: 'gap' as const,
    question: 'Why can’t Home control this yet?',
    snapshot: {
      status: moveStatusFacts(status),
      row: moveRowFacts(rows.connected, true),
    },
    made: Date.now(),
  };
  return { ...peer, share };
}
const ids = (call: ReturnType<typeof chatBox>['call']) => call.mock.calls.map(([ep]) => ep.id);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a question about the move', () => {
  it('shares counts and Home’s own reasons, never names, rooms, keys or ids', () => {
    const facts = moveStatusFacts(status);
    expect(facts).toContain('151');
    expect(facts).toContain('33');
    expect(facts).not.toMatch(PRIVATE);
    for (const row of Object.values(rows)) {
      const text = moveRowFacts(row, true);
      expect(text, row.key).not.toMatch(PRIVATE);
    }
    const lamp = moveRowFacts(rows.connected, true);
    expect(lamp).toContain('40 %');
    expect(moveRowFacts(rows.connected, false)).not.toContain('40 %');
    // The picker, on this device only, may name it.
    expect(moveRowChoice(rows.connected).name).toContain('Bedside lamp');
    expect(moveRowChoice(rows.connected).id).toBe(rows.connected.key);
  });

  it('describes a dashboard by its shape alone', () => {
    const text = moveLayoutFacts(layout, 'nl');
    expect(text).toMatch(/\b1\b/);
    expect(text).toContain('2');
    expect(text).not.toMatch(/Hall|Family|Alarm|drawer|Downstairs|mushroom|secret|bubble|hall-/i);
  });

  it('builds the message only from a safe question and the facts its topic needs', () => {
    const snapshot = { status: moveStatusFacts(status), layout: moveLayoutFacts(layout) };
    expect(moveQuestionText('needs', 'What next?', snapshot, false)).toContain('151');
    expect(moveQuestionText('gap', 'Why?', snapshot, false)).toBeNull();
    expect(moveQuestionText('dashboard', 'password abc', snapshot, false)).toBeNull();
    const withPicture = moveQuestionText('dashboard', 'More familiar?', snapshot, true) ?? '';
    const without = moveQuestionText('dashboard', 'More familiar?', snapshot, false) ?? '';
    expect(withPicture.length).toBeGreaterThan(without.length);
    expect(moveQuestionText('needs', 'What next?', { status: snapshot.status }, false)).not.toContain(
      snapshot.layout,
    );
  });

  it('offers the question only to owners and admins of a Home box that says where the move stands', () => {
    expect(moveAskShown({ major: 2, minor: 22 }, 'owner')).toBe(true);
    expect(moveAskShown({ major: 2, minor: 22 }, 'admin')).toBe(true);
    expect(moveAskShown({ major: 2, minor: 22 }, 'member')).toBe(false);
    expect(moveAskShown({ major: 2, minor: 21 }, 'owner')).toBe(false);
  });

  it('takes only small PNG or JPEG screenshots, under a name of its own', () => {
    expect(moveScreenshotProblem({ type: 'image/jpeg', size: 200_000 })).toBeNull();
    expect(moveScreenshotProblem({ type: 'image/png', size: 200_000 })).toBeNull();
    expect(moveScreenshotProblem({ type: 'image/heic', size: 200_000 })).toBe('type');
    expect(moveScreenshotProblem({ type: 'image/png', size: 9_000_000 })).toBe('big');
    expect(moveScreenshotProblem({ type: 'image/png', size: 0 })).toBe('big');
    expect(moveScreenshotName({ type: 'image/png' })).toBe('old-dashboard.png');
    expect(moveScreenshotFit(4096, 1024)).toEqual({ width: 2048, height: 512 });
    expect(moveScreenshotFit(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it('reads the things that aren’t Home’s own a page at a time, by state', async () => {
    const { session } = createFakeHomeApp();
    const pages: Record<string, MoveInRow[][]> = {
      attention: [[rows.attention]],
      read_only: [[rows.readOnlySafety], [rows.readOnlySensor]],
      connected: [[rows.connected]],
    };
    const asked: unknown[] = [];
    vi.spyOn(session, 'call').mockImplementation((async (name: string, input: Record<string, unknown>) => {
      if (name !== 'migration.status') throw new Error(name);
      asked.push(input);
      const list = pages[input.state as string] ?? [];
      const index = input.after ? 1 : 0;
      return { ...status, rows: list[index] ?? [], next: index + 1 < list.length ? 'p2' : null };
    }) as never);
    const list = await moveGapRows(session);
    expect(list.map((r) => r.state)).toEqual(['attention', 'read_only', 'read_only', 'connected']);
    expect(asked).toHaveLength(4);
  });

  it('reads the selected thing directly beyond the first hundred results', async () => {
    const { session } = createFakeHomeApp();
    const read = vi.spyOn(session, 'call').mockResolvedValue({ ...status, rows: [rows.connected] } as never);
    expect(await moveGapRows(session, rows.connected.key)).toEqual([rows.connected]);
    expect(read).toHaveBeenCalledWith('migration.status', { key: rows.connected.key, limit: 1 });
    expect(await moveGapRows(session, rows.attention.key)).toEqual([]);
  });

  it('stops if a page of things repeats', async () => {
    const { session } = createFakeHomeApp();
    const read = vi
      .spyOn(session, 'call')
      .mockResolvedValue({ ...status, rows: [rows.attention], next: 'again' } as never);
    await expect(moveGapRows(session)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('discards a reserved picture if the person left while the question was being posted', async () => {
    const { share, call } = await setup();
    const screenshot = {
      type: 'image/jpeg',
      size: 1200,
      preview: 'blob:local',
      read: async (_offset: number, length: number) => new Uint8Array(length),
    };
    const result = await askMoveFromHome({ ...share, screenshot }, () => !ids(call).includes('chats.start'));
    expect(result).toEqual({ root: 'msg_root', picture: 'failed' });
    expect(ids(call)).toContain('uploads.discard');
    expect(ids(call)).not.toContain('messages.send');
  });

  it.each(['missing', 'reply'] as const)(
    'discards the screenshot reservation on a failed reply and keeps the accepted question (%s)',
    async (failure) => {
      const { share, call, failUpload } = await setup();
      failUpload[failure] = true;
      const screenshot = {
        type: 'image/jpeg',
        size: 1200,
        preview: 'blob:local',
        read: async (_offset: number, length: number) => new Uint8Array(length),
      };
      expect(await askMoveFromHome({ ...share, screenshot }, () => true)).toEqual({
        root: 'msg_root',
        picture: 'failed',
      });
      expect(ids(call).slice(-2)).toEqual(['messages.send', 'uploads.discard']);
      expect(ids(call).filter((id) => id === 'chats.start')).toHaveLength(1);
    },
  );

  it('sends one advice-only thread with the reviewed text, and the screenshot as the person’s reply in it', async () => {
    const { share, call, upload } = await setup();
    const shot = {
      type: 'image/jpeg',
      size: 1200,
      preview: 'blob:local',
      read: async (_offset: number, length: number) => new Uint8Array(length),
    };
    const result = await askMoveFromHome({ ...share, screenshot: shot }, () => true);
    expect(result).toEqual({ root: 'msg_root', picture: 'sent' });
    expect(upload).toHaveBeenCalledTimes(1);
    const order = ids(call).filter((id) => ['uploads.create', 'chats.start', 'messages.send'].includes(id));
    expect(order).toEqual(['uploads.create', 'chats.start', 'messages.send']);
    const reserve = call.mock.calls.find(([ep]) => ep.id === 'uploads.create')?.[1].body;
    expect(reserve).toMatchObject({ conversationId: room, name: 'old-dashboard.jpg' });
    const start = call.mock.calls.find(([ep]) => ep.id === 'chats.start')?.[1].body;
    expect(start?.homeQuestion).toEqual({ topic: 'device', chat: room, assistant: agent });
    expect(String(start?.text)).not.toMatch(PRIVATE);
    const reply = call.mock.calls.find(([ep]) => ep.id === 'messages.send')?.[1].body;
    expect(reply).toMatchObject({ threadRootId: 'msg_root', attachmentIds: ['att_shot'] });
  });

  it('posts nothing when the screenshot can’t go up, and nothing once the review is too old', async () => {
    const { share, call, failUpload } = await setup();
    failUpload.now = true;
    const shot = {
      type: 'image/jpeg',
      size: 1200,
      preview: 'blob:local',
      read: async (_offset: number, length: number) => new Uint8Array(length),
    };
    await expect(askMoveFromHome({ ...share, screenshot: shot }, () => true)).rejects.toBeInstanceOf(
      MovePictureUnsent,
    );
    expect(ids(call)).not.toContain('chats.start');
    // The reservation it made is removed again.
    expect(ids(call)).toContain('uploads.discard');
    await expect(askMoveFromHome({ ...share, made: Date.now() - 11 * 60_000 }, () => true)).rejects.toThrow();
    await expect(askMoveFromHome(share, () => false)).rejects.toThrow();
    expect(ids(call)).not.toContain('chats.start');
    const sent = await askMoveFromHome(share, () => true);
    expect(sent.picture).toBeNull();
    expect(ids(call)).not.toContain('messages.send');
  });
});
