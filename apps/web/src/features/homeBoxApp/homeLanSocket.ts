import type { HomeSealedPipe } from '@whombat/client/home-box/v2';
import { openWebSocket, webSocketHomePipe } from '@whombat/client/home-box-app';
import type { WebSocketLike } from '@whombat/secure-channel';
import { privateHomeAddress } from './homeLanAddress';

let worker: Worker | null = null;

/** Load only our own script with the Home page, so an open tab can still connect when the internet drops. */
export function prepareHomeLan(): Worker | null {
  if (!window.isSecureContext || !window.Worker || !window.WebSocket) return null;
  if (!worker) {
    try {
      const made = new Worker(new URL('./homeLanWorker.ts', import.meta.url), { type: 'module' });
      made.onerror = () => {
        made.terminate();
        if (worker === made) worker = null;
      };
      worker = made;
    } catch {
      return null;
    }
  }
  return worker;
}

/** Give the existing Home pipe the worker's binary socket and close it even during the browser's permission prompt. */
class HomeLanSocket extends EventTarget implements WebSocketLike {
  binaryType = 'arraybuffer';
  readyState = 0;
  private readonly port: MessagePort;

  constructor(
    private readonly host: Worker,
    address: string,
    private readonly signal: AbortSignal,
  ) {
    super();
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    port1.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === 'open') {
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      } else if (data instanceof ArrayBuffer) {
        this.dispatchEvent(new MessageEvent('message', { data }));
      } else {
        this.close();
      }
    };
    host.postMessage(address, [port2]);
    host.addEventListener('error', this.close);
    signal.addEventListener('abort', this.close);
  }

  send(bytes: Uint8Array<ArrayBuffer>) {
    if (this.readyState !== 1) throw new Error('Home socket closed');
    // webSocketHomePipe hands us a fresh buffer containing exactly this frame.
    this.port.postMessage(bytes.buffer, [bytes.buffer]);
  }

  close = () => {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.host.removeEventListener('error', this.close);
    this.signal.removeEventListener('abort', this.close);
    this.port.postMessage('close');
    this.port.close();
    this.dispatchEvent(new Event('close'));
  };
}

/** The WebSocket itself asks for local network access where supported. Never try another way in. */
export async function openWebHomeLan(address: string, signal: AbortSignal): Promise<HomeSealedPipe> {
  const ip = privateHomeAddress(address);
  const host = ip && prepareHomeLan();
  if (!ip || !host) throw new Error('Local network unavailable');
  const socket = await openWebSocket(() => new HomeLanSocket(host, ip, signal), ip, 30_000, signal);
  return webSocketHomePipe(socket, 'home_network');
}
