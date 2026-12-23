/**
 * Learning devices is available from Settings and from the question on a found device. From Home API 2.21 it also lists
 * the connectors built for this home, with their versions, a repair and putting back a version that worked.
 */
import { homeBoxWords } from '@whombat/client/home-box';
import {
  calledWords,
  type DiscoveredDevice,
  type HomeTeaching,
  homeBrandLabel,
  type TeachingAction,
  type TeachingPanel,
} from '@whombat/client/home-box-app';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  History,
  Info,
  KeyRound,
  type LucideIcon,
  Minus,
  Plug,
  Plus,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Button, ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { Toggle } from '../../components/Toggle';
import { useLocaleWords } from '../../i18n/localeWords';
import { HomeBrandMark } from './HomeBrandMark';
import ds from './HomeDiscovery.module.css';
import h from './HomeSection.module.css';
import s from './HomeTeaching.module.css';

type Rooms = readonly { id: string; name: string }[];

type Group = NonNullable<TeachingPanel['groups']>[number];
type Row = Group['rows'][number];

function Action({ action, busy }: { action: TeachingAction; busy: boolean }) {
  return (
    <Button size="sm" disabled={busy || action.disabled} onClick={action.run} aria-label={action.spoken}>
      {action.label}
    </Button>
  );
}

/** The dialogs' and pages' heading icons. */
const PANEL_ICONS: Partial<Record<TeachingPanel['kind'], LucideIcon>> = {
  signin: KeyRound,
  setup: Plug,
  restore: History,
  connector: History,
  permissions: ShieldCheck,
};

/** A short question over the page that opened it; everything else gets its own page. */
const DIALOGS: ReadonlySet<TeachingPanel['kind']> = new Set(['ask', 'signin', 'setup', 'repair', 'restore']);
/** Dialogs whose own Cancel already steps back: no second Back in the heading. */
const CANCELLED: ReadonlySet<TeachingPanel['kind']> = new Set(['ask', 'repair', 'restore']);

function RowWords({ row }: { row: Row }) {
  return (
    <>
      {row.tone === 'new' || row.tone === 'gone' ? (
        <Icon icon={row.tone === 'new' ? Plus : Minus} size={15} className={s.mark} />
      ) : null}
      <span className={cx(h.tx, s.words)}>
        <b>{row.label}</b>
        {row.note ? <small className={row.tone === 'warn' ? s.warn : undefined}>{row.note}</small> : null}
      </span>
      {row.value ? <span className={cx(h.val, s.value)}>{row.value}</span> : null}
    </>
  );
}

