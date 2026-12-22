/** Adding or changing KNX devices: first the kind, then only the parts that kind has. Every address can be typed,
 * picked by name from an ETS project, or found by using the thing itself. */
import {
  fillWords,
  KNX_KINDS,
  KNX_SENDS,
  type KnxAddressField,
  type KnxDeviceRow,
  type KnxDevicesDraft,
  type KnxFormField,
  type KnxFormIssue,
  type KnxKeyRow,
  type KnxKind,
  type KnxPointRow,
  knxCanInvert,
  knxCanRemovePoint,
  knxDeviceName,
  knxGateWord,
  knxInvertWord,
  knxIssueText,
  knxKeyTypes,
  knxMorePoints,
  knxPointFields,
  knxPointTypes,
} from '@whombat/client/home-box-app';
import { FolderOpen, Plus, Radio, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { Button, Card } from '../homeBox/householdParts';
import s from './HomeKnxSetup.module.css';
import d from './HomeKnxSetupDevices.module.css';
import { roomLabel } from './HomeKnxSetupEditor';
import { FindDialog, ProjectDialog } from './HomeKnxSetupFind';
import { KIND_ICONS, type KnxForm, Problem, ProjectLine, Tick } from './HomeKnxSetupParts';

export function DeviceForm({ k, w, draft }: KnxForm & { draft: KnxDevicesDraft }) {
  const root = useRef<HTMLDivElement>(null);
  const kinds = useRef<HTMLHeadingElement>(null);
  const [another, setAnother] = useState(false);
  const [picking, setPicking] = useState<KnxAddressField | null>(null);
  const count = draft.rows.length;
  const choosing = !count || another;
  const last = draft.rows.at(-1)?.id;
  useEffect(() => {
    // Start with the choice, then at the name of what was chosen.
    if (choosing) kinds.current?.focus();
    else if (last !== undefined)
      root.current?.querySelector<HTMLInputElement>(`[data-knx-row="${last}"] input`)?.focus();
  }, [choosing, last]);
  useEffect(() => {
    if (k.issues.length)
      root.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]')?.focus();
  }, [k.issues]);

  const title = draft.base ? fillWords(w.form.change, { name: draft.base.name }) : w.form.add;
  return (
    <Card title={title} level={3} data="knx-form">
      <div ref={root} className={d.form}>
        {count > 0 && (
          <>
            <p className={s.hint}>{w.form.guide}</p>
            {!k.project && <ProjectLine k={k} w={w} />}
          </>
        )}
        {draft.rows.map((row, index) => (
          <DeviceFields
            key={row.id}
            k={k}
            w={w}
            row={row}
            index={index}
            numbered={count > 1}
            remove={!draft.base}
            pick={setPicking}
          />
        ))}
        {choosing && (
          <section aria-label={w.kinds} className={d.kinds}>
            <h4 ref={kinds} tabIndex={-1} className={d.room}>
              {w.kinds}
            </h4>
            <div className={d.tiles}>
              {KNX_KINDS.map((kind) => (
                <KindTile
                  key={kind}
                  w={w}
                  kind={kind}
                  choose={() => {
                    k.addDevice(kind, w);
                    setAnother(false);
                  }}
                />
              ))}
            </div>
            <p className={s.hint}>{knxGateWord(k.minor, w)}</p>
          </section>
        )}
        <div className={s.footer}>
          {k.canAddRow && !choosing && (
            <Button icon={Plus} className={d.left} disabled={!!k.busy} onClick={() => setAnother(true)}>
              {w.form.another}
            </Button>
          )}
          <Button
            disabled={!!k.busy}
            onClick={() => (another && count ? setAnother(false) : k.cancelDraft())}
          >
            {w.cancel}
          </Button>
          {!choosing && (
            <Button primary disabled={!!k.busy} onClick={() => void k.reviewDraft()}>
              {draft.base ? w.form.reviewChange : w.form.review}
            </Button>
          )}
        </div>
      </div>
      <FindDialog k={k} w={w} />
      <ProjectDialog k={k} w={w} target={picking} close={() => setPicking(null)} />
    </Card>
  );
}

function KindTile({ w, kind, choose }: Pick<KnxForm, 'w'> & { kind: KnxKind; choose: () => void }) {
  return (
    <button type="button" className={d.tile} onClick={choose} data-knx-kind={kind}>
      <Icon icon={KIND_ICONS[kind]} size={22} />
      <span className={d.words}>
        <strong>{w.kind[kind]}</strong>
        <small className={s.hint}>{w.kindSub[kind]}</small>
      </span>
    </button>
  );
}

