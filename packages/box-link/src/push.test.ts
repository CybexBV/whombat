import {
  PUSH_PREVIEW_BODY_RE,
  PUSH_PREVIEW_TITLE_RE,
  PushPreview,
  PushRequest,
  pushRefFor,
} from '@whombat/control-contracts/device';
import { describe, expect, it, vi } from 'vitest';
import {
  checkPushResult,
  narrowPushRequest,
  type PushDraft,
  type PushTokenLike,
  previewBody,
  previewLine,
  previewTitle,
  pushHash,
  pushPreview,
  pushRequests,
  samePushToken,
  sendPushRequests,
  settlePushHandle,
} from './push';

const KEY = new Uint8Array(32).fill(7);
const codePoints = (s: string) => [...s].length;
/** A well-formed control handle: 24 base64url characters. */
const handle = (n: number) => `handle${String(n).padStart(18, '0')}`;
const handles = (count: number, from = 0) => Array.from({ length: count }, (_, i) => handle(from + i));
const draft = (more: Partial<PushDraft> = {}): PushDraft => ({
  kind: 'message',
  what: 'ntf_secret_42',
  ...more,
});

const NASTY = [
  '',
  ' ',
  '\n\n\t',
  'Hello\nworld',
  'tabs\tand\r\nCRLF',
  'no\u00a0break\u2028line\u2029para',
  'zero\u200bwidth\u200djoin\u2060er\ufeff',
  'bidi \u202ehidden\u202c text \u2066iso\u2069',
  'emoji 👍🏽 and family 👨‍👩‍👧‍👦 and flag 🏴󠁧󠁢󠁥󠁮󠁧󠁿',
  '中文的消息内容。日本語のテキスト。한국어 텍스트',
  'lone \ud800 high and \udc00 low surrogates',
  'control \u0000\u0007\u001b[31m\u007f\u0085 chars',
  'combining e\u0301\u0301\u0301 marks',
  `a${'\u0301'.repeat(400)}`,
  'x'.repeat(1000),
  '👨‍👩‍👧‍👦'.repeat(200),
  '中'.repeat(1000),
  'word '.repeat(300),
  `https://example.com/${'path/'.repeat(100)}?q=1`,
];

describe('preview lines', () => {
  it('always satisfy the contract, and cleaning twice changes nothing', () => {
    for (const text of NASTY) {
      const title = previewTitle(text);
      const body = previewBody(text);
      expect(title, JSON.stringify(text)).toMatch(PUSH_PREVIEW_TITLE_RE);
      expect(body, JSON.stringify(text)).toMatch(PUSH_PREVIEW_BODY_RE);
      expect(PushPreview.safeParse({ title, body }).success).toBe(true);
      expect(previewTitle(title)).toBe(title);
      expect(previewBody(body)).toBe(body);
    }
  });

  it('turn whitespace, separators and controls into one space and drop format characters', () => {
    expect(previewLine('Hello\n\n  world\t!', 160)).toBe('Hello world !');
    expect(previewLine('no\u00a0break\u2028line', 160)).toBe('no break line');
    expect(previewLine('zero\u200bwidth\u200djoin\ufeff', 160)).toBe('zerowidthjoin');
    expect(previewLine('lone \ud800 surrogate', 160)).toBe('lone surrogate');
    expect(previewLine('  trim me  ', 160)).toBe('trim me');
    expect(previewLine('中文的消息', 160)).toBe('中文的消息');
    expect(previewLine('שלום \u200fעולם', 160)).toBe('שלום עולם');
  });

  it('cut at a character boundary with “…” as the last code point', () => {
    const cut = previewLine('x'.repeat(1000), 160);
    expect(codePoints(cut)).toBe(160);
    expect(cut.endsWith('…')).toBe(true);
    // 👍🏽 is two code points: never split between them.
    expect(previewLine('👍🏽'.repeat(100), 160)).toBe(`${'👍🏽'.repeat(79)}…`);
    expect(previewLine('word '.repeat(100), 20)).toBe('word word word word…');
    expect(previewLine('exactly', 7)).toBe('exactly');
    expect(previewLine('exactly!', 7)).toBe('exactl…');
    expect(codePoints(previewLine(`a${'\u0301'.repeat(400)}`, 80))).toBe(80);
  });

  it('a title is never empty: the box’s own name stands in', () => {
    expect(previewTitle('')).toBe('Whombat');
    expect(previewTitle('\u200b\n')).toBe('Whombat');
    expect(previewTitle(' ', 'Whombat Home')).toBe('Whombat Home');
    expect(previewTitle(' ', '\n')).toBe('Whombat');
    expect(previewBody('\n')).toBe('');
    expect(pushPreview({ title: '', body: 'Front door\nopen' }, 'Whombat Home')).toEqual({
      title: 'Whombat Home',
      body: 'Front door open',
    });
  });
});

