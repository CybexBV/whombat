/**
 * Microsoft's adapter reads only what it needs and refuses answers it can't read: a draft's send reads only whether it
 * is still one, a calendar search reads on until enough events match, a text file is read from its first bytes, and a
 * page or a link that isn't what Graph promises is a refused request, not a crash.
 */
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/errors';
import { MicrosoftOAuth } from './microsoft-oauth';
import { MicrosoftWorkspace } from './microsoft-workspace';
import { GoogleApiError, GoogleOAuthError } from './types';
import { offGoogleWorkspace } from './workspace';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const urlOf = (call: Parameters<typeof fetch> | undefined) => new URL(String(call?.[0]));
const graphEvent = (id: string, subject: string) => ({
  id,
  subject,
  start: { dateTime: '2026-12-08T09:00:00' },
  end: { dateTime: '2026-12-08T10:00:00' },
});

describe('Microsoft reads only what it needs', () => {
  it('sends a draft after reading only whether it still is one, and its thread', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ isDraft: true, conversationId: 'conv-1' }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    expect(await new MicrosoftWorkspace(fetcher).mailSendDraft('t', 'draft-1')).toEqual({
      messageId: 'draft-1',
      threadId: 'conv-1',
    });
    expect(urlOf(fetcher.mock.calls[0]).searchParams.get('$select')).toBe('isDraft,conversationId');
    expect(fetcher).toHaveBeenCalledTimes(2);

    const sent = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ isDraft: false }));
    await expect(new MicrosoftWorkspace(sent).mailSendDraft('t', 'draft-1')).rejects.toBeInstanceOf(ApiError);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('reads further pages of a calendar until enough events match the words', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          value: [graphEvent('e1', 'Lunch'), graphEvent('e2', 'Standup')],
          '@odata.nextLink': `${GRAPH}/me/calendar/calendarView?$skip=2`,
        }),
      )
      .mockResolvedValueOnce(
        json({
          value: [graphEvent('e3', 'Dentist'), graphEvent('e4', 'Team standup')],
          '@odata.nextLink': `${GRAPH}/me/calendar/calendarView?$skip=4`,
        }),
      );
    const found = await new MicrosoftWorkspace(fetcher).calendarEvents('t', {
      calendarId: 'primary',
      query: 'standup',
      limit: 2,
    });
    expect(found.map((e) => e.id)).toEqual(['e2', 'e4']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reads a text file from its first bytes only, and says when there was more', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ id: 'f1', name: 'notes.txt', size: 50_000_000, file: { mimeType: 'text/plain' } }),
      )
      .mockResolvedValueOnce(new Response('hello', { status: 206 }));
    const read = await new MicrosoftWorkspace(fetcher).filesRead('t', 'f1');
    expect(read).toMatchObject({ format: 'text', content: 'hello', truncated: true });
    const headers = fetcher.mock.calls[1]?.[1]?.headers as Record<string, string>;
    expect(headers.range).toMatch(/^bytes=0-\d+$/);
  });
});

describe('Microsoft answers it can’t read', () => {
  it('refuses a page that isn’t JSON and a copy link that isn’t a link', async () => {
    const page = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<html>busy</html>'));
    await expect(new MicrosoftWorkspace(page).filesGet('t', 'f1')).rejects.toBeInstanceOf(ApiError);

    const copy = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 202, headers: { location: 'not a link' } }));
    await expect(
      new MicrosoftWorkspace(copy).filesOrganize('t', { action: 'copy', fileId: 'f1', folderId: 'd1' }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('turns a sign-in answer it can’t read into a failed authorization, and takes one without scopes', async () => {
    const app = { clientId: 'client', clientSecret: 'secret', userType: null, source: 'settings' as const };
    const page = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<html>maintenance</html>'));
    await expect(new MicrosoftOAuth(page).refresh({ app, refreshToken: 'r' })).rejects.toBeInstanceOf(
      GoogleOAuthError,
    );
    const broken = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ access_token: 'a' }));
    await expect(new MicrosoftOAuth(broken).refresh({ app, refreshToken: 'r' })).rejects.toBeInstanceOf(
      GoogleOAuthError,
    );
    const bare = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ access_token: 'a', expires_in: 3600 }));
    expect((await new MicrosoftOAuth(bare).refresh({ app, refreshToken: 'r' })).scopes).toEqual([]);
  });
});

describe('Google turned off', () => {
  it('refuses every method, the newest ones too', async () => {
    const off = offGoogleWorkspace();
    await expect(off.filesQuota('t')).rejects.toBeInstanceOf(GoogleApiError);
    await expect(off.filesRecent('t', { limit: 5 })).rejects.toBeInstanceOf(GoogleApiError);
  });
});
