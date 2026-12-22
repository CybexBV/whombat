/**
 * The owner's setup of one family on the web (Home API 2.33): a draft on the Home box, edited one typed item at a time in
 * a form drawn from the item's own fields, checked by a dry run that changes and sends nothing, saved switched off for
 * exactly what was checked, started only by the digest the owner checked, and undone while it is still off. A lost save
 * or start keeps its request for Ask again; nothing is sent again by itself. From 2.57 (climate) and 2.58 (water) it can
 * start from what Home found, and everything in a form is chosen by name (`HomeWorkflowPicker.tsx`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeWorkflowField,
  type HomeWorkflowFormLeaf,
  type HomeWorkflowFormProblem,
  type HomeWorkflowFormValue,
  type HomeWorkflowNames,
  type HomeWorkflowSection,
  type HomeWorkflowSetupItem,
  type HomeWorkflowsAccess,
  type HomeWorkflowsWords,
  homeAppErrorText,
  homeRoleView,
  homeWorkflowFieldRange,
  homeWorkflowFields,
  homeWorkflowFormBuild,
  homeWorkflowFormGet,
  homeWorkflowFormMinor,
  homeWorkflowFormOf,
  homeWorkflowFormSet,
  homeWorkflowFormStart,
  homeWorkflowGroupStart,
  homeWorkflowIdLabel,
  homeWorkflowItemEditable,
  homeWorkflowItemId,
  homeWorkflowItemName,
  homeWorkflowPickFound,
  homeWorkflowPickNear,
  homeWorkflowPlainSections,
  homeWorkflowPreviewView,
  homeWorkflowReady,
  homeWorkflowReadyWords,
  homeWorkflowRemoveOf,
  homeWorkflowSectionIsList,
  homeWorkflowSectionLine,
  homeWorkflowSectionRemovable,
  homeWorkflowSections,
  homeWorkflowVariantStart,
  homeWorkflowWeekdays,
  type WorkflowKind,
  type WorkflowsSummary,
} from '@whombat/client/home-box-app';
import type { HomeWorkflowSetupNote, useHomeWorkflowSetup } from '@whombat/client/home-box-app/react';
import { CircleAlert, CircleCheck, Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { type RefObject, useContext, useEffect, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { MarksView, MonthDayView, PickContext, PickView } from './HomeWorkflowPicker';
import type { HomeWorkflowsPlace } from './HomeWorkflows';
import f from './HomeWorkflows.module.css';
import s from './Household.module.css';
import { Button, MoreButton, Notice, Sheet, Tag } from './householdParts';

type Setup = ReturnType<typeof useHomeWorkflowSetup>;

const ROLES = ['owner', 'admin', 'member'] as const;

function fieldLabel(w: HomeWorkflowsWords, field: { key: string; label?: string; per?: number }): string {
  const words = w.field as Readonly<Record<string, string>>;
  const text = words[field.label ?? field.key] ?? homeWorkflowIdLabel(field.key);
  return field.per ? text.replace(/\(s\)$/, '(min)') : text;
}

function choiceLabel(w: HomeWorkflowsWords, set: string, option: string): string {
  const words = (w.choice as Readonly<Record<string, Readonly<Record<string, string>>>>)[set];
  const key = option === 'mm/h' ? 'mmh' : option;
  return words?.[key] ?? option;
}

/** What an option of an explained choice does, or null. */
function choiceHint(w: HomeWorkflowsWords, set: string, option: string): string | null {
  const words = (w.choiceHint as Readonly<Record<string, Readonly<Record<string, string>>>>)[set];
  return words?.[option] ?? null;
}

function problemText(
  w: HomeWorkflowsWords,
  p: HomeWorkflowFormProblem,
  locale: string | null | undefined,
): string {
  const f = w.setup.form;
  const n = (v: number | undefined) =>
    v === undefined ? '' : new Intl.NumberFormat(locale ?? undefined, { maximumFractionDigits: 3 }).format(v);
  switch (p.code) {
    case 'required':
      return f.required;
    case 'number':
      return f.number;
    case 'whole':
      return f.whole;
    case 'range':
      return fillWords(f.range, { min: n(p.min), max: n(p.max) });
    case 'count':
      return fillWords(f.count, { min: n(p.min), max: n(p.max) });
    case 'pattern':
      return f.pattern;
    default: {
      const hints = w.hint as Readonly<Record<string, string>>;
      return p.hint && hints[p.hint] ? `${f.fit} ${hints[p.hint]}` : f.fit;
    }
  }
}