describe('pushHash', () => {
  it('is the contract’s keyed ref of purpose and value', () => {
    expect(pushHash(KEY, 'ref', 'ntf_1')).toBe(pushRefFor(KEY, 'ref:ntf_1'));
    expect(pushHash(KEY, 'ref', 'ntf_1')).toHaveLength(22);
    expect(pushHash(KEY, 'collapse', 'ntf_1')).not.toBe(pushHash(KEY, 'ref', 'ntf_1'));
    expect(pushHash(new Uint8Array(32).fill(8), 'ref', 'ntf_1')).not.toBe(pushHash(KEY, 'ref', 'ntf_1'));
    expect(() => pushHash(new Uint8Array(16), 'ref', 'ntf_1')).toThrow();
  });
});

describe('pushRequests', () => {
  it('51 devices: two requests of 50 and 1, with one ref and one collapse key', () => {
    const requests = pushRequests(KEY, draft({ preview: { title: 'Dusty', body: 'Hi' } }), [
      { handles: handles(51) },
    ]);
    expect(requests.map((r) => r.handles.length)).toEqual([50, 1]);
    expect(requests.flatMap((r) => r.handles)).toEqual(handles(51));
    for (const request of requests) {
      expect(PushRequest.safeParse(request).success).toBe(true);
      expect(request).toMatchObject({
        kind: 'message',
        ref: pushHash(KEY, 'ref', 'ntf_secret_42'),
        collapseKey: pushHash(KEY, 'collapse', 'ntf_secret_42'),
        ttlS: 3_600,
        preview: { title: 'Dusty', body: 'Hi' },
      });
    }
  });

  it('a device once, however often it comes; empty and malformed handles never go', () => {
    const requests = pushRequests(KEY, draft(), [
      { handles: [handle(1), handle(1), null, undefined, '', 'short', 'not a handle!!!!!!!!!!!!!'] },
      { handles: new Set([handle(2), handle(1)]) },
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.handles).toEqual([handle(1), handle(2)]);
    expect(pushRequests(KEY, draft(), [{ handles: ['short', null] }])).toEqual([]);
    expect(pushRequests(KEY, draft(), [])).toEqual([]);
  });

  it('says nothing but the preview: the ref and collapse key are keyed hashes', () => {
    const [request] = pushRequests(
      KEY,
      draft({ group: 'thread:cnv_private_room:main', preview: { title: 'Mara', body: 'the launch date' } }),
      [{ handles: [handle(1)] }],
    );
    const { preview: _preview, ...rest } = request as PushRequest;
    expect(JSON.stringify(rest)).not.toMatch(/secret|ntf|thread|cnv|private|room|Mara|launch/);
    expect(request?.collapseKey).toBe(pushHash(KEY, 'collapse', 'thread:cnv_private_room:main'));
    expect(request?.ref).toBe(pushHash(KEY, 'ref', 'ntf_secret_42'));
    // Another push in the same thread replaces it on the phone; a tap still opens its own.
    const [next] = pushRequests(KEY, draft({ what: 'ntf_next', group: 'thread:cnv_private_room:main' }), [
      { handles: [handle(1)] },
    ]);
    expect(next?.collapseKey).toBe(request?.collapseKey);
    expect(next?.ref).not.toBe(request?.ref);
  });

  it('cleans the preview: Unicode stays, line breaks, invisible characters and length go', () => {
    const [request] = pushRequests(
      KEY,
      draft({
        preview: {
          title: 'Noor\u200b 👩🏽\u200d💻\nin #g\u00e9n\u00e9ral',
          body: `中文\u202e\n${'\u00e9'.repeat(300)}`,
        },
      }),
      [{ handles: [handle(1)] }],
    );
    // The zero-width joiner is a format character, which the contract never takes: the emoji's parts stay.
    expect(request?.preview?.title).toBe('Noor 👩🏽💻 in #g\u00e9n\u00e9ral');
    expect(request?.preview?.body.startsWith('中文 \u00e9\u00e9')).toBe(true);
    expect(codePoints(request?.preview?.body ?? '')).toBe(160);
    expect(PushRequest.safeParse(request).success).toBe(true);
  });

  it('previews off: that person’s devices get the phone’s generic text; a shared device too', () => {
    const requests = pushRequests(KEY, draft({ preview: { title: 'Dusty', body: 'The secret' } }), [
      { handles: [handle(1), handle(3)] },
      { handles: [handle(2), handle(3)], previews: false },
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      handles: [handle(1)],
      preview: { title: 'Dusty', body: 'The secret' },
    });
    expect(requests[1]?.handles).toEqual([handle(3), handle(2)]);
    expect(requests[1]).not.toHaveProperty('preview');
    expect(JSON.stringify(requests[1])).not.toMatch(/secret/i);
    expect(requests[0]?.ref).toBe(requests[1]?.ref);
  });

  it('a clear takes the group’s notification off the phone: silent, never a preview or urgent', () => {
    const requests = pushRequests(
      KEY,
      draft({
        kind: 'approval',
        what: 'approval:apr_1',
        clear: true,
        urgent: true,
        preview: { title: 'Needs you', body: 'Pay the invoice' },
      }),
      [{ handles: [handle(1)] }, { handles: [handle(2)], previews: false, urgent: false }],
    );
    expect(requests).toEqual([
      {
        kind: 'approval',
        ref: pushHash(KEY, 'ref', 'approval:apr_1'),
        handles: [handle(1), handle(2)],
        collapseKey: pushHash(KEY, 'collapse', 'approval:apr_1'),
        ttlS: 3_600,
        clear: true,
      },
    ]);
  });

  it('urgent only for people who take urgent pushes; an ordinary push never says urgent', () => {
    const requests = pushRequests(KEY, draft({ kind: 'generic', urgent: true }), [
      { handles: [handle(1), handle(3)] },
      { handles: [handle(2)], urgent: false },
      { handles: [handle(3)], urgent: false },
    ]);
    expect(requests.map((r) => [r.handles, r.urgent])).toEqual([
      [[handle(1)], true],
      [[handle(3), handle(2)], undefined],
    ]);
    expect(requests[1]).not.toHaveProperty('urgent');
    const [ordinary] = pushRequests(KEY, draft(), [{ handles: [handle(1)] }]);
    expect(ordinary).not.toHaveProperty('urgent');
    expect(ordinary).not.toHaveProperty('preview');
    expect(ordinary).not.toHaveProperty('clear');
  });

  it('keeps the time to live within what control takes', () => {
    const ttl = (ttlS?: number) => pushRequests(KEY, draft({ ttlS }), [{ handles: [handle(1)] }])[0]?.ttlS;
    expect(ttl()).toBe(3_600);
    expect(ttl(90.4)).toBe(90);
    expect(ttl(-5)).toBe(0);
    expect(ttl(1e9)).toBe(86_400);
    expect(ttl(Number.NaN)).toBe(3_600);
  });
});

describe('checkPushResult', () => {
  const request = { handles: [handle(1), handle(2)] };

  it('keeps only the request’s own invalid handles, each once', () => {
    expect(
      checkPushResult(request, {
        accepted: 1,
        invalidHandles: [handle(2), handle(2), handle(9)],
        rateLimited: false,
        later: 'ignored',
      }),
    ).toEqual({ accepted: 1, invalidHandles: [handle(2)], rateLimited: false });
  });

  it('refuses an answer that isn’t a push result or accepts more than was sent', () => {
    expect(() => checkPushResult(request, { accepted: 3, invalidHandles: [], rateLimited: false })).toThrow();
    expect(() =>
      checkPushResult(request, { accepted: 1, invalidHandles: ['bad'], rateLimited: false }),
    ).toThrow();
    expect(() => checkPushResult(request, { accepted: 1 })).toThrow();
    expect(() => checkPushResult(request, null)).toThrow();
  });
});

describe('sendPushRequests', () => {
  const ok = (request: PushRequest) => ({
    accepted: request.handles.length,
    invalidHandles: [],
    rateLimited: false,
  });

  it('adds up the answers; control’s invalid handles come back once', async () => {
    const requests = pushRequests(KEY, draft(), [{ handles: handles(51) }]);
    const send = vi.fn(async (request: PushRequest) => ({
      accepted: request.handles.length - 1,
      invalidHandles: [request.handles[0], handle(0)],
      rateLimited: request.handles.length === 1,
    }));
    const outcome = await sendPushRequests(requests, send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(outcome).toEqual({
      accepted: 49,
      invalidHandles: [handle(0), handle(50)],
      rateLimited: true,
      failed: 0,
    });
  });

  it('a request that fails doesn’t stop the others', async () => {
    const requests = pushRequests(KEY, draft(), [{ handles: handles(120) }]);
    const onFailure = vi.fn();
    let n = 0;
    const outcome = await sendPushRequests(
      requests,
      async (request) => {
        n++;
        if (n === 1) throw new Error('control unreachable');
        if (n === 2) return { accepted: 99, invalidHandles: [], rateLimited: false };
        return ok(request);
      },
      { onFailure },
    );
    expect(outcome).toEqual({ accepted: 20, invalidHandles: [], rateLimited: false, failed: 2 });
    expect(onFailure).toHaveBeenCalledTimes(2);
  });

  it('an older reader: the request again without its preview, a clear dropped', async () => {
    const refused = new Error('unrecognized key(s) in object');
    const sent: PushRequest[] = [];
    const send = async (request: PushRequest) => {
      if ('preview' in request || 'clear' in request) throw refused;
      sent.push(request);
      return ok(request);
    };
    const onOlderReader = vi.fn();
    const refusedAsUnknown = (err: unknown) => err === refused;
    const withPreview = pushRequests(KEY, draft({ preview: { title: 'Dusty', body: 'Hi' } }), [
      { handles: [handle(1)] },
    ]);
    expect(await sendPushRequests(withPreview, send, { refusedAsUnknown, onOlderReader })).toMatchObject({
      accepted: 1,
      failed: 0,
    });
    const { preview: _preview, ...plain } = withPreview[0] as PushRequest;
    expect(sent).toEqual([plain]);
    const clear = pushRequests(KEY, draft({ clear: true }), [{ handles: [handle(1)] }]);
    expect(await sendPushRequests(clear, send, { refusedAsUnknown, onOlderReader })).toEqual({
      accepted: 0,
      invalidHandles: [],
      rateLimited: false,
      failed: 0,
    });
    expect(sent).toHaveLength(1);
    expect(onOlderReader).toHaveBeenCalledTimes(2);
    // Without the check, or for another refusal, it is a failure.
    expect(await sendPushRequests(withPreview, send)).toMatchObject({ accepted: 0, failed: 1 });
    expect(
      await sendPushRequests(withPreview, send, { refusedAsUnknown: () => false, onOlderReader }),
    ).toMatchObject({ failed: 1 });
    expect(onOlderReader).toHaveBeenCalledTimes(2);
  });

  it('a plain request is never retried', async () => {
    const send = vi.fn(async () => {
      throw new Error('bad request');
    });
    const requests = pushRequests(KEY, draft(), [{ handles: [handle(1)] }]);
    expect(await sendPushRequests(requests, send, { refusedAsUnknown: () => true })).toMatchObject({
      failed: 1,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('narrowPushRequest', () => {
  const preview = { title: 'Dusty', body: 'The secret' };
  const [withPreview] = pushRequests(KEY, draft({ preview, urgent: true }), [
    { handles: [handle(1), handle(2), handle(3)] },
  ]);
  const request = withPreview as PushRequest;

  it('keeps the request as it is while everyone still takes it', () => {
    expect(narrowPushRequest(request, [{ handles: [handle(3), handle(2), handle(1), handle(9)] }])).toBe(
      request,
    );
  });

  it('drops devices removed or revoked meanwhile, and never adds one', () => {
    const narrowed = narrowPushRequest(request, [{ handles: [handle(2), handle(9)] }]);
    expect(narrowed).toEqual({ ...request, handles: [handle(2)] });
    expect(PushRequest.safeParse(narrowed).success).toBe(true);
    expect(narrowPushRequest(request, [{ handles: [handle(9), null, undefined] }])).toBeNull();
    expect(narrowPushRequest(request, [])).toBeNull();
  });

  it('a preview only to people who still take previews, urgent only to people who take urgent pushes', () => {
    expect(
      narrowPushRequest(request, [
        { handles: [handle(1), handle(2)] },
        { handles: [handle(3)], previews: false },
      ])?.handles,
    ).toEqual([handle(1), handle(2)]);
    expect(
      narrowPushRequest(request, [
        { handles: [handle(1)], urgent: false },
        { handles: [handle(2), handle(3)] },
      ])?.handles,
    ).toEqual([handle(2), handle(3)]);
    // A shared device needs both people's yes.
    expect(
      narrowPushRequest(request, [
        { handles: [handle(1), handle(2)] },
        { handles: [handle(2)], previews: false },
      ])?.handles,
    ).toEqual([handle(1)]);
    // A plain request goes to them all the same.
    const [plain] = pushRequests(KEY, draft(), [{ handles: [handle(1), handle(2)] }]);
    expect(
      narrowPushRequest(plain as PushRequest, [
        { handles: [handle(1), handle(2)], previews: false, urgent: false },
      ])?.handles,
    ).toEqual([handle(1), handle(2)]);
  });
});

describe('push tokens', () => {
  const fcm: PushTokenLike = { platform: 'fcm', token: 'fcm-token-of-a-phone', appId: 'com.whombat.app' };
  const keys = { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22), expirationTime: null };
  const web: PushTokenLike = {
    platform: 'webpush',
    token: 'https://push.example.com/send/abc',
    appId: 'webpush',
    webPush: keys,
  };

  it('samePushToken: platform, token, app and a browser’s keys', () => {
    expect(samePushToken(fcm, { ...fcm })).toBe(true);
    expect(samePushToken(fcm, { ...fcm, token: 'fcm-token-of-another' })).toBe(false);
    expect(samePushToken(fcm, { ...fcm, appId: 'com.whombat.other' })).toBe(false);
    expect(samePushToken(fcm, { ...fcm, platform: 'apns' })).toBe(false);
    expect(samePushToken(fcm, { ...fcm, webPush: undefined })).toBe(true);
    expect(samePushToken(web, { ...web, webPush: { ...keys, auth: 'b'.repeat(22) } })).toBe(false);
    expect(samePushToken(web, { ...web, webPush: { ...keys, expirationTime: 1 } })).toBe(false);
    expect(samePushToken(web, { ...web, webPush: undefined })).toBe(false);
  });

  it('settlePushHandle: a handle for a device that still has the token and none is kept', () => {
    expect(settlePushHandle({ token: fcm, handle: null }, fcm, handle(1))).toEqual({
      kind: 'store',
      unregister: null,
    });
  });

  it('two registrations at once: the first handle stays, another one goes at control', () => {
    expect(settlePushHandle({ token: fcm, handle: handle(1) }, fcm, handle(1))).toEqual({
      kind: 'held',
      unregister: null,
    });
    expect(settlePushHandle({ token: fcm, handle: handle(1) }, fcm, handle(2))).toEqual({
      kind: 'held',
      unregister: handle(2),
    });
  });

  it('a device removed, revoked or given another token meanwhile: the handle is nobody’s', () => {
    expect(settlePushHandle(null, fcm, handle(1))).toEqual({ kind: 'stale', unregister: handle(1) });
    expect(settlePushHandle({ token: null, handle: null }, fcm, handle(1))).toEqual({
      kind: 'stale',
      unregister: handle(1),
    });
    expect(settlePushHandle({ token: web, handle: handle(2) }, fcm, handle(1))).toEqual({
      kind: 'stale',
      unregister: handle(1),
    });
  });
});
