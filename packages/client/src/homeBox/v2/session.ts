/**
 * The person's own sealed session with a Home box, as the apps hold it (docs/decisions/home.md): what a route carries,
 * and what the screens call. Types only; the session itself runs Whombat's secure channel (`HOME_APP_PROLOGUE`) over
 * whichever route opens first (`HomeBoxEntry.reach`).
 *
 * A route only moves sealed bytes: on the home network a WebSocket to the Home box's app port, through a Whombat a
 * tunnel (`tunnel.open`, `tunnel.send` with at most `HOME_TUNNEL_PIECES_IN_FLIGHT` pieces unanswered, `sealed` and
 * `sealed_closed` on `homebox:<tunnel>`), through the Home box's own Link a relay stream. No route sees the person's
 * calls or the Home box's answers.
 *
 * The app's own key for Home is one per device, kept like its Whombat keys but apart from them: the Home box knows the
 * person by it, and a Whombat can't match it with the device's own way into that Whombat.
 */
import type {
  AppRefused,
  AppWelcomeStart,
  HomeApiVersion,
  HomeCallInput,
  HomeCallName,
  HomeCallOutput,
  HomeLiveMessage,
  HomeRole,
  HomeRoute,
  TunnelClosedWhy,
} from '@whombat/home-api/v2';
import type { HomeBoxReach } from './boxes';

/** Sealed bytes both ways over one route. Pieces may be cut anywhere; order is kept. */
export interface HomeSealedPipe {
  readonly route: HomeRoute;
  send(bytes: Uint8Array): Promise<void>;
  /** The Home box's bytes, in order. Returns a function that stops listening. */
  onData(listener: (bytes: Uint8Array) => void): () => void;
  /** Once, when the route ends: who closed it, or why the carrier did. */
  onClose(listener: (why: TunnelClosedWhy) => void): () => void;
  close(): Promise<void>;
}

/** Opens a pipe to a Home box over one way of reaching it; rejects when that way can't now. */
export type HomeRouteOpener = (box: string, reach: HomeBoxReach) => Promise<HomeSealedPipe>;

export type HomeSessionState =
  | { state: 'connecting' }
  | {
      state: 'open';
      you: { person: string; name: string; role: HomeRole };
      way: string;
      route: HomeRoute;
      /** The Home API the Home box speaks, as it said when the session opened: what its screens may ask of it. */
      api: HomeApiVersion;
      /** The home's name, as the Home box said it when the session opened. */
      home?: { name: string };
      /** Initial start-screen reads delivered with `app_welcome` (Home API 2.18+). */
      start?: AppWelcomeStart;
      /** The relay worker's open-route URL named in `app_welcome` (Home API 2.45+). */
      openRelay?: string;
    }
  /** The Home box said no (`app_refused`); a passkey may let a new device in (`unknown_key`). */
  | { state: 'refused'; refusal: AppRefused }
  /** No way of reaching it opened, or the session ended: `bye`'s reason or the route's. */
  | { state: 'closed'; why: TunnelClosedWhy | 'removed' | 'role_changed' | 'restarting' | 'unreachable' };

/** One thing the session's live listeners hear. */
export type HomeLiveEvent =
  | { type: 'message'; seq: number; message: HomeLiveMessage }
  /** Read again what the screens show: `gap` when a `seq` was skipped, `reopened` when a new session began. */
  | { type: 'read_again'; why: 'gap' | 'reopened' };

/** A person's session with one Home box: what Home's screens and People page call. */
export interface HomeAppSession {
  readonly box: string;
  state(): HomeSessionState;
  onState(listener: (state: HomeSessionState) => void): () => void;
  /** A call the Home box answers in this session; its refusals reject with the Home box's `HomeError`. */
  call<N extends HomeCallName>(call: N, input: HomeCallInput<N>): Promise<HomeCallOutput<N>>;
  /**
   * A call whose bytes follow it as `chunk`s with its id (Bring in's zip, `import.preview` from `{kind: 'zip'}`);
   * `onSent` says how many are sent. Absent on a stand-in session.
   */
  callWithBytes?<N extends HomeCallName>(
    call: N,
    input: HomeCallInput<N>,
    bytes: Uint8Array,
    onSent?: (sent: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<HomeCallOutput<N>>;
  /**
   * What the Home box sends on its own, in order: each message it numbered (`live`'s `seq`, from 0 in each session),
   * or that the screens must read again because messages went missing (a `seq` skipped) or the session opened anew
   * (a new route or a reconnect, whose `seq` starts at 0). A kind the app doesn't know still counts and is skipped.
   */
  onLive(listener: (live: HomeLiveEvent) => void): () => void;
  /**
   * While open: the Home box's key, the app's Home key and this session's nonce, from which a passkey touch made for
   * another key of the app's is proved here (`homePasskeyEndpointMessage`). Absent on a stand-in session.
   */
  passkeyContext?(): { homeBoxPeerId: string; appPeerId: string; nonce: string } | null;
  /** Sends a lightweight ping and waits for the matching pong within `timeoutMs`. Returns false (and closes) if dead. */
  probe?(timeoutMs?: number): Promise<boolean>;
  /** Epoch milliseconds of the last frame received from the Home box. */
  lastActivityAt?(): number;
  close(): Promise<void>;
}
