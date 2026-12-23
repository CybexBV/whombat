/**
 * What the page around a setup knows and does for it: which connector this is, its steps and Home's own answers, the help
 * beside it, and where a person goes from here. A setup only says where it is. Without a page around it (its own tests)
 * a setup shows no steps and offers no help.
 */

import {
  type ConnectorPage,
  type ConnectorPageWords,
  type ConnectorStory,
  connectorPageWords,
  storyStepAt,
} from '@whombat/client/home-box-app';
import type { HomeConnectorStep } from '@whombat/core';
import { LoaderCircle, type LucideIcon } from 'lucide-react';
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { useWebI18n } from '../../../i18n/provider';
import s from './Connect.module.css';
import { Stuck } from './Help';

/** Where the person is, for Home's own answers and for what the assistant hears. */
export interface StepAt {
  step: HomeConnectorStep;
  /** Home’s fixed word for why the last try failed. */
  problem?: string | null | undefined;
  /** The device being connected, for a link to its own page. Never leaves this page. */
  address?: string | null | undefined;
  /** The person is asked whether what answered is theirs, so that is the question they have. */
  mine?: boolean | undefined;
}

export interface ConnectFrame {
  family: string;
  name: string;
  page: ConnectorPage | null;
  story: ConnectorStory | null;
  now: StepAt;
  at: (step: StepAt) => void;
  /** Puts the cursor in the address field; null where the step has none. */
  toAddress: (() => void) | null;
  /** The page's address field, while there is one. */
  setAddressField: (focus: (() => void) | null) => void;
}
const Frame = createContext<ConnectFrame | null>(null);
export const ConnectFrameProvider = Frame.Provider;
export const useConnectFrame = () => useContext(Frame);

export function useConnectWords(): ConnectorPageWords {
  return connectorPageWords(useWebI18n().tag);
}

export function Button({
  children,
  icon,
  after,
  primary,
  label,
  className,
  ...rest
}: Omit<ComponentProps<'button'>, 'type'> & {
  icon?: LucideIcon | undefined;
  /** At the end, such as the arrow of a link that opens a new tab. */
  after?: LucideIcon | undefined;
  primary?: boolean | undefined;
  /** What a screen reader hears where the words alone don't say which one it is. */
  label?: string | undefined;
}) {
  return (
    <button
      type="button"
      className={cx(s.button, primary && s.primary, className)}
      aria-label={label}
      {...rest}
    >
      {icon ? <Icon icon={icon} size={17} /> : null}
      {children}
      {after ? <Icon icon={after} size={16} /> : null}
    </button>
  );
}

/** A quiet button in the text's own size, with its icon before it. */
export function LinkButton({
  children,
  icon,
  className,
  ...rest
}: Omit<ComponentProps<'button'>, 'type'> & { icon?: LucideIcon | undefined }) {
  return (
    <button type="button" className={cx(s.link, className)} {...rest}>
      {icon ? <Icon icon={icon} size={16} /> : null}
      {children}
    </button>
  );
}

/** A sentence with its icon: what Home saw, what to do first, or what went wrong. */
export function Note({
  icon,
  title,
  children,
  tone,
  role,
  data,
}: {
  icon: LucideIcon;
  title?: ReactNode;
  children?: ReactNode;
  tone?: 'plain' | 'warn' | 'ok';
  role?: 'alert' | 'status';
  data?: string;
}) {
  return (
    <div className={s.note} data-tone={tone} role={role} data-connect-note={data}>
      <Icon icon={icon} size={19} />
      <div>
        {title ? <h3 className={s.h3}>{title}</h3> : null}
        {children ? <p className={title ? cx(s.small, s.mut) : undefined}>{children}</p> : null}
      </div>
    </div>
  );
}

export function Busy({ children }: { children: ReactNode }) {
  return (
    <p role="status" className={s.note}>
      <Icon icon={LoaderCircle} size={19} className={s.spin} />
      <span>{children}</span>
    </p>
  );
}

function Steps({
  story,
  step,
  lit,
}: {
  story: ConnectorStory;
  step: HomeConnectorStep;
  lit: readonly string[] | undefined;
}) {
  const at = storyStepAt(story, step, lit);
  return (
    <ol
      className={s.steps}
      style={{ '--steps': story.steps.length } as CSSProperties}
      data-connect-steps={at}
    >
      {story.steps.map(({ label }, i) => (
        <li
          key={label}
          data-at={i < at ? 'done' : i === at ? 'now' : 'next'}
          aria-current={i === at ? 'step' : undefined}
        >
          <span>
            {i + 1}. {label}
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The one card where everything about connecting happens: its title, the connector's steps, the step itself and Home's
 * own answers under it. `id` changes with the step, and then the title takes the focus, never a button that saves.
 */
export function StepCard({
  id,
  title,
  step,
  problem,
  address,
  mine,
  busy,
  children,
  steps = true,
  lit,
  quiet = false,
  focus = false,
  data,
  className,
}: StepAt & {
  id: string;
  title: ReactNode;
  busy?: boolean | undefined;
  /** This step puts the focus somewhere itself, such as a form that opens on its first field. */
  quiet?: boolean;
  /** It takes the place of something the person was reading, so it starts at its title too. */
  focus?: boolean;
  /** False where the steps say nothing: what is connected already, or a setting of it. */
  steps?: boolean;
  /** Which of the connector's own steps this is, where `step` alone doesn't say: the first of these keys it has. */
  lit?: readonly string[] | undefined;
  children: ReactNode;
  data?: Readonly<Record<`data-${string}`, string | undefined>>;
  className?: string | undefined;
}) {
  const frame = useConnectFrame();
  const at = frame?.at;
  useLayoutEffect(() => at?.({ step, problem, address, mine }), [at, step, problem, address, mine]);
  const heading = useRef<HTMLHeadingElement>(null);
  const before = useRef(focus ? null : id);
  useEffect(() => {
    if (before.current !== id && !quiet) heading.current?.focus();
    before.current = id;
  }, [id, quiet]);
  return (
    <section className={cx(s.card, className)} aria-busy={busy} data-connect-card={id} {...data}>
      <h2 className={s.h2} ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {steps && frame?.story ? <Steps story={frame.story} step={step} lit={lit} /> : null}
      {children}
      {frame ? <Stuck /> : null}
    </section>
  );
}

/** One of several things on a card, with its own heading. */
export function Part({ title, children, data }: { title?: ReactNode; children: ReactNode; data?: string }) {
  return (
    <div className={s.part} data-connect-part={data}>
      {title ? <h3 className={s.h3}>{title}</h3> : null}
      {children}
    </div>
  );
}
