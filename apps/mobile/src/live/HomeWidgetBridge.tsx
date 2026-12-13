/**
 * Feeds the phone's Whombat Home widget while one Home box's pages are open (`homeWidgetSync.ts`): mounted inside that
 * Home box's `HomeBoxScope`, so it reads the person's favourites in the session the pages already hold and never opens
 * one of its own. Never in the demo world, so a made-up home never lands on the person's home screen. On iPhone it writes
 * nothing until this build's widget is checked (`homeWidgetWritable`).
 */
import type { HomeConnection } from '@whombat/client/home-box-app';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import { homeWidgetWritable } from './homeWidget';
import { type HomeWidgetConnection, startHomeWidgetSync } from './homeWidgetSync';

/** Where the snapshot goes: the native widget store. */
export const nativeHomeWidgetStore = {
  save: (json: string) => WhombatLive.setHomeWidget(json),
  clear: (box: string) => WhombatLive.clearHomeWidget(box),
  saved: () => WhombatLive.savedHomeWidget(),
};

export function HomeWidgetBridge({
  box,
  connection,
  name,
  locale,
}: {
  box: string;
  connection: HomeConnection;
  name: string;
  locale: string;
}) {
  const latest = useRef({ name, locale });
  latest.current = { name, locale };
  useEffect(
    () =>
      startHomeWidgetSync({
        box,
        connection: connection as unknown as HomeWidgetConnection,
        boxName: () => latest.current.name,
        locale: () => latest.current.locale,
        store: nativeHomeWidgetStore,
        writable: homeWidgetWritable(Platform.OS),
      }),
    [box, connection],
  );
  return null;
}