interface RowProps extends KnxForm {
  row: KnxDeviceRow;
  index: number;
  pick: (target: KnxAddressField) => void;
}

/** The problem of one field, read out with it. */
function useIssue({ k, w, row, index }: RowProps) {
  return (at: KnxFormIssue['at'], field: KnxFormField | null) => {
    const issue = k.issues.find((i) => i.index === index && i.at === at && i.field === field);
    return issue ? knxIssueText(issue, row, knxDeviceName(k.status, issue.device), w) : null;
  };
}

function DeviceFields(props: RowProps & { numbered: boolean; remove: boolean }) {
  const { k, w, row, index, numbered, remove } = props;
  const id = useId();
  const issue = useIssue(props);
  const whole = issue(null, null);
  const more = knxMorePoints(row);
  const fields = new Set(row.points.flatMap((p) => knxPointFields(p.point)));
  const label = numbered ? `${index + 1} · ${w.kind[row.kind]}` : w.kind[row.kind];
  const nameIssue = issue(null, 'name');
  const roomIssue = issue(null, 'room');
  return (
    <fieldset className={d.row} disabled={!!k.busy} data-knx-row={row.id}>
      <legend>
        <Icon icon={KIND_ICONS[row.kind]} size={18} />
        {label}
      </legend>
      <div className={d.pair}>
        <div className={s.field}>
          <label htmlFor={`${id}-name`}>{w.form.name}</label>
          <Input
            id={`${id}-name`}
            autoComplete="off"
            maxLength={80}
            value={row.name}
            invalid={!!nameIssue}
            aria-describedby={nameIssue ? `${id}-name-issue` : undefined}
            onChange={(event) => k.editDevice(index, { name: event.currentTarget.value })}
          />
          <Problem id={`${id}-name-issue`} text={nameIssue} />
        </div>
        <div className={s.field}>
          <label htmlFor={`${id}-room`}>{w.form.room}</label>
          <select
            id={`${id}-room`}
            value={row.room ?? ''}
            aria-invalid={!!roomIssue || undefined}
            aria-describedby={roomIssue ? `${id}-room-issue` : undefined}
            onChange={(event) => k.editDevice(index, { room: event.currentTarget.value || null })}
          >
            <option value="">{w.noRoom}</option>
            {k.rooms.map((room) => (
              <option key={room.id} value={room.id}>
                {roomLabel(room)}
              </option>
            ))}
          </select>
          <Problem id={`${id}-room-issue`} text={roomIssue} />
        </div>
      </div>
      {whole && (
        <p role="alert" tabIndex={-1} className={s.problem}>
          {whole}
        </p>
      )}
      {fields.size > 0 && (
        <p className={s.hint}>
          {fields.has('command') && w.form.setBy} {fields.has('feedback') && w.form.reportsOn}
        </p>
      )}
      {row.points.map((point) => (
        <PointFields key={point.point} {...props} point={point} />
      ))}
      {row.keys.map((key) => (
        <KeyFields key={key.key} {...props} item={key} />
      ))}
      {more.length > 0 && (
        <div className={d.more}>
          <span className={d.moreLabel} id={`${id}-more`}>
            {row.points.length ? w.form.more : w.form.measures}
          </span>
          <fieldset className={d.chips} aria-labelledby={`${id}-more`}>
            {more.map((point) => (
              <Button key={point} icon={Plus} onClick={() => k.addPoint(index, point)}>
                {w.point[point]}
              </Button>
            ))}
          </fieldset>
        </div>
      )}
      <div className={d.actions}>
        {row.kind === 'button' && row.keys.length < 16 && (
          <Button icon={Plus} onClick={() => k.addKey(index, w)}>
            {w.key.add}
          </Button>
        )}
        {remove && (numbered || row.name || row.points.some((p) => p.command || p.feedback)) && (
          <Button
            icon={Trash2}
            label={`${w.form.removeDevice} · ${row.name || label}`}
            onClick={() => k.removeDevice(index)}
          >
            {w.form.removeDevice}
          </Button>
        )}
      </div>
    </fieldset>
  );
}

