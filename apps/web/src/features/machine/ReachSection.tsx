/**
 * Settings → Network and access → REACH (Whombat docs/decisions/whombat-link.md LNK-42, LNK-06; one-environment.md):
 * how this Whombat is reached, one row each, in the installer's words — Easy · Whombat Link in plain words (off with
 * the offer sentence, what it gives and Turn on; starting with the code and “Open app.whombat.com/link and enter
 * ABCD-EFGH”, asked again until it is on; on with Turn off, asked once; during the free month and while it ends also
 * Keep Whombat Link, the account site's page to subscribe; ending or ended with what still works), Open from anywhere
 * and Old address (the owner's switches while Link runs, each asked once before it goes off; own-address.md), and
 * Expert · Tailscale or Headscale with what to know (its full controls are the Overview's TAILSCALE). A box before Link
 * shows nothing. Every word is the client's `reachText` and `reachChoiceText` in the person's language; `linkRowView`,
 * `openRowView` and `oldAddressRowView` decide the rows.
 */
import {
  type LinkRowView,
  linkRowView,
  oldAddressRowView,
  openRowView,
  reachChoiceText,
  reachText,
  tailscaleRowView,
} from '@whombat/client/managed';
import { useId, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button, ButtonLink } from '../../components/Button';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { StatusDot } from '../../components/StatusDot';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import styles from '../settings/SettingsScreen.module.css';
import tw from '../settings/ThisWhombat.module.css';
import m from './Machine.module.css';
import { ReachMore } from './ReachMore';
import { type Reach, useNow, useReach } from './useReach';

/** Reach's words and the Easy and Expert choices', in the language the app speaks. */
function useReachWords() {
  const { tag } = useWebI18n();
  return { locale: tag, T: reachText(tag), C: reachChoiceText(tag) };
}

