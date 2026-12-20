/**
 * A message whose answer was lost on the way back stays on screen until its delivery is settled (pendingSends.ts): a
 * new question as its thread and a reply in its thread, with “Not confirmed yet” and Check again; the box's copy takes
 * its place once it shows; Send again goes only after a check found the box never got it, as the same request.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as client from '@whombat/client';
import { OutcomeUnknownError } from '@whombat/client';
import { queryKeys } from '@whombat/client/query';
import type { CommandStatus } from '@whombat/client/session';
import { burrow } from '@whombat/fixtures';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GENERAL_ID, SLOW_THREAD } from '../../app/channelsFixtures';
import { PVE_THREAD } from '../../app/chatChannelFixtures';
import { DEFAULT_CHAT_ID } from '../../app/oneFixtures';
import { Providers } from '../../app/providers';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { pendingQuestion, withPendingRows } from '../messaging/pendingSends';
import { InboxComposer } from './useInboxComposer';

pinMockDate();

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

/** Fixture services as a box's: sends are tracked by the command tracker. */
function onBox(options: Parameters<typeof fixtureServices>[0] = {}): AppServices {
  const s = fixtureServices(options);
  s.managed = { applianceId: 'wb-demo', applianceName: 'Test' } as NonNullable<AppServices['managed']>;
  return s;
}

/**
 * `messages.send` loses its answer until `deliver()`: with `stored` the box keeps the message first. Every send's
 * request (its input and id) is kept.
 */
function loseAnswers(s: AppServices, { stored }: { stored: boolean }) {
  const session = s.session;
  const call = session.call.bind(session);
  const sent: { input: unknown; requestId: string | undefined }[] = [];
  let lose = true;
  vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
    if (ep.id !== 'messages.send') return call(ep, input, options);
    sent.push({ input, requestId: options?.requestId });
    if (!lose) return call(ep, input, options);
    if (stored) await call(ep, input, options);
    throw new OutcomeUnknownError('messages.send', options?.requestId ?? '', { acknowledged: false });
  });
  return {
    sent,
    deliver: () => {
      lose = false;
    },
  };
}

/** The box answers Check again with `status`. */
function boxSays(s: AppServices, status: CommandStatus) {
  vi.spyOn(s.session, 'status').mockResolvedValue(status);
}

/** Types `words` in the box named `name` (inside `place`, the only box there) and presses Send. */
async function send(name: string, words: string, place: HTMLElement = document.body) {
  const box = await within(place).findByRole('textbox', { name });
  fireEvent.change(box, { target: { value: words } });
  const button = () => within(place).getByRole('button', { name: 'Send' });
  await waitFor(() => expect(button().dataset.ready).toBe('true'));
  fireEvent.click(button());
  return box as HTMLTextAreaElement;
}

const pane = () => screen.findByRole('complementary', { name: 'Thread' });

/** The messages in `place` that say `words` (the thread's head may repeat its question). */
const said = (place: HTMLElement, words: string) =>
  [...place.querySelectorAll('[data-message-row]')].filter((row) => row.textContent?.includes(words));