/** What happened to the owner's last step, in words; null while nothing was asked. */
export function setupNoteText(
  note: HomeWorkflowSetupNote,
  w: HomeWorkflowsWords,
  o: HomeViewOptions,
): string | null {
  const u = w.setup;
  switch (note.status) {
    case 'busy':
      return {
        opening: u.opening,
        reading: u.reading,
        putting: u.form.putting,
        removing: u.reading,
        previewing: u.check.running,
        saving: u.saving,
        enabling: u.enabling,
        undoing: u.undoing,
        discarding: u.discarding,
      }[note.step];
    case 'refused':
      return u.refused[note.why];
    case 'lost':
      return u.lost;
    case 'failed':
      return homeAppErrorText(note.error, o);
    case 'done':
      switch (note.step) {
        case 'saving':
          return note.again ? u.savedAgain : u.saved;
        case 'enabling':
          return note.again ? u.enabledAgain : u.enabled;
        case 'undoing':
          return note.restored === 'none' ? u.undone.none : u.undone.previous;
        case 'discarding':
          return u.discarded;
        default:
          return null;
      }
    default:
      return null;
  }
}

/** The names of a setup's parts: plainer from 2.57 and 2.58. */
function sectionWords(
  w: HomeWorkflowsWords,
  kind: WorkflowKind,
  minor: number,
  o: HomeViewOptions,
): Readonly<Record<string, string>> {
  return {
    ...w.setup.sections,
    ...(homeWorkflowReady(kind, { minor }) && homeWorkflowPlainSections(kind, o)),
  };
}

function itemTitle(w: HomeWorkflowsWords, section: string, item: unknown, n: number): string {
  const name = homeWorkflowItemName(item);
  const id = homeWorkflowItemId(item);
  if (name) return name;
  if (id) return homeWorkflowIdLabel(id);
  const sections = w.setup.sections as Readonly<Record<string, string>>;
  return fillWords(w.setup.check.item, { section: sections[section] ?? section, n: String(n + 1) });
}

