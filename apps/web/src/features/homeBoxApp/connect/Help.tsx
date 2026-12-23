/**
 * Help beside the step: Home's own answers at once, and a question of the person's own to their assistant, answered here.
 * It takes the place of “What you get” and gives it back when it closes: beside the card, under it on a narrow window, and
 * as a sheet on a phone. Nothing in it leads away from the page.
 */
import * as Dialog from '@radix-ui/react-dialog';
import type { StoryQuestion } from '@whombat/client/home-box-app';
import { storyLink } from '@whombat/client/home-box-app';
import type { ConnectorHelpHook, HelpLine } from '@whombat/client/home-box-app/react';
import { Check, Copy, ExternalLink, House, MapPin, SendHorizontal, Sparkles, X } from 'lucide-react';
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { copyText } from '../../../components/CopyButton';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Input } from '../../../components/Input';
import { useToast } from '../../../components/Toast';
import { useWebI18n } from '../../../i18n/provider';
import s from './Connect.module.css';
import { useConnectFrame, useConnectWords } from './frame';
import h from './Help.module.css';

export interface ConnectHelp extends ConnectorHelpHook<StoryQuestion> {
  /** The thread on that Whombat, for a new tab. */
  chatHref: (chat: NonNullable<HelpLine['chat']>) => string;
}
const HelpContext = createContext<ConnectHelp | null>(null);
export const ConnectHelpProvider = HelpContext.Provider;

