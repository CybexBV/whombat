/**
 * A Home box's own pages as the managed app opens them (docs/decisions/home.md): this phone's own key for Home and its
 * own list of Home boxes, the person's account when they are signed in to one (to add a Home box's own Link to it),
 * their name, and the person's Whombats where the place that opens them holds their sessions. The pages load only when
 * opened, as a Whombat's pages do.
 */
import type { ControlApi } from '@whombat/client/managed';
import { useMemo } from 'react';
import { homeAccountOf } from '../homeBoxApp/account';
import type { HomeWhombatsSource } from '../homeBoxApp/entries';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { nativeHomeDevice } from '../homeBoxApp/native';

export function HomeOnlyPages({
  start,
  control,
  name,
  whombats = null,
  onBack,
}: {
  start: HomeOnlyStart;
  /** Control, when the phone is signed in to the person's account; null without one. */
  control: ControlApi | null;
  name: string | null;
  /** The person's Whombats with their sessions, for the last way in; null where nothing holds them. */
  whombats?: HomeWhombatsSource | null;
  onBack: () => void;
}) {
  const account = useMemo(() => homeAccountOf(control), [control]);
  const { HomeOnlyRoot } =
    require('../homeBoxApp/HomeOnlyRoot') as typeof import('../homeBoxApp/HomeOnlyRoot');
  return (
    <HomeOnlyRoot
      // A link to another Home page opens the pages afresh there.
      key={JSON.stringify(start)}
      start={start}
      device={nativeHomeDevice()}
      account={account}
      name={name ?? ''}
      whombats={whombats}
      onBack={onBack}
    />
  );
}
