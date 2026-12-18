/**
 * The session protocol wire (MA-08, CT-05) as the client uses it: frames and message schemas come from
 * `@whombat/protocol` (single source); this file only adds the connection port the session runs on
 * (`WireConnection`, `SessionConnector`) and the connection-attempt error. Nothing here defines protocol.
 */
import { encodeFrame as encodeProtocolFrame, type Frame, FrameDecoder } from '@whombat/protocol/frame';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import type { DisconnectReason } from './types';

export {
  type Frame,
  FrameError,
  STREAM_RESET,
} from '@whombat/protocol/frame';

/**
 * The protocol major this client speaks: one (HE-52, CT-1260). A box that speaks another refuses with
 * `unsupported_version`, and the session ends as `client_too_old` or `appliance_too_old`.
 */
export const CLIENT_PROTOCOL = { majors: [SESSION_PROTOCOL.major] as readonly number[] };

/**
 * One secure connection as the session sees it: protocol frames in and out, authenticated and encrypted
 * below. A connector (`createManagedConnector`, the fake appliance) produces these.
 */
export interface WireConnection {
  send(frame: Frame): void;
  onFrame(listener: (frame: Frame) => void): void;
  /** Called once, when the connection ends for any reason. */
  onClose(
    listener: (info: { reason: DisconnectReason; detail?: string; retryAfterMs?: number }) => void,
  ): void;
  close(reason?: DisconnectReason): void;
  /** Bytes sent so far. */
  bytesSent(): number;
  /** True while the outbound buffer is above its high-water mark (bulk senders wait for `drained`). */
  congested(): boolean;
  drained(): Promise<void>;
}

export interface ConnectRequest {
  /** Separate connections so bulk transfers never block interactive traffic (MA-05). */
  class: 'interactive' | 'bulk';
  signal: AbortSignal;
}

/** What a box's welcome says that a connector may keep for its next connection. */
export interface ConnectorWelcome {
  /**
   * The relay worker where the box takes open streams now (`Welcome.openRelay`, Whombat open-route.md), or null when
   * the welcome names none (the box doesn't take them, or it is older).
   */
  openRelay: string | null;
  /** The box's edition (`welcome.edition`): a community box has no relay, so the open route isn't tried for it. */
  edition: 'commercial' | 'community';
}

export interface SessionConnector {
  connect(request: ConnectRequest): Promise<WireConnection>;
  /** Told what each welcome on one of its connections says (`createSecureSession`); optional. */
  welcomed?(welcome: ConnectorWelcome): void;
}

/** A connection attempt failed; `reason` decides whether and when the session retries. */
export class ConnectError extends Error {
  override name = 'ConnectError';
  constructor(
    readonly reason: DisconnectReason,
    readonly detail?: string,
    readonly retryAfterMs?: number,
  ) {
    super(detail ?? reason);
  }
}

/** Encodes one frame with its length prefix (`[u32 len][u8 type][u32 stream][payload]`). */
export function encodeFrame(frame: Frame): Uint8Array {
  return encodeProtocolFrame(frame);
}

/** Frames from a byte stream (any chunking). Throws `FrameError` on a framing violation. */
export function frameReader(): (chunk: Uint8Array) => Frame[] {
  const decoder = new FrameDecoder();
  return (chunk) => decoder.push(chunk);
}
