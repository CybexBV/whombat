/**
 * Signing an online account in from Settings on the web (Home API 2.41, `online.signIn`): a sheet that asks the Home
 * box for a short code, shows the provider's page and the code, and checks only when the owner presses Check now.
 *
 * The page is the one the contract allows for the provider, shown as words, with a link the owner opens themselves;
 * nothing opens by itself. The code shows only while the sign-in holds and only in this sheet: it is never copied,
 * kept or announced as it changes, and it goes when the sign-in ends, is cancelled, runs out or the session changes.
 * Closing the sheet while a code shows cancels the sign-in.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords as fill,
  type HomeOnlineSignInSaid,
  type HomeOnlineSignInWords,
  homeOnlineSignInCheckIn,
  homeOnlineSignInHost,
  homeOnlineSignInLeft,
  homeOnlineSignInSaidText,
  homeOnlineSignInSpelled,
  homeOnlineSignInText,
  homeOnlineWords,
} from '@whombat/client/home-box-app';
import type { HomeOnlineSignInFor, useHomeOnlineSignIn } from '@whombat/client/home-box-app/react';
import { CircleAlert, CircleCheck, ExternalLink, Hourglass, KeyRound, ShieldCheck } from 'lucide-react';
import type { RefObject } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import hs from '../homeBox/Household.module.css';
import c from '../homeBox/HouseholdCameras.module.css';
import { Button, Notice, Sheet } from '../homeBox/householdParts';
import x from './HomeOnlineSignIn.module.css';

export type HomeOnlineSignInFlow = ReturnType<typeof useHomeOnlineSignIn>;

/** What the flow says now, for this account: a problem as an alert, how it goes as a status. */
export function homeOnlineSignInSaid(
  said: HomeOnlineSignInSaid | null,
  account: HomeOnlineSignInFor,
  now: number,
  o: HomeViewOptions,
): { alert: boolean; text: string } | null {
  return said ? homeOnlineSignInSaidText(said, account, now, o) : null;
}

/** The sheet for one account's sign-in. */
export function HomeOnlineSignInSheet({
  account,
  flow,
  w,
  o,
  reading,
  returnTo,
  onClose,
}: {
  account: HomeOnlineSignInFor;
  flow: HomeOnlineSignInFlow;
  w: HomeOnlineSignInWords;
  o: HomeViewOptions;
  /** The accounts are being read: a start waits, so it names the revision as it is now. */
  reading: boolean;
  returnTo?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const { state, now } = flow;
  const text = homeOnlineSignInText(account, o);
  const provider = homeOnlineWords(o.locale).providers[account.provider];
  const mine = state.for?.account === account.account;
  const code = mine && state.step === 'code' ? state.code : null;
  const said = mine && (state.step === 'ready' || state.step === 'code') ? state.said : null;
  const shown = homeOnlineSignInSaid(said, account, now, o);
  const starting = mine && state.step === 'starting';
  const checking = code !== null && state.step === 'code' && state.checking;
  const cancelling = mine && state.step === 'cancelling';
  const checkIn = code ? homeOnlineSignInCheckIn(code, now) : 0;
  // Closing while a code shows cancels the sign-in: the owner is done with it. A start under way finishes first.
  const close = () => {
    if (starting) return;
    if (code) void flow.cancel();
    onClose();
  };
  return (
    <Sheet
      open
      onClose={close}
      title={text.title}
      returnTo={returnTo}
      data="online-sign-in"
      actions={
        code ? (
          <>
            <Button onClick={close} disabled={cancelling}>
              {w.act.cancel}
            </Button>
            <Button primary onClick={() => void flow.check()} disabled={!flow.mayCheck}>
              {checking ? w.act.sending : w.act.check}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={close} disabled={starting}>
              {w.act.close}
            </Button>
            <Button
              primary
              icon={KeyRound}
              onClick={() => void flow.start(account)}
              disabled={!flow.mayStart || reading || starting || cancelling}
            >
              {starting ? w.act.sending : said ? w.act.startAgain : w.act.start}
            </Button>
          </>
        )
      }
    >
      {code ? (
        <div className={x.flow} data-online-sign-in-code="">
          <ol className={x.steps}>
            <li className={x.step}>
              <span className={x.stepTitle}>{w.code.page}</span>
              <span className={x.page} data-online-sign-in-page="">
                {code.verification}
              </span>
              <a
                className={cx(hs.button, x.open)}
                href={code.verification}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
              >
                {fill(w.act.open, { host: homeOnlineSignInHost(code.verification) })}
                <Icon icon={ExternalLink} size={16} />
              </a>
              <span className={x.hint}>{fill(w.code.openHint, { provider })}</span>
            </li>
            <li className={x.step}>
              <span className={x.stepTitle}>{w.code.enter}</span>
              {/* Shown big and spaced for the eye; a screen reader hears it letter by letter. */}
              <span className={x.code} aria-hidden="true" data-online-sign-in-user-code="">
                {code.userCode}
              </span>
              <span className={x.srOnly}>{homeOnlineSignInSpelled(code.userCode, o)}</span>
              <span className={x.hint}>
                {fill(w.code.expiresIn, { left: homeOnlineSignInLeft(code.expires, now) })}
              </span>
            </li>
            <li className={x.step}>
              <span className={x.stepTitle}>{fill(w.code.afterYes, { provider })}</span>
              {checkIn > 0 ? (
                <span className={x.hint} data-online-sign-in-check-in={checkIn}>
                  {w.code.checkIn(checkIn, { count: checkIn })}
                </span>
              ) : null}
            </li>
          </ol>
          {shown ? (
            <Notice
              icon={shown.alert ? CircleAlert : Hourglass}
              role={shown.alert ? 'alert' : 'status'}
              data={`online-sign-in-${said?.kind ?? ''}`}
            >
              {shown.text}
            </Notice>
          ) : null}
          <p className={x.trust}>{fill(w.code.trust, { provider })}</p>
        </div>
      ) : (
        <div className={x.flow} data-online-sign-in-start="">
          <p className={c.status}>{text.intro}</p>
          <ul className={x.facts}>
            <li>{text.asks}</li>
            <li>{w.sheet.readOnly}</li>
            <li>{w.sheet.home}</li>
          </ul>
          {starting || cancelling ? (
            <p className={c.status} role="status">
              {fill(starting ? w.status.starting : w.status.cancelling, { provider })}
            </p>
          ) : shown ? (
            <Notice
              icon={shown.alert ? CircleAlert : CircleCheck}
              role={shown.alert ? 'alert' : 'status'}
              data={`online-sign-in-${said?.kind ?? ''}`}
            >
              {shown.text}
            </Notice>
          ) : (
            <Notice icon={ShieldCheck} data="online-sign-in-trust">
              {fill(w.code.trust, { provider })}
            </Notice>
          )}
        </div>
      )}
    </Sheet>
  );
}
