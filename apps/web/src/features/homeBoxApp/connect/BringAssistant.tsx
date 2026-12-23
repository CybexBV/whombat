/**
 * Choosing a Whombat of one's own for a home, and what it is connected to coming along: listed before the yes, on by
 * default, each can be left out. One press and one touch of the passkey; then what came, what still needs a step and
 * Undo. Where nothing can come along (an older box, someone who isn't the owner) choosing stays the one press it was.
 */
import { type BringItem, bringAlongWords, fillWords } from '@whombat/client/home-box-app';
import { type BringAlongHook, homeAgentLinkWords } from '@whombat/client/home-box-app/react';
import { ArrowLeft, CircleAlert, CircleCheck, KeyRound, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Toggle } from '../../../components/Toggle';
import { useWebI18n } from '../../../i18n/provider';
import { BringRun, type OpenBringWay } from './Bring';
import b from './Bring.module.css';
import { logoOfFamily } from './bring';
import s from './Connect.module.css';
import { Button, LinkButton, Note, useConnectWords } from './frame';
import { LogoTile } from './LogoTile';

type Line = BringAlongHook['list'][number];
const needsTouch = (line: Line) =>
  line.picked && line.all.some((i: BringItem) => i.is === 'comes' && i.login !== 'none');

export function BringAssistant({
  bring,
  home,
  whombat,
  assistant,
  choose,
  openWay,
  leave,
}: {
  bring: BringAlongHook;
  home: string;
  /** The Whombat's name, and its assistant's. */
  whombat: string;
  assistant: string;
  /** Makes this Whombat the home's assistant. */
  choose: () => Promise<boolean>;
  openWay: OpenBringWay;
  leave: () => void;
}) {
  const { tag } = useWebI18n();
  const w = bringAlongWords(tag);
  const words = useConnectWords();
  const link = homeAgentLinkWords(tag);
  const names = { assistant, whombat, name: whombat };
  const [later, setLater] = useState(true);
  const [alone, setAlone] = useState<'busy' | 'done' | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { phase, rows, list, reading } = bring;
  const going = rows.length > 0 || phase === 'asking' || phase === 'touch' || phase === 'running';
  const ready = phase === 'done' && rows.length > 0;
  const stage = alone === 'done' || ready ? 'ready' : going ? 'going' : 'ask';
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stage is read from its title
  useEffect(() => {
    heading.current?.focus();
  }, [stage]);
  const picked = list.filter((l) => l.picked);
  const only = async () => {
    setAlone('busy');
    setAlone((await choose()) ? 'done' : null);
  };
  return (
    <div className={s.page} data-connect-bring-assistant={stage}>
      <div>
        <LinkButton icon={ArrowLeft} onClick={leave} data-connect-bring-back="">
          {link.title}
        </LinkButton>
      </div>
      <section className={s.card} aria-busy={reading}>
        <div className={b.head}>
          <span className={b.face} aria-hidden="true">
            <Icon icon={Sparkles} size={27} />
          </span>
          <div>
            <h1 className={b.title} ref={heading} tabIndex={-1}>
              {fillWords(stage === 'ready' ? words.assistant.ready : words.assistant.title, {
                ...names,
                home,
              })}
            </h1>
            <p className={s.mut}>
              {stage === 'ready'
                ? alone === 'done'
                  ? words.assistant.alone
                  : bring.done
                : fillWords(words.assistant.lives, names)}
            </p>
          </div>
        </div>
        {going ? (
          <BringRun bring={ready ? { ...bring, done: null, close: leave } : bring} open={openWay} />
        ) : stage === 'ready' ? null : reading ? (
          <div role="status" aria-label={w.reading} className={b.waiting}>
            <p className={s.mut}>{w.reading}</p>
            <span />
            <span />
            <span />
          </div>
        ) : bring.failed ? (
          <>
            <Note icon={CircleAlert} tone="warn" role="alert">
              {w.readFailed}
            </Note>
            <div>
              <Button onClick={bring.look}>{w.lookAgain}</Button>
            </div>
          </>
        ) : list.length ? (
          <Listed bring={bring} />
        ) : (
          <Note icon={CircleCheck}>{w.none}</Note>
        )}
        {bring.problem && !going ? (
          <Note icon={CircleAlert} tone="warn" role="alert" data="bring-problem">
            {bring.problem}
          </Note>
        ) : null}
        {stage === 'ask' ? (
          <>
            {list.length ? (
              <div className={cx(s.part, s.know)}>
                <p>{w.stays}</p>
                <label className={b.switch} htmlFor="connect-bring-later">
                  <span>{w.later}</span>
                  <Toggle id="connect-bring-later" checked={later} onCheckedChange={setLater} />
                </label>
              </div>
            ) : null}
            <div className={s.actions}>
              {picked.length ? (
                <Button
                  primary
                  icon={picked.some(needsTouch) ? KeyRound : undefined}
                  disabled={bring.busy || alone === 'busy'}
                  onClick={() => bring.start({ on: later, first: choose })}
                  data-connect-bring-start=""
                >
                  {fillWords(w.use, names)}
                </Button>
              ) : null}
              <Button
                primary={!picked.length && !reading}
                disabled={bring.busy || alone === 'busy'}
                onClick={() => void only()}
                data-connect-bring-only=""
              >
                {fillWords(picked.length || reading ? w.only : link.use, names)}
              </Button>
            </div>
            {picked.some(needsTouch) ? <p className={cx(s.small, s.mut)}>{w.passkey}</p> : null}
          </>
        ) : null}
        {ready ? <p className={cx(s.small, s.soft)}>{w.own}</p> : null}
        {alone === 'done' ? (
          <div className={s.actions}>
            <Button primary onClick={leave}>
              {words.done.button}
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

/** One line a connection, ticked when it can come. What needs a step first says which; what is here already says so. */
function Listed({ bring, titled = true }: { bring: BringAlongHook; titled?: boolean }) {
  const { w, list } = bring;
  return (
    <div className={s.part}>
      {titled ? <h2 className={s.h2}>{w.title}</h2> : null}
      <ul className={s.lines}>
        {list.map((line) => {
          const can = line.is === 'comes';
          const row = (
            <>
              <LogoTile
                logo={logoOfFamily(line.directory)}
                size={40}
                className={can && line.picked ? undefined : b.out}
              />
              <span className={s.words}>
                <b>{line.title}</b>
                <small>{line.handled && can ? `${line.line} · ${w.is.handled}` : line.line}</small>
              </span>
            </>
          );
          return (
            <li key={line.connection} data-connect-bring-line={line.is}>
              {can ? (
                <label className={b.pick}>
                  {row}
                  <input
                    type="checkbox"
                    checked={line.picked}
                    disabled={bring.busy}
                    onChange={(event) => line.pick(event.currentTarget.checked)}
                  />
                </label>
              ) : (
                <div className={b.pick} data-off="">
                  {row}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** On the assistant's page, once a Whombat is chosen: whether later connections come too, and what could come now. */
export function BringChosen({
  bring,
  openWay,
  className,
}: {
  bring: BringAlongHook;
  openWay: OpenBringWay;
  className?: string | undefined;
}) {
  const { w, list, rows, phase } = bring;
  if (bring.access !== 'ready' || bring.on === null) return null;
  const going = rows.length > 0 || phase === 'asking' || phase === 'touch' || !!bring.problem;
  const can = list.some((l) => l.is === 'comes');
  const waits = list.some((l) => l.is === 'step');
  return (
    <section className={cx(s.page, className)} data-connect-bring-chosen="">
      <div className={s.card}>
        <div className={b.switch}>
          <div>
            <h2 className={s.h2} id="connect-bring-title">
              {w.title}
            </h2>
            <p className={cx(s.small, s.mut)}>{w.later}</p>
          </div>
          <Toggle
            checked={bring.on}
            onCheckedChange={bring.setOn}
            aria-labelledby="connect-bring-title"
            data-connect-bring-on=""
          />
        </div>
        {going ? (
          <BringRun bring={bring} open={openWay} />
        ) : bring.reading ? (
          <p role="status" className={cx(s.small, s.mut)}>
            {w.reading}
          </p>
        ) : bring.failed ? (
          <div className={s.actions}>
            <p className={cx(s.small, s.warn)}>{w.readFailed}</p>
            <Button onClick={bring.look}>{w.lookAgain}</Button>
          </div>
        ) : can || waits ? (
          <>
            <Listed bring={bring} titled={false} />
            {list.some((l) => l.picked) ? (
              <div className={s.actions}>
                <Button
                  primary
                  icon={list.some(needsTouch) ? KeyRound : undefined}
                  disabled={bring.busy}
                  onClick={() => bring.start()}
                >
                  {w.bring}
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <p className={cx(s.small, s.mut)}>{list.length ? w.allHere : w.none}</p>
        )}
      </div>
    </section>
  );
}