export function HomeWorkflowsSetup({
  w,
  place,
  kind,
  access,
  summary,
  setup,
  names,
  o,
  open,
  onOpen,
  titleRef,
  say,
}: {
  w: HomeWorkflowsWords;
  place: HomeWorkflowsPlace;
  kind: WorkflowKind;
  access: HomeWorkflowsAccess;
  summary: WorkflowsSummary | null;
  setup: Setup;
  names: HomeWorkflowNames;
  o: HomeViewOptions;
  open: boolean;
  onOpen: (open: boolean) => void;
  titleRef: RefObject<HTMLHeadingElement | null>;
  say: (text: string) => void;
}) {
  const may = access.view === 'shown' && access.setup;
  // Forms are drawn for the minor agreed with the Home box, so they hold only what it can take.
  const minor = homeWorkflowFormMinor(place.version);
  const [editing, setEditing] = useState<{ section: HomeWorkflowSection; index: number | null } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Opening the card looks for a draft already open on Home: reading changes nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the card opens or the family changes
  useEffect(() => {
    if (open && may && !setup.draft && !setup.none && setup.note.status === 'idle') void setup.find();
  }, [open, may, kind]);
  const noteText = setupNoteText(setup.note, w, o);
  useEffect(() => {
    if (noteText && setup.note.status !== 'busy') say(noteText);
    setNow(Date.now());
  }, [noteText, setup.note.status, say]);

  const preview = useMemo(
    () =>
      setup.preview
        ? homeWorkflowPreviewView(
            setup.preview,
            setup.items,
            names,
            now,
            o,
            homeWorkflowReady(kind, { minor }) ? homeWorkflowPlainSections(kind, o) : null,
          )
        : null,
    [setup.preview, setup.items, names, now, o, kind, minor],
  );
  const ready = homeWorkflowReady(kind, { minor });
  const r = useMemo(() => homeWorkflowReadyWords(o.locale), [o.locale]);
  const busy = setup.busy || !place.connected;
  const sections = homeWorkflowSections(kind, { minor });
  const savedDigest = setup.saved?.digest ?? summary?.digest ?? null;
  const canStart =
    setup.reviewed !== null &&
    setup.reviewed === savedDigest &&
    (setup.saved !== null || summary?.setup === 'off' || summary?.setup === 'invalid');
  const startRevision = setup.saved?.revision ?? setup.preview?.revision ?? summary?.revision ?? 0;
  const undoOpen = setup.saved !== null && now < Date.parse(setup.saved.undoUntil);

  return (
    <section className={cx(s.card, f.cardGap)} data-household-card="workflows-setup">
      <div className={cx(s.cardHead, s.cardHeadExtra)}>
        <h2 ref={titleRef} tabIndex={-1} className={s.cardTitle}>
          {w.setup.title}
        </h2>
        <MoreButton onClick={() => onOpen(!open)}>{open ? w.hide : w.show}</MoreButton>
      </div>
      {open ? (
        <>
          <p>{w.setup.lead}</p>
          {!may ? (
            <Notice icon={CircleAlert} data="setup-route">
              {w.setup.ownerOnly}
            </Notice>
          ) : (
            <>
              {noteText ? (
                <Notice
                  icon={
                    setup.note.status === 'busy'
                      ? RefreshCw
                      : setup.note.status === 'done'
                        ? CircleCheck
                        : CircleAlert
                  }
                  role={setup.note.status === 'done' || setup.note.status === 'busy' ? 'status' : 'alert'}
                  data={`setup-${setup.note.status}`}
                  action={
                    setup.note.status === 'lost' ? (
                      <span className={s.actions}>
                        {setup.note.again ? (
                          <Button onClick={() => void setup.askAgain()}>{w.setup.askAgain}</Button>
                        ) : null}
                        <Button onClick={() => void setup.readAll()}>{w.control.check}</Button>
                      </span>
                    ) : setup.note.status === 'busy' ? null : (
                      <Button onClick={setup.dismiss}>{w.control.cancel}</Button>
                    )
                  }
                >
                  {noteText}
                  {setup.note.status === 'refused' && setup.note.issues.length ? (
                    <ul className={f.list}>
                      {setup.note.issues.map((i) => (
                        <li key={`${i.path}|${i.code}`}>{w.setup.issue[i.code]}</li>
                      ))}
                    </ul>
                  ) : null}
                </Notice>
              ) : null}
              {setup.saved ? (
                <Notice icon={ShieldCheck} data="setup-saved">
                  <strong className={s.strong}>{w.setup.saved}</strong>
                  {undoOpen && setup.saved ? (
                    <span className={s.small}>
                      {fillWords(w.setup.undoUntil, {
                        time: new Intl.DateTimeFormat(o.locale ?? undefined, {
                          hour: '2-digit',
                          minute: '2-digit',
                          hour12: false,
                          ...(o.timeZone ? { timeZone: o.timeZone } : {}),
                        }).format(new Date(setup.saved.undoUntil)),
                      })}
                    </span>
                  ) : null}
                </Notice>
              ) : null}
              {!setup.draft && ready ? (
                <div className={f.item}>
                  <p className={f.note}>{r.setup.foundLine}</p>
                  <Button
                    primary={!summary || summary.setup === 'none'}
                    onClick={() => void setup.open('found')}
                    disabled={busy}
                  >
                    {r.setup.found}
                  </Button>
                </div>
              ) : null}
              {!setup.draft ? (
                <div className={s.actions}>
                  {summary && summary.setup !== 'none' ? (
                    <Button primary onClick={() => void setup.open('saved')} disabled={busy}>
                      {w.setup.start.saved}
                    </Button>
                  ) : null}
                  <Button onClick={() => void setup.open('empty')} disabled={busy}>
                    {w.setup.start.empty}
                  </Button>
                  {summary && (summary.setup === 'off' || summary.setup === 'invalid') ? (
                    <Button onClick={() => void setup.review(summary.digest)} disabled={busy}>
                      {w.setup.review}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <>
                  <p className={f.line}>
                    <strong className={s.strong}>
                      {fillWords(w.setup.draft, { version: String(setup.draft.draft) })}
                    </strong>
                    {setup.draft.base ? (
                      <span className={s.small}>
                        {setup.draft.found
                          ? r.setup.fromFound
                          : setup.draft.base.digest
                            ? w.setup.from.saved
                            : w.setup.from.empty}
                      </span>
                    ) : null}
                  </p>
                  {setup.draft.replaced ? <p className={f.note}>{w.setup.replaced}</p> : null}
                  {sections.map((section) => (
                    <SectionBlock
                      key={section}
                      w={w}
                      kind={kind}
                      section={section}
                      items={setup.items[section] ?? null}
                      count={setup.draft?.counts[section] ?? null}
                      minor={minor}
                      busy={busy}
                      o={o}
                      onEdit={(index) => setEditing({ section, index })}
                      onRemove={(item) => {
                        const remove = homeWorkflowRemoveOf(kind, section, homeWorkflowItemId(item) ?? '');
                        if (remove) void setup.remove(remove);
                      }}
                    />
                  ))}
                  <div className={s.actions}>
                    <Button primary onClick={() => void setup.dryRun()} disabled={busy}>
                      {setup.note.status === 'busy' && setup.note.step === 'previewing'
                        ? w.setup.check.running
                        : w.setup.check.run}
                    </Button>
                    <Button onClick={() => void setup.discard()} disabled={busy}>
                      {w.setup.discard}
                    </Button>
                  </div>
                </>
              )}
              {preview ? (
                <PreviewBlock
                  w={w}
                  preview={preview}
                  canSave={setup.canSave && preview.canSave}
                  busy={busy}
                  onSave={() => void setup.save()}
                />
              ) : null}
              {summary?.setup === 'off' && !setup.saved && !canStart ? (
                <p className={f.note}>{w.setup.reviewLead}</p>
              ) : null}
              {canStart && savedDigest ? (
                <div className={f.item}>
                  <p className={f.line}>{w.setup.enableLead}</p>
                  <div className={s.actions}>
                    <Button
                      primary
                      onClick={() => void setup.enable(startRevision, savedDigest)}
                      disabled={busy}
                    >
                      {w.setup.enable}
                    </Button>
                    {undoOpen ? (
                      <Button onClick={() => void setup.undo()} disabled={busy}>
                        {w.setup.undo}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : undoOpen ? (
                <div className={s.actions}>
                  <Button onClick={() => void setup.undo()} disabled={busy}>
                    {w.setup.undo}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </>
      ) : null}
      {editing ? (
        <ItemSheet
          w={w}
          kind={kind}
          section={editing.section}
          item={editing.index === null ? null : (setup.items[editing.section]?.[editing.index]?.item ?? null)}
          index={editing.index}
          setup={setup}
          minor={minor}
          app={place.app}
          o={o}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

function SectionBlock({
  w,
  kind,
  section,
  items,
  count,
  minor,
  busy,
  o,
  onEdit,
  onRemove,
}: {
  w: HomeWorkflowsWords;
  kind: WorkflowKind;
  section: HomeWorkflowSection;
  items: readonly HomeWorkflowSetupItem[] | null;
  count: number | null;
  minor: number;
  busy: boolean;
  o: HomeViewOptions;
  onEdit: (index: number | null) => void;
  onRemove: (item: unknown) => void;
}) {
  const name = sectionWords(w, kind, minor, o)[section] ?? section;
  const ready = homeWorkflowReady(kind, { minor });
  const line = ready ? homeWorkflowSectionLine(kind, section, o) : null;
  const list = homeWorkflowSectionIsList(kind, section);
  const have = items?.length ?? count ?? 0;
  return (
    <div className={f.section} data-workflows-section={section}>
      <div className={f.sectionHead}>
        <h3 className={f.sectionTitle}>
          {name}{' '}
          <span className={s.small}>
            {list ? w.setup.count(have, { count: String(have) }) : have ? w.setup.set : w.setup.notSet}
          </span>
        </h3>
        {list ? (
          <Button
            icon={Plus}
            label={fillWords(w.setup.addTo, { section: name })}
            onClick={() => onEdit(null)}
            disabled={busy}
          >
            {w.setup.add}
          </Button>
        ) : (
          <span className={s.actions}>
            <Button
              icon={Pencil}
              label={`${w.setup.edit} · ${name}`}
              onClick={() => onEdit(have ? 0 : null)}
              disabled={busy}
            >
              {have ? w.setup.edit : w.setup.set}
            </Button>
            {ready && have && homeWorkflowSectionRemovable(kind, section) ? (
              <Button
                icon={Trash2}
                label={fillWords(w.setup.removeOf, { item: name })}
                onClick={() => onRemove(null)}
                disabled={busy}
              >
                {w.setup.remove}
              </Button>
            ) : null}
          </span>
        )}
      </div>
      {line ? <p className={f.note}>{line}</p> : null}
      {list && items
        ? items.map((it, n) => {
            const title = itemTitle(w, section, it.item, n);
            const id = homeWorkflowItemId(it.item);
            const editable = homeWorkflowItemEditable(kind, section, it.item, { minor });
            return (
              <div key={id ?? n} className={f.setupItem}>
                {editable ? (
                  <span>{title}</span>
                ) : (
                  <span>
                    {title} <span className={s.small}>{w.setup.newerBox}</span>
                  </span>
                )}
                <span className={s.actions}>
                  {editable ? (
                    <Button
                      icon={Pencil}
                      label={fillWords(w.setup.editOf, { item: title })}
                      onClick={() => onEdit(n)}
                      disabled={busy}
                    >
                      {w.setup.edit}
                    </Button>
                  ) : null}
                  {id ? (
                    <Button
                      icon={Trash2}
                      label={fillWords(w.setup.removeOf, { item: title })}
                      onClick={() => onRemove(it.item)}
                      disabled={busy}
                    >
                      {w.setup.remove}
                    </Button>
                  ) : null}
                </span>
              </div>
            );
          })
        : null}
      {list && items && items.length === 0 ? <p className={f.note}>{w.setup.empty}</p> : null}
    </div>
  );
}

function PreviewBlock({
  w,
  preview,
  canSave,
  busy,
  onSave,
}: {
  w: HomeWorkflowsWords;
  preview: ReturnType<typeof homeWorkflowPreviewView>;
  canSave: boolean;
  busy: boolean;
  onSave: () => void;
}) {
  const c = w.setup.check;
  return (
    <div className={f.item} data-workflows-preview="">
      <h3 className={f.subhead}>{c.title}</h3>
      <p className={f.note}>{c.lead}</p>
      <p>
        <Tag>{w.rehearsal.tag}</Tag> <span className={s.small}>{preview.live}</span>
      </p>
      <h4 className={f.subhead}>{c.issues}</h4>
      {preview.issues.length ? (
        <ul className={f.list}>
          {preview.issues.map((i) => (
            <li key={i.key}>
              <span>
                <Tag tone={i.blocking ? 'amber' : undefined}>{i.blocking ? c.blocking : c.warning}</Tag>{' '}
                {i.text}
              </span>
              <span className={s.small}>{i.where}</span>
            </li>
          ))}
          {preview.issuesMore ? <li className={f.note}>{preview.issuesMore}</li> : null}
        </ul>
      ) : (
        <p className={f.note}>{c.none}</p>
      )}
      {preview.changes.length ? (
        <>
          <h4 className={f.subhead}>{c.changes}</h4>
          <ul className={f.list}>
            {preview.changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      ) : null}
      {preview.writes.length ? (
        <>
          <h4 className={f.subhead}>{c.writes}</h4>
          <ul className={f.list}>
            {preview.writes.map((x) => (
              <li key={x.key}>
                <span>{x.title}</span>
                <span className={s.small}>{x.detail}</span>
              </li>
            ))}
            {preview.writesMore ? <li className={f.note}>{preview.writesMore}</li> : null}
          </ul>
        </>
      ) : null}
      {preview.dryRun.length ? (
        <>
          <h4 className={f.subhead}>{c.dryRun}</h4>
          <ul className={f.list}>
            {preview.dryRun.map((d) => (
              <li key={d.key}>
                <span>
                  {d.title} <Tag>{w.rehearsal.simulated}</Tag>
                  {d.protective ? <Tag tone="sage">{w.record.protective}</Tag> : null}
                </span>
                <span className={s.small}>{d.detail}</span>
              </li>
            ))}
            {preview.dryRunMore ? <li className={f.note}>{preview.dryRunMore}</li> : null}
          </ul>
        </>
      ) : null}
      <p className={f.line}>{preview.holds}</p>
      <div className={s.actions}>
        <Button primary onClick={onSave} disabled={busy || !canSave}>
          {w.setup.save}
        </Button>
      </div>
    </div>
  );
}

/* One item's form ------------------------------------------------------------------------------------------------ */

function ItemSheet({
  w,
  kind,
  section,
  item,
  index,
  setup,
  minor,
  app,
  o,
  onClose,
}: {
  w: HomeWorkflowsWords;
  kind: WorkflowKind;
  section: HomeWorkflowSection;
  item: unknown;
  index: number | null;
  setup: Setup;
  minor: number;
  app: HomeWorkflowsPlace['app'];
  o: HomeViewOptions;
  onClose: () => void;
}) {
  const fields = homeWorkflowFields(kind, section, { minor });
  // An item this form can't hold whole is never put back with a part left out.
  const [start] = useState(() =>
    item
      ? homeWorkflowFormOf(kind, section, item, { minor })
      : homeWorkflowFormStart(kind, section, { timeZone: o.timeZone, minor }),
  );
  const [form, setForm] = useState<HomeWorkflowFormValue>(() => start ?? {});
  const [problems, setProblems] = useState<readonly HomeWorkflowFormProblem[]>([]);
  const name = sectionWords(w, kind, minor, o)[section] ?? section;
  const r = useMemo(() => homeWorkflowReadyWords(o.locale), [o.locale]);
  const near = homeWorkflowPickNear(form, setup.items);
  const pick = useMemo(
    () =>
      homeWorkflowReady(kind, { minor })
        ? {
            app,
            kind,
            items: setup.items,
            near,
            r,
            onFound: (path: Path, candidate: Parameters<typeof homeWorkflowPickFound>[2]) =>
              setForm((prev) => homeWorkflowPickFound(prev, path, candidate)),
          }
        : null,
    [app, kind, minor, setup.items, near, r],
  );
  const title =
    index === null
      ? fillWords(w.setup.addTo, { section: name })
      : fillWords(w.setup.editOf, { item: itemTitle(w, section, item, index) });
  const put = async () => {
    if (!start) return;
    const taken = new Set(
      Object.values(setup.items).flatMap((all) => all.flatMap((it) => homeWorkflowItemId(it.item) ?? [])),
    );
    const built = homeWorkflowFormBuild(kind, section, form, { minor, taken });
    if (!built.ok) {
      setProblems(built.problems);
      return;
    }
    setProblems([]);
    const next = await setup.put(built.put);
    if (next.status === 'done') onClose();
  };
  const whole = problems.filter((p) => p.path === '');
  const refused = setup.note.status === 'refused' && setup.note.step === 'putting' ? setup.note : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={title}
      pinActions
      data="workflows-item"
      actions={
        <>
          <Button onClick={onClose}>{w.setup.form.cancel}</Button>
          <Button primary onClick={() => void put()} disabled={setup.busy || !start}>
            {setup.busy ? w.setup.form.putting : w.setup.form.put}
          </Button>
        </>
      }
    >
      <div className={f.form}>
        {problems.length ? (
          <p className={f.problem} role="alert">
            {w.setup.form.problems}
          </p>
        ) : null}
        {whole.map((p) => (
          <p key={`${p.code}|${p.hint ?? ''}`} className={f.problem}>
            {problemText(w, p, o.locale)}
          </p>
        ))}
        {refused ? (
          <p className={f.problem} role="alert">
            {w.setup.refused[refused.why]}
          </p>
        ) : null}
        {start ? null : <p className={f.note}>{w.setup.newerBox}</p>}
        <PickContext.Provider value={pick}>
          <Fields
            w={w}
            fields={start ? fields : []}
            form={form}
            path={[]}
            problems={problems}
            o={o}
            onSet={(path, value) => setForm((prev) => homeWorkflowFormSet(prev, path, value))}
            onMerge={(next) => setForm((prev) => ({ ...prev, ...next }))}
          />
        </PickContext.Provider>
      </div>
    </Sheet>
  );
}

type Path = readonly (string | number)[];

function Fields({
  w,
  fields,
  form,
  path,
  problems,
  o,
  onSet,
  onMerge,
}: {
  w: HomeWorkflowsWords;
  fields: readonly HomeWorkflowField[];
  form: HomeWorkflowFormValue;
  path: Path;
  problems: readonly HomeWorkflowFormProblem[];
  o: HomeViewOptions;
  onSet: (path: Path, value: HomeWorkflowFormLeaf) => void;
  /** Sets several keys at this level at once (an inline variant's option). */
  onMerge: (value: HomeWorkflowFormValue) => void;
}) {
  const pick = useContext(PickContext);
  const wrong = (field: HomeWorkflowField) => {
    const at = [...path, field.key].join('.');
    return problems.some((p) => p.path === at || p.path.startsWith(`${at}.`));
  };
  // An id made from the name and a device named by its value are never asked for, unless one can't be found.
  const shown = fields.filter((x) => x.kind !== 'text' || (!x.own && (!x.filled || wrong(x))));
  const draw = (all: readonly HomeWorkflowField[]) =>
    all.map((field) => (
      <FieldView
        key={field.kind === 'variant' && field.inline ? `${field.tag}:inline` : field.key}
        w={w}
        field={field}
        form={form}
        path={path}
        problems={problems}
        o={o}
        onSet={onSet}
        onMerge={onMerge}
      />
    ));
  const fine = shown.filter((x) => x.more);
  return (
    <>
      {draw(shown.filter((x) => !x.more))}
      {fine.length && pick ? (
        <details className={f.fold} open={fine.some(wrong) || undefined} data-fine="">
          <summary>
            <span>{pick.r.setup.more}</span>
          </summary>
          <p className={f.note}>{pick.r.setup.moreLine}</p>
          {draw(fine)}
        </details>
      ) : null}
    </>
  );
}

function FieldView({
  w,
  field,
  form,
  path,
  problems,
  o,
  onSet,
  onMerge,
}: {
  w: HomeWorkflowsWords;
  field: HomeWorkflowField;
  form: HomeWorkflowFormValue;
  path: Path;
  problems: readonly HomeWorkflowFormProblem[];
  o: HomeViewOptions;
  onSet: (path: Path, value: HomeWorkflowFormLeaf) => void;
  onMerge: (value: HomeWorkflowFormValue) => void;
}) {
  const id = useId();
  const pick = useContext(PickContext);
  const here = [...path, field.key];
  const at = here.join('.');
  const problem = problems.find((p) => p.path === at) ?? null;
  const value = form[field.key];
  const label = fieldLabel(w, field);
  const more = (hint: string | null) =>
    hint || problem ? (
      <div className={f.fieldMore} id={`${id}-more`}>
        {hint ? <p className={f.note}>{hint}</p> : null}
        {problem ? <p className={f.problem}>{problemText(w, problem, o.locale)}</p> : null}
      </div>
    ) : null;
  const described = { 'aria-describedby': `${id}-more`, 'aria-invalid': problem ? true : undefined };
  const formats = w.setup.form.format as Readonly<Record<string, string>>;

  switch (field.kind) {
    case 'text':
    case 'number':
    case 'list': {
      const words = problem ? problemText(w, problem, o.locale) : null;
      const typed = typeof value === 'string' ? value : '';
      if (field.kind !== 'number' && field.pick)
        return (
          <PickView
            field={field}
            pick={field.pick}
            label={label}
            value={typed}
            path={here}
            problem={words}
            onSet={(v) => onSet(here, v)}
            o={o}
          />
        );
      if (field.kind === 'text' && field.format === 'monthDay' && pick)
        return (
          <MonthDayView
            label={label}
            value={typed}
            problem={words}
            onSet={(v) => onSet(here, v)}
            r={pick.r}
            o={o}
          />
        );
      const number = (n: number) => new Intl.NumberFormat(o.locale ?? undefined).format(n);
      const hint =
        field.kind === 'number'
          ? fillWords(w.setup.form.range, {
              min: number(homeWorkflowFieldRange(field).min),
              max: number(homeWorkflowFieldRange(field).max),
            })
          : field.kind === 'list'
            ? `${w.setup.form.listHint} ${formats[field.format] ?? ''}`.trim()
            : ((field.named ? formats.name : formats[field.format]) ?? null);
      return (
        <div className={f.field}>
          <label htmlFor={id}>{label}</label>
          <input
            id={id}
            type="text"
            inputMode={field.kind === 'number' ? 'decimal' : undefined}
            autoComplete="off"
            spellCheck={false}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onSet(here, e.target.value)}
            {...described}
          />
          {more(hint)}
        </div>
      );
    }
    case 'bool':
      return (
        <label className={f.option}>
          <input type="checkbox" checked={value === true} onChange={(e) => onSet(here, e.target.checked)} />
          <span>{label}</span>
        </label>
      );
    case 'choice': {
      if (field.options.length <= 1)
        return (
          <div className={f.field}>
            <span className={f.legend}>{label}</span>
            <span className={f.fixed}>
              {choiceLabel(w, field.set, String(value ?? field.options[0] ?? ''))}
            </span>
          </div>
        );
      return (
        <div className={f.field}>
          <label htmlFor={id}>{label}</label>
          <select
            id={id}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onSet(here, e.target.value)}
            {...described}
          >
            {field.options.map((opt) => (
              <option key={opt} value={opt}>
                {choiceLabel(w, field.set, opt)}
              </option>
            ))}
          </select>
          {more(field.explain && typeof value === 'string' ? choiceHint(w, field.set, value) : null)}
        </div>
      );
    }
    case 'days':
    case 'roles': {
      const chosen = Array.isArray(value) ? (value as readonly string[]) : [];
      const options =
        field.kind === 'days'
          ? homeWorkflowWeekdays(o).map((d) => ({ value: d.day, label: d.long }))
          : ROLES.map((r) => ({ value: r, label: homeRoleView(r, o.locale).label }));
      return (
        <fieldset className={f.fields} aria-describedby={problem ? `${id}-more` : undefined}>
          <legend className={f.legend}>{label}</legend>
          <div className={f.inline}>
            {options.map((opt) => (
              <label key={opt.value} className={f.option}>
                <input
                  type="checkbox"
                  checked={chosen.includes(opt.value)}
                  onChange={(e) =>
                    onSet(
                      here,
                      e.target.checked ? [...chosen, opt.value] : chosen.filter((x) => x !== opt.value),
                    )
                  }
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
          {more(null)}
        </fieldset>
      );
    }
    case 'marks':
      return (
        <MarksView
          label={label}
          options={field.options.map((x) => ({ value: x, label: choiceLabel(w, field.set, x) }))}
          value={Array.isArray(value) ? (value as readonly string[]) : []}
          onSet={(v) => onSet(here, v)}
        />
      );
    case 'fixed':
      return (
        <div className={f.field}>
          <span className={f.legend}>{label}</span>
          <span className={f.fixed}>
            {field.value === 'simulated' ? (
              <Tag>{w.rehearsal.simulated}</Tag>
            ) : typeof field.value === 'boolean' ? (
              field.value ? (
                w.setup.form.on
              ) : (
                w.setup.form.off
              )
            ) : (
              field.value
            )}
          </span>
        </div>
      );
    case 'group': {
      const on = value !== null && typeof value === 'object' && !Array.isArray(value);
      const hints = w.hint as Readonly<Record<string, string>>;
      return (
        <fieldset className={f.group}>
          <legend className={f.legend}>{label}</legend>
          {field.optional ? (
            <label className={f.option}>
              <input
                type="checkbox"
                checked={on}
                onChange={(e) => onSet(here, e.target.checked ? homeWorkflowGroupStart(field, o) : null)}
              />
              <span>{fillWords(w.setup.form.include, { group: label })}</span>
            </label>
          ) : null}
          {field.hint && hints[field.hint] ? <p className={f.note}>{hints[field.hint]}</p> : null}
          {problem ? <p className={f.problem}>{problemText(w, problem, o.locale)}</p> : null}
          {on ? (
            <Fields
              w={w}
              fields={field.fields}
              form={value as HomeWorkflowFormValue}
              path={here}
              problems={problems}
              o={o}
              onSet={onSet}
              onMerge={(next) => onSet(here, { ...(value as HomeWorkflowFormValue), ...next })}
            />
          ) : null}
        </fieldset>
      );
    }
    case 'variant': {
      const inline = field.inline === true;
      const holder = inline ? form : ((value ?? {}) as HomeWorkflowFormValue);
      const tagKey = field.tag;
      const tag = String(homeWorkflowFormGet(holder, [tagKey]) ?? Object.keys(field.options)[0] ?? '');
      const options = Object.keys(field.options);
      const choose = (option: string) => {
        const start = homeWorkflowVariantStart(field, option, o);
        if (inline) onMerge(start);
        else onSet(here, start);
      };
      return (
        <>
          <div className={f.field}>
            <label htmlFor={id}>{label}</label>
            <select id={id} value={tag} onChange={(e) => choose(e.target.value)}>
              {options.map((opt) => (
                <option key={opt} value={opt}>
                  {choiceLabel(w, field.set, opt)}
                </option>
              ))}
            </select>
            {field.explain && choiceHint(w, field.set, tag) ? (
              <div className={f.fieldMore}>
                <p className={f.note}>{choiceHint(w, field.set, tag)}</p>
              </div>
            ) : null}
          </div>
          <Fields
            w={w}
            fields={field.options[tag] ?? []}
            form={holder}
            path={inline ? path : here}
            problems={problems}
            o={o}
            onSet={onSet}
            onMerge={inline ? onMerge : (next) => onSet(here, { ...holder, ...next })}
          />
        </>
      );
    }
    case 'rows': {
      const rows = Array.isArray(value) ? (value as readonly HomeWorkflowFormValue[]) : [];
      const hints = w.hint as Readonly<Record<string, string>>;
      return (
        <fieldset className={f.group}>
          <legend className={f.legend}>{label}</legend>
          {field.hint && hints[field.hint] ? <p className={f.note}>{hints[field.hint]}</p> : null}
          {problem ? <p className={f.problem}>{problemText(w, problem, o.locale)}</p> : null}
          {rows.map((row, n) => {
            const rowLabel = fillWords(w.setup.form.row, { n: String(n + 1) });
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no ids of their own; their place is who they are
              <fieldset key={n} className={f.group}>
                <legend className={f.legend}>{rowLabel}</legend>
                <Fields
                  w={w}
                  fields={field.fields}
                  form={row}
                  path={[...here, n]}
                  problems={problems}
                  o={o}
                  onSet={onSet}
                  onMerge={(next) => onSet([...here, n], { ...row, ...next })}
                />
                {rows.length > field.min ? (
                  <Button
                    icon={Trash2}
                    onClick={() =>
                      onSet(
                        here,
                        rows.filter((_, i) => i !== n),
                      )
                    }
                    label={`${fillWords(w.setup.form.removeRow, { n: String(n + 1) })} · ${label}`}
                  >
                    {fillWords(w.setup.form.removeRow, { n: String(n + 1) })}
                  </Button>
                ) : null}
              </fieldset>
            );
          })}
          {rows.length < field.max ? (
            <Button icon={Plus} onClick={() => onSet(here, [...rows, homeWorkflowGroupStart(field, o)])}>
              {w.setup.form.addRow}
            </Button>
          ) : null}
        </fieldset>
      );
    }
  }
}
