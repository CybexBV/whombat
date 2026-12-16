/**
 * Which Home box a page is about (docs/decisions/home.md): set by `HomeBoxScope` around a Home box's own pages, and read
 * by today's Home screens to talk to that Home box in the person's session instead of a Whombat's. Kept apart from the
 * scope itself, so a Whombat's own Home pages read it without loading what a Home box's session needs.
 */
import type { HomeBoxApi } from '@whombat/client/home-box';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import type {
  EverydayAway,
  HomeApiVersion,
  HomeAppApi,
  HomeConnection,
  HomeConnectionState,
  HomeConnectionView,
  YouView,
} from '@whombat/client/home-box-app';
import { createContext, useContext } from 'react';
import type { HomePhoneNotify } from './notify';

export type HomeRole = YouView['role'];

export interface HomeBoxHere {
  box: string;
  /** The Home box in the person's list; null while the list doesn't have it (yet). */
  entry: HomeBoxEntry | null;
  /** The home's name, or its short key while nobody has said it. */
  name: string;
  connection: HomeConnection;
  state: HomeConnectionState;
  /** Last known Home API version from an open session or encrypted start snapshot, so screens stay rendered while reconnecting. */
  version?: HomeApiVersion | null;
  /** The connection in a line, with whether Try again helps. */
  view: HomeConnectionView;
  /** Home API 2's calls in the person's session (People). */
  app: HomeAppApi;
  /** Today's Home screens' calls, over the same session. */
  api: HomeBoxApi;
  /** The person's role here; null until the Home box has said it. */
  role: HomeRole | null;
  /**
   * What the app keeps between sessions (`everydayAway`): the role the last open session said, whether a try failed
   * since, and when that session ended. What a saved copy still shows (everyday Home's history and checks, the manual
   * path) follows it while `role` is null. Absent where a test draws a page as if inside a Home box.
   */
  away?: EverydayAway;
  powers: { setUp: boolean; decide: boolean };
  /** Leaving the Home box (or being removed): it goes from the phone's own list. */
  forget(): void;
  /** This phone's messages from the Home box (2.8, on a real phone); absent otherwise. */
  notify?: HomePhoneNotify | null;
}

export const HomeBoxHereContext = createContext<HomeBoxHere | null>(null);

/** The Home box these pages are about, or null on a Whombat's own pages. */
export function useHomeBoxScope(): HomeBoxHere | null {
  return useContext(HomeBoxHereContext);
}

/** For a test: a page drawn as if inside a Home box. */
export const HomeBoxHereProvider = HomeBoxHereContext.Provider;
