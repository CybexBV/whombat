/**
 * The hosted app's dedicated worker has its own policy (hosted.ts). Each port carries one Home socket.
 * Only sealed bytes cross it. There are no keys, calls, microphone access or relay routes here.
 */
import { privateHomeAddress } from './homeLanAddress';

self.onmessage = ({ data, ports }: MessageEvent<unknown>) => {
  const port = ports[0];
  if (!port) return;
  const address = privateHomeAddress(data);
  let socket: WebSocket | undefined;
  const close = () => {
    port.postMessage('closed');
    port.close();
    socket?.close();
  };
  if (!address) return close();
  try {
    const ws = new WebSocket(`ws://${address}:4792/app`);
    socket = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => port.postMessage('open');
    ws.onmessage = (event: MessageEvent<unknown>) => {
      if (!(event.data instanceof ArrayBuffer)) return close();
      port.postMessage(event.data, [event.data]);
    };
    ws.onclose = ws.onerror = close;
    port.onmessage = (event: MessageEvent<unknown>) => {
      if (!(event.data instanceof ArrayBuffer) || ws.readyState !== WebSocket.OPEN) return close();
      ws.send(event.data);
    };
  } catch {
    // Includes browsers that disallow an insecure WebSocket, even to a private address.
    close();
  }
};
