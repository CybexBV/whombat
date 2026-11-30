/**
 * An Incus instance's Configuration (Whombat incus-unraid.md IU-04; AP-1563, AP-1564): the settings Whombat changes as
 * groups — Resources, Boot, Security, Snapshots, Notes, then Profiles — the instance's own `user.*` keys as a small
 * key/value list, and everything else as it is, the keys only Incus changes locked (“Change this with the incus
 * command”). Every change goes through the review (`key  old → new`) and is sent with the digest it was reviewed on.
 * A key that comes from a profile says so: the instance can set its own value but not remove the profile's. The guest
 * this Whombat runs in shows its settings without a way to change them (IU-02).
 */
import {
  type ConfigDraft,
  currentValue,
  expiryError,
  fieldError,
  fieldWords,
  groupFields,
  type IncusField,
  incusGroups,
  incusLockWords,
  incusOn,
  incusOtherKeys,
  isInherited,
  isRestricted,
  isSelfGuest,
  presetOf,
  scheduleError,
  scheduleWords,
  userKeyError,
  userKeys,
} from '@whombat/client/hosts';
import type { HostGuestDetail } from '@whombat/core/domain';
import { Lock, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { HOST_OPTIONS } from '../../../i18n/clientWords';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { type EditCtx, EditDialog, ReviewList } from '../guest/EditDialog';
import { EditBtn, KeyErrors, Row } from '../guest/editParts';
import { Check, Field, FormDialog, SelectField, TextField } from '../manage/fields';
import { useManage } from '../manage/useManage';
import { Card, Empty } from '../parts';
import styles from '../Things.module.css';
import wi from './Incus.module.css';
import { useIncusChoices } from './IncusDialogs';

/** The lock on a key only Incus changes. */
export function IncusLock() {
  return (
    <span className={wi.wiLock}>
      <Icon icon={Lock} size={13} />
      {incusLockWords(currentLocale())}
    </span>
  );
}

const SCHEDULE_KEYS = ['snapshots.schedule', 'snapshots.expiry', 'snapshots.pattern'];

export function IncusConfigTab({ ctx, guest }: { ctx: EditCtx; guest: HostGuestDetail }) {
  const [open, setOpen] = useState<string | null>(null);
  const cfg = ctx.config;
  const self = isSelfGuest(guest);
  const close = () => setOpen(null);
  const field = incusGroups(currentLocale())
    .flatMap((g) => g.fields)
    .find((f) => f.key === open);
  return (
    <>
      {incusGroups(currentLocale()).map((g) =>
        g.id === 'notes' ? (
          // The notes read as text, as on a Proxmox guest's Summary (`description`).
          <Card
            key={g.id}
            title={liveT('srv.notes')}
            id="wi-group-notes"
            link={
              self || isRestricted(cfg, 'description') ? undefined : (
                <button
                  type="button"
                  className={styles.cardLink}
                  style={{ marginLeft: 'auto' }}
                  onClick={() => setOpen('description')}
                >
                  {cfg.values.description ? liveT('srv.edit') : liveT('srv.add')}
                  <span className={styles.srOnly}> {liveT('srv.notes2')}</span>
                </button>
              )
            }
          >
            {cfg.values.description ? (
              <p className={wi.wiNotes}>{cfg.values.description}</p>
            ) : (
              <Empty>{liveT('srv.noNotesYetIncusShowsThem')}</Empty>
            )}
          </Card>
        ) : (
          <Card key={g.id} title={g.title} id={`wi-group-${g.id}`}>
            <div className={styles.rows}>
              {groupFields(g, cfg.kind).map((f) => (
                <FieldRow key={f.key} ctx={ctx} f={f} self={self} onChange={() => setOpen(f.key)} />
              ))}
            </div>
          </Card>
        ),
      )}
      <ProfilesCard ctx={ctx} self={self} onChange={() => setOpen('profiles')} />
      <UserKeys ctx={ctx} self={self} />
      <OtherKeys ctx={ctx} />
      {open === 'profiles' ? <ProfilesDialog ctx={ctx} onClose={close} /> : null}
      {field && SCHEDULE_KEYS.includes(field.key) ? <ScheduleDialog ctx={ctx} onClose={close} /> : null}
      {field && !SCHEDULE_KEYS.includes(field.key) ? (
        <FieldDialog ctx={ctx} f={field} onClose={close} />
      ) : null}
    </>
  );
}

function FieldRow({
  ctx,
  f,
  self,
  onChange,
}: {
  ctx: EditCtx;
  f: IncusField;
  self: boolean;
  onChange: () => void;
}) {
  const cfg = ctx.config;
  const v = cfg.values[f.key];
  const locked = isRestricted(cfg, f.key);
  const notes = f.kind === 'notes';
  return (
    <Row
      title={f.label}
      value={
        notes && v ? (
          <span style={{ fontWeight: 400, whiteSpace: 'pre-wrap' }}>{v}</span>
        ) : (
          fieldWords(f, v, currentLocale())
        )
      }
      mono={f.kind === 'text' && !!v}
      muted={v === undefined || v === ''}
      sub={isInherited(cfg, f.key) ? liveT('srv.fromAProfile') : undefined}
      action={
        locked ? (
          <IncusLock />
        ) : self ? undefined : (
          <EditBtn
            label={f.label.toLowerCase()}
            text={v ? liveT('srv.change') : liveT('srv.set')}
            onClick={onChange}
          />
        )
      }
    />
  );
}

interface DialogProps {
  ctx: EditCtx;
  onClose: () => void;
}

/** What emptying a field does: remove the instance's own value; a profile's value can't be removed here. */
function emptied(ctx: EditCtx, key: string): ConfigDraft | null {
  const cur = currentValue(ctx.config, key);
  if (cur === undefined) return {};
  return isInherited(ctx.config, key) ? null : { delete: [key] };
}

/** One setting of a group: a number, a size, a yes or no, a text, the notes. */
function FieldDialog({ ctx, f, onClose }: DialogProps & { f: IncusField }) {
  const cur = currentValue(ctx.config, f.key) ?? '';
  const inherited = isInherited(ctx.config, f.key);
  const tri = f.key === 'boot.autostart';
  const boolDefault = f.unset === f.on;
  const [value, setValue] = useState(
    f.kind === 'bool' ? (tri ? (cur ? String(incusOn(cur)) : '') : String(incusOn(cur, boolDefault))) : cur,
  );
  const next = f.kind === 'notes' ? value.replace(/\s+$/, '') : value.trim();
  const error = f.kind === 'bool' ? null : next ? fieldError(f, next, currentLocale()) : null;
  let draft: ConfigDraft | null;
  if (error) draft = null;
  else if (f.kind === 'bool' && !tri)
    draft = String(incusOn(cur, boolDefault)) === next ? {} : { set: { [f.key]: next } };
  else if (next === cur) draft = {};
  else if (!next) draft = emptied(ctx, f.key);
  else draft = { set: { [f.key]: next } };
  const fromProfile = !next && inherited && cur !== '' ? liveT('srv.thisComesFromAProfileSo') : null;
  return (
    <EditDialog
      ctx={ctx}
      title={`${f.label} of ${ctx.guest.name}`}
      description={f.kind === 'bool' ? f.hint : undefined}
      draft={draft}
      onClose={onClose}
      wide={f.kind === 'notes'}
    >
      {(errors) =>
        f.kind === 'bool' ? (
          tri ? (
            <SelectField
              label={f.label}
              options={[
                { value: '', label: f.unset },
                { value: 'true', label: liveT('srv.yes') },
                { value: 'false', label: liveT('srv.no') },
              ]}
              value={value}
              autoFocus
              error={errors[f.key]}
              onChange={(e) => setValue(e.target.value)}
            />
          ) : (
            <>
              <Check
                label={`${f.label}: ${f.on ?? liveT('srv.yes')}`}
                checked={value === 'true'}
                onChange={(on) => setValue(String(on))}
              />
              <KeyErrors errors={errors} keys={[f.key]} />
            </>
          )
        ) : f.kind === 'notes' ? (
          <Field label={liveT('srv.notes')} hint={liveT('srv.plainTextIncusShowsItAs')} error={errors[f.key]}>
            {(p) => (
              <textarea
                className={styles.input}
                rows={6}
                value={value}
                style={{ fontFamily: 'var(--font-sans)', fontSize: 14.5 }}
                onChange={(e) => setValue(e.target.value)}
                {...p}
              />
            )}
          </Field>
        ) : (
          <TextField
            label={f.label}
            value={value}
            mono
            autoFocus
            inputMode={f.kind === 'int' || f.kind === 'seconds' ? 'numeric' : undefined}
            placeholder={f.unset}
            error={error ?? fromProfile ?? errors[f.key]}
            hint={f.hint ? `${f.hint}${inherited ? '' : liveT('srv.emptyAsIncusHasIt')}` : undefined}
            onChange={(e) => setValue(e.target.value)}
          />
        )
      }
    </EditDialog>
  );
}

/**
 * The snapshot schedule (IU-04): how often, how long each is kept and what they're called, in one review. Opened from
 * Configuration's Snapshots group and the Snapshots tab (“Set a schedule”, the hint's way out).
 */
export function ScheduleDialog({ ctx, onClose }: DialogProps) {
  const { t } = useWebI18n();
  const cur = (k: string) => currentValue(ctx.config, k) ?? '';
  const [sched, setSched] = useState(cur('snapshots.schedule'));
  const [schedPreset, setSchedPreset] = useState(() =>
    presetOf(HOST_OPTIONS.schedulePresets, cur('snapshots.schedule') || ''),
  );
  const [expiry, setExpiry] = useState(cur('snapshots.expiry'));
  const [expPreset, setExpPreset] = useState(() =>
    presetOf(HOST_OPTIONS.expiryPresets, cur('snapshots.expiry') || ''),
  );
  const [pattern, setPattern] = useState(cur('snapshots.pattern'));
  const sErr =
    schedPreset === 'custom'
      ? sched.trim()
        ? scheduleError(sched, currentLocale())
        : liveT('srv.typeAScheduleLike03')
      : null;
  const eErr =
    expPreset === 'custom'
      ? expiry.trim()
        ? expiryError(expiry, currentLocale())
        : liveT('srv.typeHowLongLike10d')
      : null;
  const pErr = /\s/.test(pattern.trim()) ? liveT('srv.oneWordNoSpaces') : null;
  const want: Record<string, string> = {
    'snapshots.schedule': schedPreset === 'custom' ? sched.trim() : schedPreset,
    'snapshots.expiry': expPreset === 'custom' ? expiry.trim() : expPreset,
    'snapshots.pattern': pattern.trim(),
  };
  let draft: ConfigDraft | null = sErr || eErr || pErr ? null : { set: {}, delete: [] };
  let blocked: string | null = null;
  if (draft)
    for (const [k, v] of Object.entries(want)) {
      if (v === cur(k)) continue;
      if (v) (draft.set as Record<string, string>)[k] = v;
      else if (isInherited(ctx.config, k)) blocked = liveT('srv.aProfileSetsThisTheInstance');
      else draft.delete?.push(k);
    }
  if (blocked) draft = null;
  return (
    <EditDialog
      ctx={ctx}
      title={liveT('srv.snapshotsOfName', { name: ctx.guest.name })}
      description={t('incus.autoSnapshotsBody')}
      draft={draft}
      onClose={onClose}
      wide
    >
      {(errors) => (
        <>
          <div className={wi.wiPreset}>
            <SelectField
              label={t('incus.takeOne')}
              options={HOST_OPTIONS.schedulePresets}
              value={schedPreset}
              autoFocus
              onChange={(e) => {
                setSchedPreset(e.target.value);
                if (e.target.value === 'custom' && !sched.trim()) setSched('0 3 * * *');
              }}
            />
            {schedPreset === 'custom' ? (
              <TextField
                label={liveT('srv.scheduleCron')}
                mono
                value={sched}
                error={sErr ?? errors['snapshots.schedule']}
                hint={
                  sched.trim() && !sErr
                    ? scheduleWords(sched, currentLocale())
                    : liveT('srv.minuteHourDayMonthWeekday')
                }
                onChange={(e) => setSched(e.target.value)}
              />
            ) : (
              <span />
            )}
          </div>
          <div className={wi.wiPreset}>
            <SelectField
              label={t('incus.keepEach')}
              options={HOST_OPTIONS.expiryPresets}
              value={expPreset}
              onChange={(e) => {
                setExpPreset(e.target.value);
                if (e.target.value === 'custom' && !expiry.trim()) setExpiry('10d');
              }}
            />
            {expPreset === 'custom' ? (
              <TextField
                label={liveT('srv.for')}
                mono
                value={expiry}
                error={eErr ?? errors['snapshots.expiry']}
                hint={liveT('srv.mMinutesHHoursDDays')}
                onChange={(e) => setExpiry(e.target.value)}
              />
            ) : (
              <span />
            )}
          </div>
          <TextField
            label={liveT('srv.names')}
            mono
            value={pattern}
            placeholder="snap%d"
            error={pErr ?? errors['snapshots.pattern']}
            hint={liveT('srv.dBecomesANumberEmptySnap0')}
            onChange={(e) => setPattern(e.target.value)}
          />
          {blocked ? (
            <p className={styles.error} role="alert">
              {blocked}
            </p>
          ) : null}
        </>
      )}
    </EditDialog>
  );
}

/* Profiles ------------------------------------------------------------------------------------------- */

function ProfilesCard({ ctx, self, onChange }: { ctx: EditCtx; self: boolean; onChange: () => void }) {
  const { t } = useWebI18n();
  const list = ctx.config.profiles ?? [];
  return (
    <Card
      title={liveT('srv.profiles')}
      meta={t('incus.laterOnesWin')}
      link={
        self ? undefined : (
          <button type="button" className={styles.cardLink} style={{ marginLeft: 'auto' }} onClick={onChange}>
            {liveT('srv.change')} <span className={styles.srOnly}>{liveT('srv.profiles2')}</span>
          </button>
        )
      }
    >
      <div style={{ padding: '2px 20px 16px' }}>
        {list.length ? (
          <ul
            className={wi.wiChips}
            aria-label={liveT('srv.profiles')}
            style={{ margin: 0, padding: 0, listStyle: 'none' }}
          >
            {list.map((p) => (
              <li key={p} className={wi.wiChip}>
                {p}
              </li>
            ))}
          </ul>
        ) : (
          <span className={styles.muted}>{liveT('srv.noneEverythingIsSetOnThe')}</span>
        )}
      </div>
    </Card>
  );
}

/** Which profiles the instance uses, in order; reviewed and sent with the digest. */
function ProfilesDialog({ ctx, onClose }: DialogProps) {
  const choices = useIncusChoices(ctx.burrow, ctx.serverId);
  const now = ctx.config.profiles ?? [];
  const [picked, setPicked] = useState<string[]>(now);
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(ctx.burrow, ctx.serverId);
  const all = [...new Set([...now, ...(choices?.profiles ?? [])])];
  const same = picked.join(',') === now.join(',');
  return (
    <FormDialog
      title={liveT('srv.profilesOfName', { name: ctx.guest.name })}
      description={step === 'edit' ? liveT('srv.itsSettingsAndDevicesComeFrom') : undefined}
      action={step === 'edit' ? liveT('srv.review') : busy ? liveT('srv.applying') : liveT('srv.apply')}
      busy={busy}
      disabled={same}
      error={error}
      extra={
        step === 'review' ? (
          <Button onClick={() => setStep('edit')} disabled={busy} style={{ marginRight: 'auto' }}>
            {liveT('srv.back')}
          </Button>
        ) : undefined
      }
      onClose={onClose}
      onSubmit={() => {
        if (step === 'edit') return setStep('review');
        void (async () => {
          setError(null);
          const out = await send({
            op: 'config.set',
            guestId: ctx.guest.id,
            params: { profiles: picked },
            digest: ctx.config.digest,
            name: ctx.guest.name,
          });
          if (out.ok) onClose();
          else setError(out.fields.profiles ?? out.message);
        })();
      }}
    >
      {step === 'edit' ? (
        <div className={wi.wiImages}>
          {all.map((p) => (
            <Check
              key={p}
              label={<span className={styles.mono}>{p}</span>}
              checked={picked.includes(p)}
              onChange={(on) => setPicked((x) => (on ? [...x, p] : x.filter((y) => y !== p)))}
            />
          ))}
        </div>
      ) : (
        <ReviewList
          rows={[
            {
              key: 'profiles',
              old: now.join(', ') || liveT('srv.none2'),
              new: picked.join(', ') || liveT('srv.none2'),
              op: 'set',
            },
          ]}
          restartNote={false}
        />
      )}
    </FormDialog>
  );
}

/* user.* ------------------------------------------------------------------------------------------- */

function UserKeys({ ctx, self }: { ctx: EditCtx; self: boolean }) {
  const { t } = useWebI18n();
  const [edit, setEdit] = useState<string | null>(null);
  const keys = userKeys(ctx.config.values);
  return (
    <Card
      title={t('incus.ownKeys')}
      meta="user.*"
      link={
        self ? undefined : (
          <Button
            size="sm"
            style={{ marginLeft: 'auto' }}
            iconStart={<Icon icon={Plus} size={14} />}
            onClick={() => setEdit('')}
          >
            {t('incus.addKey')}
          </Button>
        )
      }
    >
      {keys.length ? (
        <div className={styles.rows}>
          {keys.map((k) => (
            <div key={k} className={styles.row}>
              <span className={wi.wiKey} title={k}>
                {k}
              </span>
              <span className={wi.wiRaw}>{ctx.config.values[k]}</span>
              {isInherited(ctx.config, k) ? (
                <span className={wi.wiFrom}>{t('incus.fromProfile')}</span>
              ) : null}
              {self ? null : (
                <span className={wi.wiActs}>
                  <EditBtn label={k} onClick={() => setEdit(k)} />
                  {isInherited(ctx.config, k) ? null : <RemoveKey ctx={ctx} k={k} />}
                </span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <Empty>{liveT('srv.noUserKeysScriptsAndTools')}</Empty>
      )}
      {edit !== null ? <UserKeyDialog ctx={ctx} k={edit} onClose={() => setEdit(null)} /> : null}
    </Card>
  );
}

function RemoveKey({ ctx, k }: { ctx: EditCtx; k: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`${styles.cardLink} ${wi.wiSerious}`}
        style={{ marginLeft: 0 }}
        onClick={() => setOpen(true)}
      >
        {liveT('srv.remove2')} <span className={styles.srOnly}>{k}</span>
      </button>
      {open ? (
        <EditDialog
          ctx={ctx}
          title={liveT('srv.removeK', { k })}
          draft={{ delete: [k] }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function UserKeyDialog({ ctx, k, onClose }: DialogProps & { k: string }) {
  const adding = k === '';
  const [key, setKey] = useState(adding ? 'user.' : k);
  const [value, setValue] = useState(adding ? '' : (currentValue(ctx.config, k) ?? ''));
  const keyErr = adding ? (key.trim() === 'user.' ? null : userKeyError(key, currentLocale())) : null;
  const taken = adding && key.trim() in ctx.config.values ? liveT('srv.thatKeyIsThereAlreadyChange') : null;
  const ok = !keyErr && !taken && key.trim() !== 'user.' && value.trim() !== '';
  const draft: ConfigDraft | null = ok ? { set: { [key.trim()]: value.replace(/\s+$/, '') } } : null;
  return (
    <EditDialog
      ctx={ctx}
      title={adding ? liveT('srv.addAKeyToName', { name: ctx.guest.name }) : `${k} of ${ctx.guest.name}`}
      draft={draft}
      onClose={onClose}
      wide
    >
      {(errors) => (
        <>
          <TextField
            label={liveT('srv.key')}
            mono
            value={key}
            autoFocus={adding}
            disabled={!adding}
            error={keyErr ?? taken ?? errors[key.trim()]}
            hint={adding ? liveT('srv.startsWithUserLikeUserOwner') : undefined}
            onChange={(e) => setKey(e.target.value)}
          />
          <TextField
            label={liveT('srv.value')}
            mono
            value={value}
            autoFocus={!adding}
            hint={liveT('srv.emptyValuesArentKeptRemoveThe')}
            onChange={(e) => setValue(e.target.value)}
          />
        </>
      )}
    </EditDialog>
  );
}

/* The rest -------------------------------------------------------------------------------------------- */

function OtherKeys({ ctx }: { ctx: EditCtx }) {
  const { t } = useWebI18n();
  const keys = incusOtherKeys(ctx.config.values);
  if (!keys.length) return null;
  return (
    <Card title={t('hardware.otherSettings')} meta={t('hardware.shownAsTheyAre')}>
      <div className={styles.rows}>
        {keys.map((k) => (
          <OtherRow key={k} k={k} value={ctx.config.values[k] ?? ''} locked={isRestricted(ctx.config, k)} />
        ))}
      </div>
    </Card>
  );
}

function OtherRow({ k, value, locked }: { k: string; value: string; locked: boolean }): ReactNode {
  return (
    <div className={styles.row}>
      <span className={wi.wiKey} title={k}>
        {k}
      </span>
      <span className={wi.wiRaw}>{value}</span>
      {locked ? <IncusLock /> : null}
    </div>
  );
}