function PointFields(props: RowProps & { point: KnxPointRow }) {
  const { k, w, row, index, point: p } = props;
  const issue = useIssue(props);
  const name = w.point[p.point];
  const hints: Partial<Record<string, string>> = w.form.partHint;
  const types = knxPointTypes(p.point);
  const fields = knxPointFields(p.point);
  const dptIssue = issue(p.point, 'dpt');
  const invert = knxCanInvert(p.point);
  return (
    <section className={d.part} aria-label={name}>
      <div className={d.bar}>
        <h5 className={d.partTitle}>{name}</h5>
        {knxCanRemovePoint(row.kind) && (
          <button
            type="button"
            className={d.quiet}
            aria-label={fillWords(w.form.removePart, { part: name })}
            onClick={() => k.removePoint(index, p.point)}
          >
            <Icon icon={Trash2} size={16} />
          </button>
        )}
      </div>
      {hints[p.point] && <p className={s.hint}>{hints[p.point]}</p>}
      <div className={fields.length > 1 ? d.pair : undefined}>
        {fields.map((field) => (
          <AddressField
            key={field}
            {...props}
            at={p.point}
            part={name}
            field={field}
            label={w.form[field]}
            placeholder={field === 'command' && fields.length > 1 ? w.form.commandNone : undefined}
            value={p[field]}
            change={(value) => k.editPoint(index, p.point, { [field]: value })}
          />
        ))}
      </div>
      {(types.length > 1 || invert) && (
        <Settings
          w={w}
          name={name}
          types={types}
          dpt={p.dpt}
          issue={dptIssue}
          setDpt={(dpt) => k.editPoint(index, p.point, { dpt })}
          invert={
            invert
              ? {
                  label: knxInvertWord(p.point, w),
                  on: p.invert,
                  set: (on) => k.editPoint(index, p.point, { invert: on }),
                }
              : null
          }
        />
      )}
    </section>
  );
}

/** What most people never touch: folded away until it is needed. */
function Settings({
  w,
  name,
  types,
  dpt,
  issue,
  setDpt,
  invert,
}: Pick<KnxForm, 'w'> & {
  name: string;
  types: readonly string[];
  dpt: string;
  issue: string | null;
  setDpt: (dpt: string) => void;
  invert: { label: string; on: boolean; set: (on: boolean) => void } | null;
}) {
  const id = useId();
  const [open, setOpen] = useState(!!invert?.on);
  return (
    <details
      className={d.settings}
      open={open || !!issue}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary aria-label={`${w.form.settings} · ${name}`}>
        {w.form.settings}
        <span className={s.hint}>
          DPT {dpt}
          {invert?.on && ` · ${invert.label}`}
        </span>
      </summary>
      <div className={d.pair}>
        {types.length > 1 && (
          <div className={s.field}>
            <label htmlFor={`${id}-dpt`}>{w.form.dpt}</label>
            <select
              id={`${id}-dpt`}
              value={dpt}
              aria-invalid={!!issue || undefined}
              aria-describedby={issue ? `${id}-issue` : undefined}
              onChange={(event) => setDpt(event.currentTarget.value)}
            >
              {/* A brought-in device can have a type this list doesn't: show it, so it isn't changed unseen. */}
              {(types.includes(dpt) ? types : [dpt, ...types]).map((type) => (
                <option key={type} value={type}>
                  DPT {type}
                </option>
              ))}
            </select>
            <Problem id={`${id}-issue`} text={issue} />
          </div>
        )}
        {invert && <Tick id={`${id}-invert`} label={invert.label} on={invert.on} set={invert.set} />}
      </div>
    </details>
  );
}

function AddressField({
  k,
  w,
  row,
  index,
  pick,
  at,
  part,
  field,
  label,
  placeholder,
  value,
  change,
}: RowProps & {
  at: KnxFormIssue['at'];
  part: string;
  field: KnxAddressField['field'];
  label: string;
  placeholder?: string | undefined;
  value: string;
  change: (value: string) => void;
}) {
  const id = useId();
  const issue = useIssue({ k, w, row, index, pick })(at, field);
  const target = { index, at, field };
  const known = k.project?.groups.find((group) => group.address === value.trim());
  const said = `${part} · ${label}`;
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      <div className={d.address}>
        <Input
          id={id}
          className={d.mono}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder ?? '1/2/3'}
          value={value}
          invalid={!!issue}
          aria-label={said}
          aria-describedby={issue ? `${id}-issue` : known ? `${id}-known` : undefined}
          onChange={(event) => change(event.currentTarget.value)}
        />
        {k.project && (
          <Button icon={FolderOpen} label={`${w.ets.choose} · ${said}`} onClick={() => pick(target)}>
            {w.ets.choose}
          </Button>
        )}
        {k.canMap && (
          <Button icon={Radio} label={`${w.find.open} · ${said}`} onClick={() => void k.find(target)}>
            {w.find.open}
          </Button>
        )}
      </div>
      <Problem id={`${id}-issue`} text={issue} />
      {known && !issue && (
        <span id={`${id}-known`} className={s.hint}>
          {[...known.under, known.name].filter(Boolean).join(' › ')}
        </span>
      )}
    </div>
  );
}