/** The row under every step: the usual questions, and the assistant where there is one. */
export function Stuck() {
  const help = useContext(HelpContext);
  if (!help) return null;
  const { w, answers, assistant } = help;
  const asks = assistant.is === 'ready' || assistant.is === 'choose';
  if (!answers.length && !asks) return null;
  return (
    <div className={h.stuck} data-connect-stuck="" hidden={help.isOpen}>
      <p className={cx(s.small, s.mut)}>{w.stuck}</p>
      <div className={h.questions}>
        {answers.map((a) => (
          <button key={a.q} type="button" className={h.question} onClick={a.ask}>
            {a.q}
          </button>
        ))}
        {asks ? (
          <button type="button" className={h.question} onClick={help.open} data-connect-ask="">
            <Icon icon={Sparkles} size={15} />
            {assistant.ask}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const PHONE = '(max-width: 639px)';
const onPhone = (listener: () => void) => {
  const media = window.matchMedia?.(PHONE);
  media?.addEventListener('change', listener);
  return () => media?.removeEventListener('change', listener);
};
const isPhone = () => window.matchMedia?.(PHONE).matches ?? false;

/** `other` is what the panel takes the place of. Under a sheet it stays where it was. */
export function HelpBeside({ children: other }: { children: ReactNode }) {
  const help = useContext(HelpContext);
  const phone = useSyncExternalStore(onPhone, isPhone, () => false);
  const opener = useRef<HTMLElement | null>(null);
  const open = !!help?.isOpen;
  // The way back is the button that opened it.
  useEffect(() => {
    if (open) return;
    const at = opener.current;
    opener.current = null;
    if (at?.isConnected) at.focus();
  }, [open]);
  if (!help || !open) return other;
  const took = (at: HTMLElement | null) => {
    if (
      !opener.current &&
      document.activeElement instanceof HTMLElement &&
      !at?.contains(document.activeElement)
    )
      opener.current = document.activeElement;
  };
  if (!phone)
    return (
      <section
        className={cx(s.card, h.panel, s.pop)}
        aria-label={help.title}
        data-connect-help="beside"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          event.stopPropagation();
          help.close();
        }}
      >
        <Talk help={help} took={took} />
      </section>
    );
  return (
    <>
      {other}
      <Dialog.Root open onOpenChange={(next) => (next ? null : help.close())}>
        <Dialog.Portal>
          <Dialog.Overlay className={h.overlay} />
          <Dialog.Content
            className={cx(s.page, h.sheet)}
            aria-describedby={undefined}
            data-connect-help="sheet"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <Dialog.Title className={s.sr}>{help.title}</Dialog.Title>
            <div className={h.sheetBody}>
              <Talk help={help} took={took} />
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

function Talk({ help, took }: { help: ConnectHelp; took: (at: HTMLElement | null) => void }) {
  const { w, assistant, answers, log, gets } = help;
  const heading = useRef<HTMLHeadingElement>(null);
  const [exact, show] = useState(false);
  const said = new Set(log.map((l) => l.text));
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens
  useEffect(() => {
    took(heading.current?.parentElement?.parentElement ?? null);
    heading.current?.focus({ preventScroll: true });
  }, []);
  const asks = assistant.is === 'ready' || assistant.is === 'choose';
  return (
    <>
      <div className={h.head}>
        <span className={h.face} data-home={asks ? undefined : ''} aria-hidden="true">
          <Icon icon={asks ? Sparkles : House} size={17} />
        </span>
        <div className={h.headWords}>
          <h2 className={s.h3} ref={heading} tabIndex={-1}>
            {help.title}
          </h2>
          {asks && gets.line ? <p className={cx(s.small, s.mut)}>{gets.line}</p> : null}
        </div>
        <button type="button" className={h.close} aria-label={w.close} onClick={help.close}>
          <Icon icon={X} size={19} />
        </button>
      </div>
      <Log help={help} />
      <div className={h.questions}>
        {answers
          .filter((a) => !said.has(a.q))
          .map((a) => (
            <button
              key={a.q}
              type="button"
              className={h.question}
              onClick={() => {
                // An asked question leaves the row, and the focus must not go with it.
                heading.current?.focus({ preventScroll: true });
                a.ask();
              }}
            >
              {a.q}
            </button>
          ))}
      </div>
      {assistant.is === 'choose' ? (
        <fieldset className={h.choose}>
          <legend className={s.label}>{w.which}</legend>
          <div className={h.questions}>
            {assistant.choices.map((c) => (
              <button
                key={c.id}
                type="button"
                className={h.question}
                aria-pressed={c.picked}
                onClick={c.pick}
              >
                {c.picked ? <Icon icon={Check} size={15} /> : null}
                {c.name}
              </button>
            ))}
          </div>
        </fieldset>
      ) : null}
      {asks ? <Ask help={help} /> : null}
      {assistant.is === 'waiting' || (assistant.is === 'none' && assistant.text) ? (
        <p role="status" className={cx(s.small, s.mut)} data-connect-help-none={assistant.is}>
          {assistant.text}
        </p>
      ) : null}
      {asks ? (
        <div className={h.exact}>
          <button type="button" className={s.link} aria-expanded={exact} onClick={() => show(!exact)}>
            {w.gets.open}
          </button>
          {exact ? <pre data-connect-help-exact="">{gets.exact()}</pre> : null}
        </div>
      ) : null}
    </>
  );
}

function Log({ help }: { help: ConnectHelp }) {
  const { log, w } = help;
  const end = useRef<HTMLDivElement>(null);
  const last = log.at(-1);
  const stamp = `${log.length}:${last?.status ?? ''}:${last?.text.length ?? 0}`;
  useEffect(() => {
    if (stamp && log.length) end.current?.scrollIntoView?.({ block: 'nearest' });
  }, [stamp, log.length]);
  return (
    <div role="log" aria-live="polite" aria-label={help.title} className={h.log} hidden={!log.length}>
      {log.map((line) =>
        line.by === 'person' ? (
          <p key={line.id} className={h.me}>
            <span className={s.sr}>{line.who}: </span>
            {line.text}
          </p>
        ) : (
          <div key={line.id} className={cx(h.said, s.pop)} data-by={line.by} data-tone={line.tone}>
            <span className={s.sr}>{line.who}: </span>
            {line.text ? <p className={h.words}>{line.text}</p> : null}
            {line.status ? (
              <p className={cx(h.status, line.tone === 'busy' && h.writing)}>
                {line.tone === 'busy' ? (
                  <span className={h.dots} aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                ) : null}
                {line.status}
              </p>
            ) : null}
            {line.action ? <AnswerButtons of={line.action as StoryQuestion} close={help.close} /> : null}
            {line.again || line.chat ? (
              <div className={h.under}>
                {line.again ? (
                  <button type="button" className={s.button} onClick={line.again}>
                    {w.again}
                  </button>
                ) : null}
                {line.chat ? (
                  <a className={h.chat} href={help.chatHref(line.chat)} target="_blank" rel="noopener">
                    {w.chat}
                    <Icon icon={ExternalLink} size={14} />
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
        ),
      )}
      <div ref={end} />
    </div>
  );
}

/** What comes with one of Home's own answers: the maker's page, something to copy, or the way to the address field. */
function AnswerButtons({ of, close }: { of: StoryQuestion; close: () => void }) {
  const frame = useConnectFrame();
  const w = useConnectWords();
  const href = storyLink(of.link, frame?.now.address);
  const toAddress = of.toAddress ? frame?.toAddress : null;
  if (!href && !of.copy && !toAddress) return null;
  return (
    <div className={h.under}>
      {href && of.link ? (
        <a className={s.button} href={href} target="_blank" rel="noopener noreferrer">
          {of.link.label}
          <Icon icon={ExternalLink} size={16} />
        </a>
      ) : null}
      {of.copy ? <Copyable text={of.copy} /> : null}
      {toAddress ? (
        <button
          type="button"
          className={s.button}
          onClick={() => {
            // A sheet covers the field.
            if (isPhone()) close();
            setTimeout(toAddress, 0);
          }}
        >
          <Icon icon={MapPin} size={16} />
          {w.button.fillIn}
        </button>
      ) : null}
    </div>
  );
}

/** Something to copy exactly as it is; more than one line shows as such, with its button under it. */
export function Copyable({ text }: { text: string }) {
  const { t } = useWebI18n();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const lines = text.includes('\n');
  return (
    <>
      {lines ? <code className={s.code}>{text}</code> : null}
      <button
        type="button"
        className={cx(s.button, !lines && s.copy)}
        aria-label={lines ? undefined : `${t('common.copy')} · ${text}`}
        data-connect-copy=""
        onClick={() =>
          void copyText(text).then((ok) => (ok ? setCopied(true) : toast.show(t('common.copyDenied'))))
        }
      >
        {lines ? t('common.copy') : text}
        <Icon icon={copied ? Check : Copy} size={15} />
      </button>
      <span className={s.sr} role="status">
        {copied ? t('common.copied') : ''}
      </span>
    </>
  );
}

function Ask({ help }: { help: ConnectHelp }) {
  const { w, question, problem } = help;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const why = useRef<HTMLParagraphElement>(null);
  // At the foot of a full sheet the reason would open out of sight.
  useEffect(() => {
    if (problem) why.current?.scrollIntoView?.({ block: 'nearest' });
  }, [problem]);
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!help.canSend) return;
    help.send();
    // The button is off while an answer is on its way. The next question can be typed meanwhile.
    input.current?.focus({ preventScroll: true });
  };
  return (
    <form className={s.field} onSubmit={send} autoComplete="off">
      <div className={h.ask}>
        <Input
          ref={input}
          aria-label={w.label}
          aria-describedby={problem ? id : undefined}
          placeholder={w.placeholder}
          maxLength={600}
          value={question}
          invalid={!!problem}
          onChange={(event) => help.write(event.currentTarget.value)}
          data-connect-question=""
        />
        <button type="submit" className={cx(s.button, h.send)} aria-label={w.send} disabled={!help.canSend}>
          <Icon icon={SendHorizontal} size={18} />
        </button>
      </div>
      {problem ? (
        <p ref={why} id={id} role="status" className={cx(s.small, s.warn, h.why)}>
          {problem}
        </p>
      ) : null}
    </form>
  );
}
