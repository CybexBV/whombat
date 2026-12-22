/** What the fake world gives its Home box, and what the world's controls can do with it (`fakeWorldBox.ts`). */
import type { GivenRole, HomeError, HomeRoute } from '@whombat/home-api/v2';
import type { ByteStream, SecureConnection } from '@whombat/secure-channel';
import type { FakeMigration } from '../homeBox/fakeMigration';
import type { FakeConnectorOptions } from './fakeConnectorBox';
import type { FakeHomeRemoteHelp } from './fakeRemoteHelp';
import type { FakeSourcesOptions } from './fakeSetupCalls';
import type { FakeWorldHome } from './fakeWorld';

export interface FakeWorldHomeBoxOptions {
  connectors?: FakeConnectorOptions;
  /** Its gate, garage door and lock (2.55); a home without this has none. */
  access?: boolean;
  /** What the owner set up in the app at the start (2.60); a home that isn't new has some of each. */
  sources?: FakeSourcesOptions;
  /** The record as the fake world keeps it. */
  home: FakeWorldHome;
  /** Its public key (hex), which its seed makes: the record names the key by its PeerId only. */
  publicKey: string;
  /** Keeps the record after each change (`localStorage` in the page). */
  save: (home: FakeWorldHome) => void;
  now?: () => Date;
  /** The fake world's device id of a Whombat key, or null for a made-up person's Whombat. */
  deviceOf?: (key: string) => string | null;
  /** What the Whombats of these keys answer to `boxes` changed: they tell their person to read it again. */
  onLinks?: (keys: readonly string[]) => void;
  /** The Whombat a move from Home Assistant that starts from a scenario was picked through. */
  through?: string;
}

export interface FakeWorldHomeBox {
  readonly key: string;
  /** The record now. */
  home(): FakeWorldHome;
  /**
   * A channel reached it: the letters (through a Whombat on its network, at its own address, or a made-up person's
   * phone), or a person's sealed app session. `from` says whose app: the app under test or a control's; `route` how it
   * came (on the home network, through a Whombat, or at its own address), which the session's welcome says.
   */
  accept(channel: 'letters' | 'app', stream: ByteStream, from?: 'app' | 'other', route?: HomeRoute): void;
  /** Whether it answers at its own address now: its own Link is on and it is in reach. */
  answers(): boolean;
  /** Its own Link goes on (Whombat's account service added its code): it answers at `FAKE_WORLD_HOME_HOST`. */
  linkOn(): void;
  /** See `FakeWorldHomeControls.invite`. */
  invite(input: { name: string; role: GivenRole }): Promise<string>;
  /** A Whombat that linked it leaves (`unlink`): its way in goes. */
  unlink(whombatKey: string): HomeError | null;
  /** A made-up person proves the letters from their own key and waits; returns the code their screen shows. */
  otherJoins(input: { name: string; kind: 'phone' | 'browser' }): Promise<string>;
  /** The owner answers the join of the app under test, from their own phone. */
  ownerAnswers(answer: GivenRole | 'no'): void;
  /** See `FakeWorldHomeControls.inviteJoins`. */
  inviteJoins(input: { link: string; kind: 'phone' | 'browser'; device: string }): Promise<boolean>;
  setReachable(on: boolean): void;
  /** The move from Home Assistant (Home API 2.4), kept in the record after each step. */
  readonly migration: FakeMigration;
  /** Remote help (Home API 2.7), while this page lives: support connects, works and leaves. */
  readonly remoteHelp: FakeHomeRemoteHelp['support'];
  /** Stops keeping the record (a journey picked another scenario for the next load). */
  stop(): void;
}

/** One app's sealed session with the made-up Home box. */
export interface AppSessionConn {
  setupSession: symbol;
  route: HomeRoute;
  person: string;
  way: string;
  key: string;
  channel: SecureConnection;
  sendChain: Promise<void>;
  liveSeq: number;
  /** The app's language, from its hello. */
  lang: 'en' | 'nl';
}