describe('a new question whose answer was lost', () => {
  it('keeps the file and model of an All Whombats question when its list is read again', async () => {
    const s = onBox();
    const lost = loseAnswers(s, { stored: false });
    const file = {
      id: 'att_aaaaaaaaaaaa',
      name: 'notes.txt',
      contentType: 'text/plain',
      size: 3,
      width: null,
      height: null,
      kind: 'text' as const,
      url: '/api/v1/burrows/burrow-hq/attachments/att_aaaaaaaaaaaa',
    };
    const upload = vi.spyOn(client, 'uploadFile').mockResolvedValue(file);
    const started = vi.fn();
    const runtime = { provider: 'claude' as const, fast: true };
    const pick = { current: null as ((files: File[]) => void) | null };
    try {
      render(
        <Providers services={s}>
          <InboxComposer
            burrow={burrow.slug}
            conversationId={DEFAULT_CHAT_ID}
            prompts={true}
            placeholder="Question"
            onStarted={started}
            runtime={runtime}
            pickFilesRef={pick}
          />
        </Providers>,
      );
      await waitFor(() =>
        expect(
          s.queryClient.getQueryData(queryKeys.conversations.bootstrap({ params: { burrow: burrow.slug } })),
        ).toBeTruthy(),
      );
      await act(async () => pick.current?.([new File(['abc'], file.name, { type: file.contentType })]));
      const button = screen.getByRole('button', { name: 'Send' });
      await waitFor(() => expect(button.dataset.ready).toBe('true'));
      fireEvent.click(button);
      await waitFor(() => expect(started).toHaveBeenCalledOnce());
      const pending = pendingQuestion(s.commands, started.mock.calls[0]?.[0]);
      expect(pending?.message.attachments).toEqual([file]);
      expect(withPendingRows([], pending ? [pending] : [], 'chat', new Map())).toMatchObject([
        { text: 'A file', runtime },
      ]);
      expect(lost.sent[0]?.input).toMatchObject({ body: { attachmentIds: [file.id], runtime } });
    } finally {
      upload.mockRestore();
    }
  });

  it('keeps the follow-up draft when the resent question needs approval', async () => {
    const s = onBox();
    loseAnswers(s, { stored: false });
    renderApp('/chat?new=1', s);
    await send('Ask Neo anything', 'Check tonight.');
    const thread = await pane();
    const check = await within(thread).findByRole('button', { name: 'Check again' });
    const reply = await within(thread).findByRole('textbox', { name: 'Reply to Neo…' });
    fireEvent.change(reply, { target: { value: 'Include photos.' } });
    boxSays(s, { state: 'unknown' });
    fireEvent.click(check);
    const resend = await within(thread).findByRole('button', { name: 'Send again' });
    vi.spyOn(s.client.messages, 'send').mockResolvedValueOnce({
      status: 'pending_approval',
      approvalId: 'apr_1',
      approvalNumber: 1,
      eventId: 'evt_1',
    });
    fireEvent.click(resend);
    const draft = await screen.findByRole('textbox', { name: 'Ask Neo anything' });
    expect((draft as HTMLTextAreaElement).value).toBe('Include photos.');
  });

  it('stays as its thread, keeps a reply waiting in its box, and after Check again sends the same request again', async () => {
    const s = onBox();
    const lost = loseAnswers(s, { stored: false });
    const app = renderApp('/chat?new=1', s);
    const words = 'Can you check the backups tonight?';
    await send('Ask Neo anything', words);
    await waitFor(() => expect(s.commands.list()[0]?.phase).toBe('unknown'));
    // The thread stays open with the question, its delivery line and Check again; the box isn't given the words too.
    expect(app.location()).toMatch(/^\/chat\?thread=msg_local-/);
    const thread = await pane();
    expect(said(thread, words)).toHaveLength(1);
    expect(await within(thread).findByText('Not confirmed yet')).toBeTruthy();
    expect(within(thread).getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(within(thread).queryByRole('button', { name: 'Send again' })).toBeNull();

    // A reply typed there waits in its box until the question is confirmed.
    const reply = await send('Reply to Neo…', 'And the photos too.', thread);
    expect(await within(thread).findByText(/isn’t confirmed yet/)).toBeTruthy();
    expect(reply.value).toBe('And the photos too.');
    expect(lost.sent).toHaveLength(1);

    // Reading the room's lists again keeps its row, and the thread opened again (its cache gone) still shows it.
    const localId = new URLSearchParams(app.location().split('?')[1]).get('thread') as string;
    await act(async () => {
      await s.queryClient.invalidateQueries({ queryKey: ['whombat', 'chats.threads'] });
    });
    await waitFor(() => expect(document.querySelector(`[data-root-id="${localId}"]`)).toBeTruthy());
    app.unmount();
    s.queryClient.removeQueries({ queryKey: ['whombat', 'messages.thread'] });
    const again = renderApp(`/chat?thread=${localId}`, s);
    const reopened = await pane();
    expect(said(reopened, words)).toHaveLength(1);
    expect(await within(reopened).findByText('Not confirmed yet')).toBeTruthy();

    // The box has no receipt for it: never arrived, so Send again sends that very request again.
    boxSays(s, { state: 'unknown' });
    fireEvent.click(within(reopened).getByRole('button', { name: 'Check again' }));
    const resend = await within(reopened).findByRole('button', { name: 'Send again' });
    lost.deliver();
    fireEvent.click(resend);
    await waitFor(() => expect(again.location()).toMatch(/^\/chat\?thread=msg_chat-\d+$/));
    expect(lost.sent).toHaveLength(2);
    expect(lost.sent[1]).toEqual(lost.sent[0]);
    const stored = await pane();
    expect(said(stored, words)).toHaveLength(1);
    expect(within(stored).queryByText('Not confirmed yet')).toBeNull();
    // The waiting reply followed the question to its thread.
    expect(
      (within(stored).getByRole('textbox', { name: 'Reply to Neo…' }) as HTMLTextAreaElement).value,
    ).toBe('And the photos too.');
  });

  it('restores a refused question and the follow-up draft without sending either again', async () => {
    const s = onBox();
    const lost = loseAnswers(s, { stored: false });
    renderApp('/chat?new=1', s);
    const words = 'Check tonight.';
    await send('Ask Neo anything', words);
    const thread = await pane();
    const check = await within(thread).findByRole('button', { name: 'Check again' });
    const reply = await within(thread).findByRole('textbox', { name: 'Reply to Neo…' });
    fireEvent.change(reply, { target: { value: 'Include photos.' } });
    boxSays(s, {
      state: 'rejected',
      response: { status: 400, body: {}, requestId: lost.sent[0]?.requestId ?? '' },
    });
    fireEvent.click(check);
    const draft = await screen.findByRole('textbox', { name: 'Ask Neo anything' });
    expect((draft as HTMLTextAreaElement).value).toBe(`${words}\n\nInclude photos.`);
    expect(lost.sent).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  });

  it('opens as the box’s thread once the box turns out to have it', async () => {
    const s = onBox();
    const lost = loseAnswers(s, { stored: true });
    const app = renderApp('/chat?new=1', s);
    const words = 'Is the NAS backed up?';
    await send('Ask Neo anything', words);
    // Read in the conversation, its own copy takes the local thread's place, without Check again.
    await waitFor(() => expect(app.location()).toMatch(/^\/chat\?thread=msg_chat-\d+$/));
    const thread = await pane();
    expect(said(thread, words)).toHaveLength(1);
    expect(within(thread).queryByText('Not confirmed yet')).toBeNull();
    expect(lost.sent).toHaveLength(1);
    expect(s.commands.list()).toHaveLength(0);
  });
});

describe('a reply whose answer was lost', () => {
  it('clears the local reply when a check finds a completed request awaiting approval', async () => {
    const s = onBox();
    const lost = loseAnswers(s, { stored: false });
    renderApp(`/chat?thread=${PVE_THREAD}`, s);
    const thread = await pane();
    const words = 'Check the backup first.';
    await send('Reply to Neo…', words, thread);
    const check = await within(thread).findByRole('button', { name: 'Check again' });
    expect(said(thread, words)).toHaveLength(1);
    boxSays(s, {
      state: 'completed',
      response: {
        status: 202,
        body: { status: 'pending_approval' },
        requestId: lost.sent[0]?.requestId ?? '',
      },
    });
    fireEvent.click(check);
    await waitFor(() => expect(said(thread, words)).toHaveLength(0));
    expect(lost.sent).toHaveLength(1);
    expect(s.commands.list()).toHaveLength(0);
  });

  it('keeps a channel message on screen when the room refreshes and restores its words on refusal', async () => {
    const s = onBox({ channels: 'owner' });
    const lost = loseAnswers(s, { stored: false });
    renderApp(`/channels/${GENERAL_ID}`, s);
    const words = 'Check the backup here.';
    await send('Message #general', words);
    await screen.findByRole('button', { name: 'Check again' });
    await act(async () => {
      await s.queryClient.invalidateQueries({ queryKey: ['whombat', 'messages.list'] });
    });
    expect(said(await pane(), words)).toHaveLength(1);
    boxSays(s, {
      state: 'rejected',
      response: { status: 400, body: {}, requestId: lost.sent[0]?.requestId ?? '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    const draft = await screen.findByRole('textbox', { name: 'Message #general' });
    await waitFor(() => expect((draft as HTMLTextAreaElement).value).toBe(words));
    expect(lost.sent).toHaveLength(1);
  });

  it('stays in its Chat thread through a refetch, and is sent again only after the box said it never got it', async () => {
    const s = onBox();
    const lost = loseAnswers(s, { stored: false });
    renderApp(`/chat?thread=${PVE_THREAD}`, s);
    const thread = await pane();
    const words = 'Cap it at 12 GB instead.';
    const box = await send('Reply to Neo…', words, thread);
    expect(await within(thread).findByText('Not confirmed yet')).toBeTruthy();
    expect(box.value).toBe('');
    // A fresh read of the thread doesn't take it away.
    await act(async () => {
      await s.queryClient.invalidateQueries({ queryKey: ['whombat', 'messages.thread'] });
    });
    expect(said(thread, words)).toHaveLength(1);
    expect(within(thread).getByRole('button', { name: 'Check again' })).toBeTruthy();

    // Still working on it: Check again stays, nothing is sent.
    boxSays(s, { state: 'executing' });
    fireEvent.click(within(thread).getByRole('button', { name: 'Check again' }));
    expect(await within(thread).findByText('Received · working on it')).toBeTruthy();
    expect(within(thread).queryByRole('button', { name: 'Send again' })).toBeNull();

    // Then no receipt after all, but it was acknowledged: it ran, so it is never sent again.
    boxSays(s, { state: 'unknown' });
    fireEvent.click(within(thread).getByRole('button', { name: 'Check again' }));
    expect(await within(thread).findByText('Not confirmed yet')).toBeTruthy();
    expect(within(thread).queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(lost.sent).toHaveLength(1);
  });

  it('sends a reply the box never got again as the same request, and shows it once', async () => {
    const s = onBox();
    const lost = loseAnswers(s, { stored: false });
    renderApp(`/chat?thread=${PVE_THREAD}`, s);
    const thread = await pane();
    const words = 'Cap it at 12 GB instead.';
    await send('Reply to Neo…', words, thread);
    expect(await within(thread).findByText('Not confirmed yet')).toBeTruthy();
    boxSays(s, { state: 'unknown' });
    fireEvent.click(within(thread).getByRole('button', { name: 'Check again' }));
    const resend = await within(thread).findByRole('button', { name: 'Send again' });
    lost.deliver();
    fireEvent.click(resend);
    await waitFor(() => expect(within(thread).queryByText('Not confirmed yet')).toBeNull());
    expect(lost.sent).toHaveLength(2);
    expect(lost.sent[1]).toEqual(lost.sent[0]);
    await waitFor(() => expect(said(thread, words)).toHaveLength(1));
    expect(thread.querySelector('[data-message-id^="msg_local-"]')).toBeNull();
  });

  it('gives way to the box’s copy in a channel’s thread when the box has it', async () => {
    const s = onBox({ channels: 'owner' });
    const lost = loseAnswers(s, { stored: true });
    renderApp(`/channels/${GENERAL_ID}?thread=${SLOW_THREAD}`, s);
    const thread = await pane();
    const words = 'I’ll look at the slow queries.';
    await send('Reply in thread', words, thread);
    await waitFor(() => expect(lost.sent).toHaveLength(1));
    await waitFor(() => expect(thread.querySelector('[data-message-id^="msg_local-"]')).toBeNull());
    expect(said(thread, words)).toHaveLength(1);
    expect(s.commands.list()).toHaveLength(0);
    expect(within(thread).queryByText('Not confirmed yet')).toBeNull();
    expect(lost.sent).toHaveLength(1);
  });
});
