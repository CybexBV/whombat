/**
 * A Home box's own pages as the app opens them (docs/decisions/home.md): this phone's own key for Home and its own list
 * of Home boxes, the person's account when they are signed in to one (to add a Home box's own Link to it), and their
 * name. The pages load only when opened.
 */
import type { ControlApi } from '@whombat/client/managed';
import { useMemo } from 'react';
import { homeAccountOf } from '../homeBoxApp/account';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { nativeHomeDevice } from '../homeBoxApp/native';
import type { HomePhoneTap } from '../homeBoxApp/notify';

export function HomeOnlyPages({
  start,
  notification,
  resume,
  onTaken,
  control,
  name,
  onBack,
}: {
  start: HomeOnlyStart;
  notification: HomePhoneTap | null;
  resume: boolean;
  onTaken(): void;
  /** Control, when the phone is signed in to the person's account; null without one. */
  control: ControlApi | null;
  name: string | null;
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
      notification={notification}
      resume={resume}
      onTaken={onTaken}
      device={nativeHomeDevice()}
      account={account}
      name={name ?? ''}
      onBack={onBack}
    />
  );
}
