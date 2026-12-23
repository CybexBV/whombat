/**
 * Once Home opens: what came along from the chosen Whombat by itself since last time, with Undo, and what needs a login,
 * as an offer. Quiet, and gone after one press. Loaded only for an owner who has a Whombat in this app.
 */
import { useBringLater } from '@whombat/client/home-box-app/react';
import { CircleAlert, KeyRound, Undo2 } from 'lucide-react';
import type { HomeBoxHere } from '../context';
import { BringRun, BringTouch } from './Bring';
import b from './Bring.module.css';
import { useBringWay, useWebBring } from './bring';
import s from './Connect.module.css';
import { Button, Note } from './frame';

export function BringLater({ here }: { here: HomeBoxHere }) {
  const { props } = useWebBring(here);
  const later = useBringLater(props);
  const openWay = useBringWay(here);
  const { w, came, offer, went } = later;
  if (!came && !offer && !went) return null;
  const waiting = later.phase === 'asking' || later.phase === 'touch';
  return (
    <aside className={`${s.page} ${b.later}`} data-connect-bring-later="">
      {came ? (
        <div className={b.notice} role="status" data-connect-came="">
          <div className={b.said}>
            <p>{came.text}</p>
            <div className={s.actions}>
              {came.rows.some((r) => r.undo?.can) ? (
                <Button icon={Undo2} onClick={came.undo}>
                  {w.undo.one}
                </Button>
              ) : null}
              <Button onClick={came.close}>{w.close}</Button>
            </div>
          </div>
          {came.rows
            .filter((r) => r.undo?.problem || r.tone === 'plain')
            .map((r) => (
              <p key={r.key} className={r.undo?.problem ? s.warn : s.mut}>
                {r.name}: {r.undo?.problem ?? r.is}
              </p>
            ))}
        </div>
      ) : null}
      {went ? (
        <div className={b.notice} data-connect-went="">
          <BringRun bring={{ ...went, w }} open={openWay} brief />
        </div>
      ) : offer ? (
        <div className={b.notice} data-connect-offer="">
          <div className={b.said}>
            <p>{offer.text}</p>
            <div className={s.actions}>
              {offer.way ? (
                <Button
                  primary
                  onClick={() =>
                    offer.way && openWay(offer.way, offer.way.to === 'connector' ? offer.way.family : '')
                  }
                >
                  {w.go[offer.way.to]}
                </Button>
              ) : (
                <Button primary icon={KeyRound} disabled={waiting} onClick={offer.start}>
                  {w.notice.bring}
                </Button>
              )}
              <Button disabled={waiting} onClick={offer.notNow}>
                {w.notice.notNow}
              </Button>
            </div>
          </div>
          <BringTouch bring={later} />
          {later.problem ? (
            <Note icon={CircleAlert} tone="warn" role="alert">
              {later.problem}
            </Note>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