/** REACH, on a box's session; nothing on a box before Link. `onTailscale` goes to TAILSCALE, further down the page. */
export function ReachSection({ onTailscale }: { onTailscale?: () => void }) {
  const { session } = useAppServices();
  const reach = useReach(session);
  const id = useId();
  const { locale, T, C } = useReachWords();
  const r = reach.reach;
  if (!r) return null;
  const tailscale = tailscaleRowView(r.tailscale, locale);
  return (
    // `#reach`: a connection that needs a secure address links here.
    <section className={styles.section} aria-labelledby={id} id="reach" data-reach="">
      <SectionLabel as="h2" id={id}>
        {T.section}
      </SectionLabel>
      <div className={styles.card}>
        {r.link ? <LinkRow reach={reach} /> : null}
        <OpenRow reach={reach} />
        <OldAddressRow reach={reach} />
        {tailscale ? (
          <div className={styles.row} data-row="reach-tailscale">
            <StatusDot tone={tailscale.tone} size={8} label={null} />
            <span className={styles.rowMain}>
              <span className={m.reachKind}>{C.expert.label}</span>
              <span className={styles.rowTitle}>{T.tailscale.title}</span>
              <span className={styles.rowMeta}>
                {tailscale.title} · {tailscale.on ? T.tailscale.keyExpiry : C.expert.line}
              </span>
              {tailscale.on ? null : <ReachMore label={C.expert.more} points={C.expert.points} />}
            </span>
            {!tailscale.on && onTailscale ? (
              // Once Link ended Tailscale is the way in from away; while it ends, keeping Link is the main button.
              <Button
                variant={r.link?.state === 'ended' ? 'primary' : 'secondary'}
                size="sm"
                onClick={onTailscale}
              >
                {T.tailscale.turnOn}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** The Link row, its code while it starts, and Turn off asked once. */
export function LinkRow({ reach, offerLink = true }: { reach: Reach; offerLink?: boolean }) {
  const link = reach.reach?.link;
  const now = useNow(link?.state === 'starting' && !!link.pending);
  const [confirmOff, setConfirmOff] = useState(false);
  const { locale, T, C } = useReachWords();
  if (!link) return null;
  const v = linkRowView(link, {
    offerLink,
    now,
    locale,
    openFromAnywhere: reach.reach?.ownAddress?.reachable !== false,
  });
  const t = T.link;
  const action =
    v.action === 'on' || v.action === 'newCode' ? (
      <Button
        variant={v.action === 'newCode' ? 'primary' : 'secondary'}
        size="sm"
        disabled={reach.busy !== null}
        onClick={() => void reach.turnOn()}
      >
        {reach.busy === 'on' ? t.turningOn : v.action === 'newCode' ? t.newCode : t.turnOn}
      </Button>
    ) : v.action === 'off' || v.action === 'cancel' ? (
      <Button
        variant="secondary"
        size="sm"
        disabled={reach.busy !== null}
        onClick={() => (v.action === 'cancel' ? void reach.turnOff() : setConfirmOff(true))}
      >
        {v.action === 'cancel' ? t.cancel : reach.busy === 'off' ? t.turningOff : t.turnOff}
      </Button>
    ) : null;
  return (
    <>
      <div className={styles.row} data-row="link" data-link-state={v.state}>
        <StatusDot tone={v.tone} size={8} label={null} />
        <span className={styles.rowMain}>
          <span className={m.reachKind}>{C.easy.label}</span>
          <span className={styles.rowTitle} role="status">
            {v.title}
          </span>
          {v.code ? <LinkCodeLine view={v} /> : <span className={styles.rowMeta}>{v.meta}</span>}
          {v.more ? <ReachMore label={C.easy.more} points={C.easy.points} /> : null}
          {reach.error ? (
            <span className={styles.rowMeta} role="alert">
              {reach.error}
            </span>
          ) : null}
        </span>
        {v.keep || action ? (
          <span className={m.reachActions}>
            {v.keep ? (
              <ButtonLink variant="primary" size="sm" href={v.keep} target="_blank" rel="noopener noreferrer">
                {t.keep}
              </ButtonLink>
            ) : null}
            {action}
          </span>
        ) : null}
      </div>
      <Modal open={confirmOff} onOpenChange={(next) => setConfirmOff(next)} width="md">
        <div className={tw.dialog}>
          <div className={tw.dialogHead}>
            <ModalTitle className={tw.dialogTitle}>{t.offConfirm}</ModalTitle>
            <ModalDescription className={tw.dialogLead}>{t.offConfirmMeta}</ModalDescription>
          </div>
          <div className={tw.dialogActions}>
            <ModalClose asChild>
              <Button variant="secondary" size="lg">
                {t.cancel}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="lg"
              disabled={reach.busy !== null}
              onClick={() => void reach.turnOff().then((ok) => ok && setConfirmOff(false))}
            >
              {t.turnOff}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/**
 * Open from anywhere: the owner's switch, on its own row under Whombat Link while Link runs. Turning it off leaves
 * every device that isn't on Tailscale outside while it's away, this one too, so it asks first, as turning Link off
 * does. A change that didn't take is said where the person is looking: in the question while it is open.
 */
function OpenRow({ reach }: { reach: Reach }) {
  const id = useId();
  const [confirmOff, setConfirmOff] = useState(false);
  const [failed, setFailed] = useState(false);
  const { locale, T } = useReachWords();
  const v = openRowView(reach.reach, locale);
  if (!v) return null;
  const t = T.open;
  const set = async (on: boolean) => {
    setFailed(false);
    const ok = await reach.setOpen(on);
    setFailed(!ok);
    return ok;
  };
  return (
    <>
      <div className={styles.row} data-row="open" data-open={v.on ? 'on' : 'off'}>
        <StatusDot tone={v.tone} size={8} label={null} />
        <span className={styles.rowMain}>
          <span className={styles.rowTitle} id={`${id}-title`}>
            {v.title}
          </span>
          <span className={styles.rowMeta} id={`${id}-hint`}>
            {v.meta}
          </span>
          {failed && !confirmOff ? (
            <span className={styles.rowMeta} role="alert">
              {T.link.errors.failed}
            </span>
          ) : null}
        </span>
        <Toggle
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-hint`}
          checked={v.on}
          disabled={reach.openBusy}
          onCheckedChange={(next) => {
            if (next) {
              void set(true);
              return;
            }
            // A failure from an earlier try isn't this question's.
            setFailed(false);
            setConfirmOff(true);
          }}
        />
      </div>
      <Modal open={confirmOff} onOpenChange={(next) => setConfirmOff(next)} width="md">
        <div className={tw.dialog}>
          <div className={tw.dialogHead}>
            <ModalTitle className={tw.dialogTitle}>{t.offConfirm}</ModalTitle>
            <ModalDescription className={tw.dialogLead}>{t.offConfirmMeta}</ModalDescription>
          </div>
          {failed ? (
            <span className={tw.dialogNote} role="alert">
              {T.link.errors.failed}
            </span>
          ) : null}
          <div className={tw.dialogActions}>
            <ModalClose asChild>
              <Button variant="secondary" size="lg">
                {T.link.cancel}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="lg"
              disabled={reach.openBusy}
              onClick={() => void set(false).then((ok) => ok && setConfirmOff(false))}
            >
              {T.link.turnOff}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/**
 * Old address: the owner's switch that closes the box's own address, under Open from anywhere. Closing it can shut out
 * whoever signs in only there, so it asks first and says how many; opening it again asks nothing. A change that didn't
 * take is said where the person is looking, as Open from anywhere does.
 */
function OldAddressRow({ reach }: { reach: Reach }) {
  const id = useId();
  const [confirmClose, setConfirmClose] = useState(false);
  const [failed, setFailed] = useState(false);
  const { locale, T } = useReachWords();
  const v = oldAddressRowView(reach.reach, locale);
  if (!v) return null;
  const set = async (closed: boolean) => {
    setFailed(false);
    const ok = await reach.setClosed(closed);
    setFailed(!ok);
    return ok;
  };
  return (
    <>
      <div className={styles.row} data-row="old-address" data-old-address={v.open ? 'on' : 'off'}>
        <StatusDot tone={v.tone} size={8} label={null} />
        <span className={styles.rowMain}>
          <span className={styles.rowTitle} id={`${id}-title`}>
            {v.title}
          </span>
          <span className={styles.rowMeta} id={`${id}-hint`}>
            {v.meta}
          </span>
          {failed && !confirmClose ? (
            <span className={styles.rowMeta} role="alert">
              {T.link.errors.failed}
            </span>
          ) : null}
        </span>
        <Toggle
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-hint`}
          checked={v.open}
          disabled={reach.closedBusy}
          onCheckedChange={(next) => {
            if (next) {
              void set(false);
              return;
            }
            // A failure from an earlier try isn't this question's.
            setFailed(false);
            setConfirmClose(true);
          }}
        />
      </div>
      <Modal open={confirmClose} onOpenChange={(next) => setConfirmClose(next)} width="md">
        <div className={tw.dialog}>
          <div className={tw.dialogHead}>
            <ModalTitle className={tw.dialogTitle}>{v.confirm.title}</ModalTitle>
            <ModalDescription className={tw.dialogLead}>{v.confirm.body}</ModalDescription>
            {v.confirm.shutOut ? (
              <p className={tw.dialogLead} data-shut-out="">
                {v.confirm.shutOut}
              </p>
            ) : null}
          </div>
          {failed ? (
            <span className={tw.dialogNote} role="alert">
              {T.link.errors.failed}
            </span>
          ) : null}
          <div className={tw.dialogActions}>
            <ModalClose asChild>
              <Button variant="secondary" size="lg">
                {T.link.cancel}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="lg"
              disabled={reach.closedBusy}
              onClick={() => void set(true).then((ok) => ok && setConfirmClose(false))}
            >
              {v.confirm.close}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/** “Open app.whombat.com/link and enter ABCD-EFGH.” with the code big enough to read across a room, and the time left. */
export function LinkCodeLine({ view }: { view: LinkRowView }) {
  const code = view.code;
  const { T } = useReachWords();
  if (!code) return null;
  const t = T.link;
  return (
    <>
      <span className={styles.rowMeta}>
        Open{' '}
        <a href={code.url} target="_blank" rel="noopener noreferrer">
          {code.where}
        </a>{' '}
        and enter
      </span>
      <span className={m.linkCode} data-testid="whombat-link-box-code">
        {code.code}
      </span>
      <span className={styles.rowMeta}>{code.left ? t.left(code.left) : t.codeOver}</span>
    </>
  );
}