function KeyFields(props: RowProps & { item: KnxKeyRow }) {
  const { k, w, row, index, item } = props;
  const id = useId();
  const issue = useIssue(props);
  const number = String(item.key);
  const title = fillWords(w.key.title, { number: number });
  const nameIssue = issue(item.key, 'name');
  const sceneIssue = issue(item.key, 'scenes');
  const edit = (patch: Partial<Omit<KnxKeyRow, 'key'>>) => k.editKey(index, item.key, patch);
  const choice = knxKeyTypes(item.sends);
  return (
    <section className={d.part} aria-label={title}>
      <div className={d.bar}>
        <h5 className={d.partTitle}>{title}</h5>
        {row.keys.length > 1 && (
          <button
            type="button"
            className={d.quiet}
            aria-label={fillWords(w.key.remove, { number: number })}
            onClick={() => k.removeKey(index, item.key)}
          >
            <Icon icon={Trash2} size={16} />
          </button>
        )}
      </div>
      <div className={d.pair}>
        <div className={s.field}>
          <label htmlFor={`${id}-name`}>{w.key.name}</label>
          <Input
            id={`${id}-name`}
            autoComplete="off"
            maxLength={80}
            value={item.name}
            invalid={!!nameIssue}
            aria-describedby={nameIssue ? `${id}-name-issue` : undefined}
            onChange={(event) => edit({ name: event.currentTarget.value })}
          />
          <Problem id={`${id}-name-issue`} text={nameIssue} />
        </div>
        <div className={s.field}>
          <label htmlFor={`${id}-sends`}>{w.key.sends}</label>
          <select
            id={`${id}-sends`}
            value={item.sends}
            onChange={(event) => {
              const sends = KNX_SENDS.find((one) => one === event.currentTarget.value);
              if (sends) edit({ sends });
            }}
          >
            {KNX_SENDS.map((sends) => (
              <option key={sends} value={sends}>
                {w.key.send[sends]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <AddressField
        {...props}
        at={item.key}
        part={title}
        field="address"
        label={w.form.address}
        value={item.address}
        change={(address) => edit({ address })}
      />
      {item.sends === 'press' && (
        <div>
          <Tick
            id={`${id}-release`}
            label={w.key.release}
            on={item.release}
            set={(release) => edit({ release })}
          />
          <p className={s.hint}>{w.key.releaseHint}</p>
        </div>
      )}
      {item.sends === 'scene' && (
        <fieldset className={d.scenes} aria-describedby={`${id}-scenes-hint`}>
          <legend>{w.key.scenes}</legend>
          <p id={`${id}-scenes-hint`} className={s.hint}>
            {w.key.sceneHint}
          </p>
          {item.scenes.map((scene, i) => {
            const set = (patch: Partial<typeof scene>) =>
              edit({ scenes: item.scenes.map((one, j) => (i === j ? { ...one, ...patch } : one)) });
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a half-typed number is no key; its place is.
              <div key={i} className={d.scene}>
                <Input
                  aria-label={w.key.sceneNumber}
                  placeholder={w.key.sceneNumber}
                  inputMode="numeric"
                  maxLength={2}
                  value={scene.number}
                  invalid={!!sceneIssue}
                  onChange={(event) => set({ number: event.currentTarget.value })}
                />
                <Input
                  aria-label={w.key.sceneName}
                  placeholder={w.key.sceneName}
                  maxLength={80}
                  value={scene.name}
                  onChange={(event) => set({ name: event.currentTarget.value })}
                />
                <button
                  type="button"
                  className={d.quiet}
                  aria-label={fillWords(w.key.removeScene, { number: scene.number })}
                  onClick={() => edit({ scenes: item.scenes.filter((_, j) => i !== j) })}
                >
                  <Icon icon={Trash2} size={16} />
                </button>
              </div>
            );
          })}
          <Problem text={sceneIssue} />
          <Button icon={Plus} onClick={() => edit({ scenes: [...item.scenes, { number: '', name: '' }] })}>
            {w.key.addScene}
          </Button>
        </fieldset>
      )}
      {item.sends !== 'scene' || choice.length > 1 ? (
        item.sends === 'press' && !item.release ? null : (
          <Settings
            w={w}
            name={title}
            types={choice}
            dpt={item.dpt || (item.sends === 'dim' ? '3.007' : '1.001')}
            issue={null}
            setDpt={(dpt) => edit({ dpt })}
            invert={
              item.sends === 'scene'
                ? null
                : { label: w.form.invert, on: item.invert, set: (invert) => edit({ invert }) }
            }
          />
        )
      ) : null}
    </section>
  );
}
