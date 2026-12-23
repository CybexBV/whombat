/** It is connected: what came in, how to take it back while that is possible, and what to do with it now. */
import type { StoryAfter } from '@whombat/client/home-box-app';
import { fillWords } from '@whombat/client/home-box-app';
import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useRef } from 'react';
import { AfterList } from './After';
import s from './Connect.module.css';
import { Button, useConnectFrame, useConnectWords } from './frame';
import { LogoTile } from './LogoTile';

/** Opens a suggestion's place in Home. `camera`: the one just connected. */
export type OpenAfter = (one: StoryAfter, camera?: string | null) => void;
const AfterContext = createContext<OpenAfter | null>(null);
export const OpenAfterProvider = AfterContext.Provider;
export const useOpenAfter = () => useContext(AfterContext);

export function ConnectedCard({
  name,
  title,
  after = true,
  camera,
  close,
  children,
  data,
}: {
  name: string;
  /** Left out: “… is connected”. */
  title?: string | undefined;
  /** Whether there is something new to do something with. */
  after?: boolean;
  camera?: string | null;
  close: () => void;
  children?: ReactNode;
  data?: Readonly<Record<`data-${string}`, string | undefined>>;
}) {
  const w = useConnectWords();
  const frame = useConnectFrame();
  const open = useOpenAfter();
  const at = frame?.at;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => at?.({ step: 'done' }), [at]);
  useEffect(() => heading.current?.focus(), []);
  const list = after && open ? (frame?.story?.after ?? []) : [];
  return (
    <section className={s.card} data-connect-card="done" {...data}>
      <div className={s.big}>
        {frame?.page ? <LogoTile logo={frame.page.logo} size={76} done /> : null}
        <h1 ref={heading} tabIndex={-1}>
          {title ?? fillWords(w.done.title, { name })}
        </h1>
      </div>
      {children ? <div className={s.came}>{children}</div> : null}
      {list.length ? (
        <div className={s.part}>
          <h2 className={s.h2}>{w.title.after}</h2>
          <AfterList list={list} open={(one) => open?.(one, camera)} />
          <p className={`${s.small} ${s.mut}`}>{w.done.checks}</p>
        </div>
      ) : null}
      <div className={s.actions}>
        <Button primary={!list.length && after} onClick={close}>
          {w.done.button}
        </Button>
      </div>
    </section>
  );
}
