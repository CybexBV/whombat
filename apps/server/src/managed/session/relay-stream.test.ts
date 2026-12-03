import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { RELAY_MAX_MESSAGE_BYTES, RelayDuplex } from './relay-stream';

function fakeSocket() {
  const sent: Buffer[] = [];
  const ws = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN as number,
    bufferedAmount: 0,
    paused: false,
    send(data: Buffer, _opts: unknown, cb?: (err?: Error) => void) {
      sent.push(Buffer.from(data));
      cb?.();
    },
    pause() {
      this.paused = true;
    },
    resume() {
      this.paused = false;
    },
    close() {
      this.readyState = WebSocket.CLOSED;
    },
    terminate() {
      this.readyState = WebSocket.CLOSED;
    },
  });
  return { ws, sent };
}

describe('RelayDuplex', () => {
  it('passes incoming Buffer messages without copying them', () => {
    const { ws } = fakeSocket();
    const stream = new RelayDuplex(ws as unknown as WebSocket, { remote: '203.0.113.1', local: 'door' });
    const original = Buffer.from('hello door');
    ws.emit('message', original, true);
    const got = stream.read();
    expect(got).toBe(original);
    stream.destroy();
  });

  it('coalesces corked writes into fewer WebSocket frames bounded by RELAY_MAX_MESSAGE_BYTES', async () => {
    const { ws, sent } = fakeSocket();
    const stream = new RelayDuplex(ws as unknown as WebSocket, { remote: '203.0.113.1', local: 'door' });
    stream.cork();
    stream.write(Buffer.from('aaa'));
    stream.write(Buffer.from('bbb'));
    stream.write(Buffer.from('ccc'));
    stream.uncork();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.toString()).toBe('aaabbbccc');

    // A corked burst that exceeds RELAY_MAX_MESSAGE_BYTES splits cleanly without exceeding the limit.
    sent.length = 0;
    const big = Buffer.alloc(RELAY_MAX_MESSAGE_BYTES + 100, 0x42);
    const small = Buffer.alloc(200, 0x43);
    stream.cork();
    stream.write(small);
    stream.write(big);
    stream.write(small);
    stream.uncork();
    expect(sent.every((frame) => frame.length <= RELAY_MAX_MESSAGE_BYTES)).toBe(true);
    expect(Buffer.concat(sent)).toEqual(Buffer.concat([small, big, small]));
    stream.destroy();
  });
});