/** Rows that open a page, carry a command or a line of their own: a list. Plain readings stay a description list. */
function GroupRows({ group, busy }: { group: Group; busy: boolean }) {
  if (!group.rows.some((row) => row.open || row.action || row.note || row.tone))
    return (
      <dl className={s.readings}>
        {group.rows.map((row) => (
          <div key={row.label} className={h.lr}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    );
  return (
    <ul className={s.rows}>
      {group.rows.map((row) => (
        <li key={row.label}>
          {row.open ? (
            <button
              type="button"
              className={cx(h.lr, h.click, s.open)}
              disabled={busy}
              onClick={row.open}
              aria-label={[row.label, row.value, row.note].filter(Boolean).join(', ')}
            >
              <RowWords row={row} />
              <Icon icon={ChevronRight} />
            </button>
          ) : (
            <div className={cx(h.lr, row.action && s.acted)}>
              <RowWords row={row} />
              {row.action ? <Action action={row.action} busy={busy} /> : null}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function LearningRow({ teaching }: { teaching: HomeTeaching }) {
  const { settings, busy, hint } = teaching;
  return (
    <button
      type="button"
      className={cx(h.card, h.ch, h.click, s.learning)}
      disabled={busy || settings.disabled}
      onClick={settings.run}
      aria-label={settings.label}
    >
      <span className={h.ic}>
        <Icon icon={Sparkles} size={18} />
      </span>
      <span className={h.tx}>
        <b>{settings.label}</b>
        <small>{hint}</small>
      </span>
      <Icon icon={ChevronRight} />
    </button>
  );
}

export function TeachingEntry({
  teaching,
  items,
}: {
  teaching: HomeTeaching;
  items: readonly DiscoveredDevice[];
}) {
  const { current, busy, teach, ask } = teaching;
  return (
    <>
      <LearningRow teaching={teaching} />
      {current ? (
        <button
          type="button"
          className={cx(s.resume, h.click)}
          disabled={busy || current.disabled}
          onClick={current.run}
        >
          {current.label}
          <Icon icon={ChevronRight} />
        </button>
      ) : null}
      {items.length > 0 ? (
        <section className={cx(h.card, s.entry)} data-home-teaching="">
          {items.map((item) => (
            <div key={item.id} className={ds.itemRow} data-home-discovered={item.id}>
              <HomeBrandMark brand={item.brand} kind={item.deviceKind} called={calledWords([item])} tile />
              <div className={h.tx}>
                <b>{item.name}</b>
                <small>
                  {homeBrandLabel(item.brand)}
                  {item.via !== 'usb' ? (
                    <>
                      {' '}
                      · <span className={h.mono}>{item.address}</span>
                    </>
                  ) : null}
                </small>
              </div>
              <Button
                size="sm"
                variant="primary"
                aria-label={`${teach}, ${item.name}`}
                disabled={busy}
                onClick={() => ask(item)}
              >
                {teach}
              </Button>
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}

function LearningSettings({
  settings,
  busy,
  inline,
}: {
  inline: boolean;
  settings: NonNullable<TeachingPanel['settings']>;
  busy: boolean;
}) {
  const { title, learning, hint, on, toggle, ai, account, action } = settings;
  const { readings } = useLocaleWords(homeBoxWords);
  return (
    <section className={h.card}>
      {inline ? <h2 className={cx(h.ch, ds.groupTitle)}>{title}</h2> : null}
      <div className={h.lr}>
        <div className={h.tx}>
          <b>{learning}</b>
          <small>{hint}</small>
        </div>
        {toggle ? (
          <Toggle aria-label={learning} checked={on} disabled={busy} onCheckedChange={toggle} />
        ) : (
          <span className={ds.muted}>{on ? readings.on : readings.off}</span>
        )}
      </div>
      <div className={cx(h.lr, s.account)}>
        <div className={h.tx}>
          <b>{ai}</b>
          <small>{account}</small>
        </div>
        {action ? <Action action={action} busy={busy} /> : null}
      </div>
    </section>
  );
}

function Steps({ steps, failed }: { steps: NonNullable<TeachingPanel['steps']>; failed: boolean }) {
  return (
    <section className={h.card}>
      <h2 className={cx(h.ch, ds.groupTitle)} aria-live="polite">
        <span className={h.ic}>
          <Icon icon={Sparkles} size={18} />
        </span>
        {steps.label}
      </h2>
      <ol className={cx(s.steps, failed && s.failed)}>
        {steps.items.map((item, index) => (
          <li key={item} aria-current={index === steps.current ? 'step' : undefined}>
            <span aria-hidden="true">
              {index < steps.current ? <Icon icon={Check} size={15} /> : index + 1}
            </span>
            {item}
          </li>
        ))}
      </ol>
    </section>
  );
}

function TeachingForm({ panel, busy, rooms }: { panel: TeachingPanel; busy: boolean; rooms: Rooms }) {
  const { fields, room, link, primary, secondary, notice, error, understand } = panel;
  const [checked, setChecked] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!primary || primary.disabled || busy) return;
    const values: Record<string, string> = {};
    if (understand) {
      const tick = event.currentTarget.elements.namedItem('teach-understood');
      // The Home box takes a repair or a restore only after the owner ticked what it does.
      if (!(tick instanceof HTMLInputElement) || !tick.checked) return;
      values.understood = 'yes';
    }
    for (const field of fields ?? []) {
      const input = event.currentTarget.elements.namedItem(`teach-${field.key}`);
      if (input instanceof HTMLInputElement) {
        values[field.key] = input.value;
        // Passwords and Claude codes live only in their input, even when the box needs another try.
        if (field.secret) input.value = '';
      }
    }
    const picker = event.currentTarget.elements.namedItem('room');
    if (picker instanceof HTMLSelectElement && picker.value) values.room = picker.value;
    primary.run(values);
  }
  return (
    <form method="post" className={s.form} onSubmit={submit} aria-busy={busy}>
      {link ? (
        <ButtonLink size="sm" href={link.url} target="_blank" rel="noopener noreferrer">
          <Icon icon={ExternalLink} size={15} />
          {link.label}
        </ButtonLink>
      ) : null}
      {fields?.length || room ? (
        <div className={s.fields}>
          {fields?.map((field) => {
            const hint = field.hint ? `teach-${panel.key}-${field.key}-hint` : undefined;
            const input = (
              <label key={field.key} className={ds.field}>
                {field.label}
                <input
                  className={cx(ds.input, (field.secret || field.optional) && h.mono)}
                  type={field.secret ? 'password' : 'text'}
                  autoComplete={field.secret ? 'new-password' : 'off'}
                  autoCapitalize="none"
                  spellCheck={false}
                  inputMode={field.digits ? 'numeric' : undefined}
                  pattern={field.digits ? `[0-9]{${field.digits}}` : undefined}
                  maxLength={field.digits ?? field.maxLength ?? (panel.kind === 'ready' ? 80 : 256)}
                  defaultValue={field.secret ? undefined : field.initial}
                  name={`teach-${field.key}`}
                  required={!field.optional}
                  aria-describedby={hint}
                  disabled={busy}
                />
              </label>
            );
            // The hint sits under the field, outside its label, so the field's name stays short.
            return hint ? (
              <div key={field.key} className={s.hinted}>
                {input}
                <small id={hint} className={s.hint}>
                  {field.hint}
                </small>
              </div>
            ) : (
              input
            );
          })}
          {room ? (
            <label className={ds.field}>
              {room.label}
              <select name="room" className={ds.select} disabled={busy}>
                <option value="">{room.none}</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <p className={h.shadow}>
          <Icon icon={Info} size={15} />
          {notice}
        </p>
      ) : null}
      {understand ? (
        <label className={s.understand}>
          <input
            type="checkbox"
            name="teach-understood"
            checked={checked}
            onChange={(event) => setChecked(event.currentTarget.checked)}
            required
            disabled={busy || primary?.disabled}
          />
          <span>{understand}</span>
        </label>
      ) : null}
      {error ? (
        <div role="alert" className={h.warnText}>
          {error}
        </div>
      ) : null}
      {primary || secondary?.length ? (
        <div className={s.actions}>
          {secondary?.map((action) => (
            <Action key={action.label} action={action} busy={busy} />
          ))}
          {primary ? (
            <Button
              type="submit"
              variant="primary"
              disabled={busy || primary.disabled || (!!understand && !checked)}
            >
              {primary.label}
            </Button>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}

/** Keep short questions over the page that opened them. Long-running builds get their own page. */
export function TeachingStage({
  teaching,
  children,
  rooms = [],
  banner,
}: {
  teaching: HomeTeaching | null;
  children: ReactNode;
  rooms?: Rooms;
  banner?: ReactNode;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const panel = teaching?.panel;
  useEffect(() => {
    if (panel?.key) {
      back.current?.focus();
      back.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [panel?.key]);
  if (!teaching || !panel) return children;
  const { busy, close } = teaching;
  const { title, subtitle, kind, settings, detail, groups, steps } = panel;
  const dialog = DIALOGS.has(kind);
  const content = (
    <div key={panel.key} className={cx(h.body, s.content)} data-home-teaching-panel={kind}>
      {!dialog ? banner : null}
      {detail ? <p className={h.txt}>{detail}</p> : null}
      {steps || settings ? (
        <div className={steps && settings ? h.two : undefined}>
          {steps ? <Steps steps={steps} failed={kind === 'failed'} /> : null}
          {settings ? (
            <LearningSettings settings={settings} busy={busy} inline={kind !== 'settings'} />
          ) : null}
        </div>
      ) : null}
      {groups?.length ? (
        <div className={groups.length === 3 ? h.three : groups.length === 2 ? h.two : undefined}>
          {groups.map((group) => (
            <section key={group.title} className={h.card}>
              <h2 className={cx(h.ch, ds.groupTitle)}>{group.title}</h2>
              {group.note ? <p className={cx(h.pad, s.note)}>{group.note}</p> : null}
              {group.rows.length ? <GroupRows group={group} busy={busy} /> : null}
            </section>
          ))}
        </div>
      ) : null}
      <TeachingForm panel={panel} busy={busy} rooms={rooms} />
    </div>
  );
  if (dialog) {
    return (
      <>
        {children}
        <Modal
          open
          className={s.dialog}
          padded={false}
          onOpenChange={(open) => {
            if (!open && !busy && !close.disabled) close.run();
          }}
        >
          <div className={s.heading}>
            <span className={h.ic}>
              <Icon icon={PANEL_ICONS[kind] ?? Sparkles} size={18} />
            </span>
            <div className={h.tx}>
              <ModalTitle>{title}</ModalTitle>
              {subtitle ? <small>{subtitle}</small> : null}
            </div>
            {!CANCELLED.has(kind) ? (
              <Button size="sm" variant="ghost" disabled={busy || close.disabled} onClick={close.run}>
                {close.label}
              </Button>
            ) : null}
          </div>
          {content}
        </Modal>
      </>
    );
  }
  return (
    <div className={s.page}>
      <button
        ref={back}
        type="button"
        className={h.back}
        disabled={busy || close.disabled}
        onClick={close.run}
      >
        <Icon icon={ChevronLeft} />
        {close.label}
      </button>
      <h1 className={cx(h.title, h.titleSmall)} aria-live="polite">
        {title}
      </h1>
      {subtitle ? <p className={h.sub}>{subtitle}</p> : null}
      {content}
    </div>
  );
}
