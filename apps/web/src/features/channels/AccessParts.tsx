/**
 * The parts that say who sees which channel (docs/app/decisions/members-channels.md), shared by a channel's dialogs and
 * Settings → People so both sides look and work the same: two choice cards (Everyone · People you pick, Member ·
 * Admin), a channel's people with a switch each, and a checklist of channels for one person.
 */
import { channelLabel, membersWords } from '@whombat/client';
import type { Channel, ChannelPerson } from '@whombat/core';
import { Lock } from 'lucide-react';
import { useId } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import { PersonAvatar } from '../messaging/PersonAvatar';
import styles from './AccessParts.module.css';

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint: string;
}

/** Two or more cards side by side, one picked: a radio group, each card a real radio. */
export function ChoiceCards<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  name: dataName,
}: {
  label: string;
  value: T;
  options: readonly Choice<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** `data-choice` on the group, for tests and screenshots. */
  name?: string;
}) {
  const ids = useId();
  return (
    <fieldset className={styles.field} data-choice={dataName}>
      <legend className={styles.label}>{label}</legend>
      <div className={styles.cards}>
        {options.map((o) => (
          <label key={o.value} className={styles.card} data-value={o.value}>
            <input
              type="radio"
              name={ids}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              disabled={disabled}
              className={styles.radio}
            />
            <b className={styles.cardLabel}>{o.label}</b>
            <small className={styles.cardHint}>{o.hint}</small>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * A channel's people, each with whether they see it: the owner and admins “Always”; members “Everyone” while it is open
 * to everyone, else a switch. The line under it says what switching someone off does.
 */
export function ChannelPeopleSwitches({
  channelName,
  visibility,
  picked,
  onToggle,
  people,
  meId,
  accessLabel,
  disabled = false,
}: {
  channelName: string;
  visibility: Channel['visibility'];
  picked: ReadonlySet<string>;
  onToggle: (principalId: string, on: boolean) => void;
  people: readonly ChannelPerson[];
  /** The viewer: their row says “You”. */
  meId?: string | undefined;
  /** “Ask”, “Talk only”: what a member may do with the assistant. */
  accessLabel: (access: NonNullable<ChannelPerson['access']>) => string;
  disabled?: boolean;
}) {
  const { t, tag } = useWebI18n();
  const w = membersWords(tag);
  // The owner first, then the admins, then the members, each by name.
  const shown = people
    .filter((p) => p.kind === 'person' && !p.removed)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, tag));
  return (
    <div className={styles.field} data-channel-people="">
      <span className={styles.label}>{t('mc.channels.peopleLabel')}</span>
      <div className={styles.list}>
        {shown.map((p) => {
          const always = p.role === 'owner' || p.admin === true;
          const role =
            p.role === 'owner'
              ? w.owner
              : p.admin
                ? w.roles.admin.label
                : `${w.member}${p.access ? ` · ${accessLabel(p.access)}` : ''}`;
          return (
            <div key={p.id} className={styles.row} data-person={p.id}>
              <PersonAvatar
                avatarUrl={p.avatarUrl ?? undefined}
                initials={p.initials}
                tone={p.tone}
                size={28}
              />
              <span className={styles.rowText}>
                <b>{p.id === meId ? t('mc.people.you') : p.name}</b>
                <small>{role}</small>
              </span>
              {always ? (
                <span className={styles.fixed}>{w.always}</span>
              ) : visibility === 'everyone' ? (
                <span className={styles.fixed}>{w.visibility.everyone.label}</span>
              ) : (
                <Toggle
                  checked={picked.has(p.id)}
                  onCheckedChange={(on) => onToggle(p.id, on)}
                  disabled={disabled}
                  aria-label={t('mc.channels.seesOf', { name: p.shortName || p.name, channel: channelName })}
                  data-person-sees={p.id}
                />
              )}
            </div>
          );
        })}
      </div>
      <p className={styles.note}>{t('mc.channels.offLine')}</p>
    </div>
  );
}

function rank(p: ChannelPerson): number {
  return p.role === 'owner' ? 0 : p.admin ? 1 : 2;
}

/**
 * The channels one person sees, as a checklist: a channel open to everyone is checked and fixed (“Open to everyone”);
 * for an admin every channel is. A `picked` channel shows its topic and a small lock.
 */
export function ChannelChecklist({
  channels,
  checked,
  onToggle,
  admin = false,
  disabled = false,
}: {
  channels: readonly Channel[];
  checked: ReadonlySet<string>;
  onToggle: (channelId: string, on: boolean) => void;
  admin?: boolean;
  disabled?: boolean;
}) {
  const { tag } = useWebI18n();
  const w = membersWords(tag);
  return (
    <div className={styles.list} data-channel-checklist="">
      {channels.map((c) => {
        const fixed = admin || c.visibility === 'everyone';
        return (
          <label key={c.id} className={cx(styles.row, styles.checkRow)} data-check-channel={c.id}>
            <input
              type="checkbox"
              className={styles.check}
              checked={fixed || checked.has(c.id)}
              disabled={fixed || disabled}
              onChange={(e) => onToggle(c.id, e.target.checked)}
            />
            <span className={styles.rowText}>
              <b>{channelLabel(c.name, tag)}</b>
              <small>{c.visibility === 'everyone' ? w.openToEveryone : c.topic || w.onlyPicked}</small>
            </span>
            {c.visibility === 'picked' ? (
              <span className={styles.lock} title={w.onlyPicked}>
                <Icon icon={Lock} size={14} />
              </span>
            ) : null}
          </label>
        );
      })}
    </div>
  );
}
