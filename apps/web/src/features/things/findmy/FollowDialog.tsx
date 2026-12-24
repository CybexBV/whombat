/**
 * “Following Noor Visser” (docs/decisions/findmy-follow.md): Find My's own map of one person as the Mac shows it, looked
 * at every few seconds while this dialog is open. Its words are the shared view's: where Find My has them and how long
 * ago, when the map was looked at, that nothing got newer, and why it stopped. The picture turns pale once it is no
 * longer of now, and stays there after the end. Closing the dialog stops it.
 */
import { type FindMyPersonRow, findMyDeviceTimeZone, findMyFollowView } from '@whombat/client/hosts';
import { useFindMyFollow } from '@whombat/client/hosts/react';
import type { FindMyFollowMode } from '@whombat/core/domain';
import { useMemo, useState } from 'react';
import { Button } from '../../../components/Button';
import { Modal, ModalTitle } from '../../../components/Modal';
import { FIND_MY_FOLLOW_WORDS, FIND_MY_WORDS } from '../../../i18n/clientWords';
import { currentLocale } from '../../../i18n/provider';
import { useNow } from '../../messaging/useRoom';
import { StateCell } from '../parts';
import styles from '../Things.module.css';
import fm from './FindMy.module.css';

export function FollowDialog({
  burrow,
  serverId,
  server,
  person,
  mode,
  onShowExactly,
  onClose,
}: {
  burrow: string;
  serverId: string;
  /** The Mac's name as the page shows it. */
  server: string;
  person: FindMyPersonRow;
  mode: FindMyFollowMode | null | undefined;
  /** Show exactly instead, where Follow may not unlock the Mac. */
  onShowExactly: () => void;
  /** Closed, with why when it couldn't even start. */
  onClose: (problem?: string) => void;
}) {
  const now = useNow(1000);
  const timeZone = useMemo(findMyDeviceTimeZone, []);
  const follow = useFindMyFollow({ burrow, serverId, person: person.id, onRefused: onClose });
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const view = findMyFollowView({
    name: person.name,
    server,
    state: follow.state,
    last: follow.last,
    answeredAt: follow.answeredAt,
    now,
    lost: follow.lost,
    mode,
    timeZone,
    locale: currentLocale(),
  });
  const ended = view.kind === 'ended';
  const map = follow.map;
  const busy = !map && !ended;
  const ask = async () => {
    setAsking(true);
    setProblem(await follow.ask());
    setAsking(false);
  };
  return (
    <Modal open width="lg" onOpenChange={(o) => !o && onClose()}>
      <div className={fm.exactHead}>
        <ModalTitle className={styles.dialogTitle}>{view.title}</ModalTitle>
        {/* Said when the place changes, never at each look. */}
        <p className={fm.exactLine} role="status">
          {view.where ?? view.map}
        </p>
      </div>
      <div
        className={fm.exactBox}
        style={map && map.w > 0 && map.h > 0 ? { aspectRatio: `${map.w} / ${map.h}` } : undefined}
        aria-busy={busy || undefined}
      >
        {map ? (
          <img
            className={view.old ? `${fm.picture} ${fm.old}` : fm.picture}
            src={`data:image/${map.format};base64,${map.imageB64}`}
            alt={FIND_MY_FOLLOW_WORDS.alt(person.name)}
            draggable={false}
          />
        ) : busy ? (
          <span className={fm.spinner} aria-hidden="true" />
        ) : null}
      </div>
      <div className={fm.followFoot}>
        {view.where && view.map ? (
          <p>{view.old && !ended ? <StateCell tone="warn" text={view.map} /> : view.map}</p>
        ) : null}
        {view.more.map((line) => (
          <p key={line} role={ended ? 'status' : undefined}>
            {line}
          </p>
        ))}
        {ended ? null : <p>{FIND_MY_FOLLOW_WORDS.note}</p>}
        {problem ? (
          <p role="alert">
            <StateCell tone="warn" text={problem} />
          </p>
        ) : null}
      </div>
      <div className={styles.dialogActions}>
        {ended ? (
          <>
            {view.offerExact ? (
              <Button variant="secondary" onClick={onShowExactly}>
                {FIND_MY_WORDS.showExactly}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => onClose()}>
              {FIND_MY_WORDS.close}
            </Button>
            <Button variant="primary" disabled={asking} onClick={() => void ask()}>
              {FIND_MY_FOLLOW_WORDS.again}
            </Button>
          </>
        ) : (
          <>
            {view.canGoOn ? (
              <Button variant="primary" disabled={asking} onClick={() => void ask()}>
                {FIND_MY_FOLLOW_WORDS.more}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => onClose()}>
              {FIND_MY_FOLLOW_WORDS.stop}
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}
