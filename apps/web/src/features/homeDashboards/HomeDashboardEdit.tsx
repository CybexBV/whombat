/* Edit the dashboard in place. Live cards are inert while editing, including in the picker. */

import { Link, useNavigate } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import type { DashboardSectionKind, DashboardView } from '@whombat/client/home-box-app';
import {
  DASH_SHOW_WHEN,
  type DashDraft,
  type DashEdit,
  type DashPickKind,
  type DashShowWhen,
  dashAirSlot,
  dashCanAddItems,
  dashDraftSave,
  dashFigure,
  dashItemFixed,
  dashItems,
  type HomeDashboardWords,
  homeAppError,
  homeDashboardPagesSpoken,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  type DashboardEditor,
  homeDashboardConflict,
  LIGHTS_ON,
  useDashboardEditor,
  useDashPicker,
  useDashTitleField,
  useHomeDashboardEditing,
  useHomeDashboardSave,
} from '@whombat/client/home-box-app/react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Eye,
  GripVertical,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { WidgetLibrary, WidgetPreview } from './DashboardPreview';
import { CardHead, DashSwitch, Heading } from './dashParts';
import { Dashboard } from './HomeDashboard';
import s from './HomeDashboards.module.css';
import ms from './HomeDashboardsManage.module.css';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

export function HomeDashboardEdit({
  here,
  id,
  pageKey,
  o,
}: {
  here: HomeBoxHere;
  id: string;
  pageKey: string | null;
  o: HomeViewOptions;
}) {
  const w = homeDashboardWords(o.locale);
  const paged = homeDashboardPagesSpoken(here.state.phase === 'open' ? here.state.api : here.version);
  // A live change reads the dashboard again but keeps the editor and its unsaved edits; a conflict on Done opens the
  // newer version.
  const { read, view, key, reopen } = useHomeDashboardEditing(here.app, id, paged ? { page: pageKey } : null);
  // Kept above the editor, which opens again on the newer revision after a conflict.
  const [problem, setProblem] = useState<string | null>(null);
  if (!view)
    return (
      <div className={s.root}>
        <div className={s.dash}>
          <p className={s.state}>{read.isError ? w.page.failed : w.page.loading}</p>
        </div>
      </div>
    );
  return (
    <Editor
      key={key}
      here={here}
      view={view}
      pageKey={pageKey}
      o={o}
      w={w}
      problem={problem}
      setProblem={setProblem}
      reopen={reopen}
    />
  );
}

/** Drag a grip onto another of its list, or move it with the arrow keys; both make single steps the reducer checks. */
const DRAG = 'application/x-whombat-dash';

function Grip({ list, index, count, label, move }: GripProps) {
  return (
    <button
      type="button"
      className={ms.grip}
      aria-label={label}
      draggable
      onDragStart={(ev) => {
        ev.dataTransfer.setData(DRAG, `${list}:${index}`);
        ev.dataTransfer.effectAllowed = 'move';
        const block = ev.currentTarget.closest('[data-drag-block]');
        if (block) ev.dataTransfer.setDragImage(block, 12, 12);
      }}
      onKeyDown={(ev) => {
        const by =
          ev.key === 'ArrowUp' || ev.key === 'ArrowLeft'
            ? -1
            : ev.key === 'ArrowDown' || ev.key === 'ArrowRight'
              ? 1
              : 0;
        if (!by || index + by < 0 || index + by >= count) return;
        ev.preventDefault();
        move(index, index + by);
      }}
    >
      <Icon icon={GripVertical} size={14} />
    </button>
  );
}
interface GripProps {
  list: string;
  index: number;
  count: number;
  label: string;
  move: (from: number, to: number) => void;
}

/** What a block in a list needs to take a dropped grip of the same list. */
function dropOn(list: string, index: number, move: (from: number, to: number) => void) {
  return {
    'data-drag-block': '',
    onDragOver: (ev: DragEvent) => {
      if (ev.dataTransfer.types.includes(DRAG)) ev.preventDefault();
    },
    onDrop: (ev: DragEvent) => {
      const [from, at] = ev.dataTransfer.getData(DRAG).split(':');
      if (from !== list || at === undefined) return;
      ev.preventDefault();
      ev.stopPropagation();
      move(Number(at), index);
    },
  };
}

function Editor({
  here,
  view,
  pageKey,
  o,
  w,
  problem,
  setProblem,
  reopen,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  pageKey: string | null;
  o: HomeViewOptions;
  w: HomeDashboardWords;
  problem: string | null;
  setProblem: (text: string | null) => void;
  /** After a conflict: open the newer revision the refusal names. */
  reopen: (revision: number) => void;
}) {
  const e = w.edit;
  const editor = useDashboardEditor(
    here,
    view,
    pageKey,
    here.state.phase === 'open' ? here.state.api : here.version,
    o,
  );
  const { draft, edit, adding, preview } = editor;
  const [shut, setShut] = useState(false);
  const layout = useRef<HTMLDivElement>(null);
  const previous = useRef(adding);
  const count = editor.input.page.sections.length;
  const previousCount = useRef(count);
  useEffect(() => {
    const opened = previous.current;
    previous.current = adding;
    const inserted = count > previousCount.current;
    previousCount.current = count;
    if (adding === 'kinds') {
      layout.current?.querySelector<HTMLInputElement>('[type="search"]')?.focus();
    } else if (adding) {
      layout.current?.querySelector('[data-dash-picker]')?.scrollIntoView?.({ block: 'nearest' });
    } else if (opened || inserted) {
      layout.current
        ?.querySelector('[data-widget-preview] > [aria-expanded="true"]')
        ?.closest('[data-dash-edit-section]')
        ?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [adding, count]);
  const save = useHomeDashboardSave(here.app);
  const toast = useToast();
  const navigate = useNavigate();
  const back = `${here.base}/dashboards/${view.dashboard.id}`;
  const page = draft.pages[draft.page];
  const done = () => {
    setProblem(null);
    save.mutate(dashDraftSave(draft), {
      onSuccess: () => {
        const key = draft.pages[draft.page]?.key;
        void navigate({
          to: back as never,
          search: (key && key !== draft.pages[0]?.key ? { page: key } : {}) as never,
        });
      },
      onError: (err) => {
        const code = homeAppError(err)?.code;
        const newer = homeDashboardConflict(err);
        if (newer !== null) reopen(newer);
        const text =
          code === 'conflict'
            ? e.conflict
            : code === 'too_big'
              ? e.tooBig
              : code === 'not_found'
                ? e.notFound
                : e.failed;
        setProblem(text);
        toast.show(text);
      },
    });
  };
  const movePage = (from: number, to: number) => edit({ type: 'move', list: 'pages', from, to });
  const moveSection = (from: number, to: number) => edit({ type: 'move', list: 'sections', from, to });
  function openLibrary() {
    setShut(false);
    editor.browse();
  }
  if (preview)
    return (
      <div className={s.root}>
        <div className={ms.previewBar}>
          <button type="button" className={cx(s.btn, s.btnPri)} onClick={() => editor.setPreview(false)}>
            {e.resume}
          </button>
        </div>
        <div inert aria-hidden="true" data-dash-preview="">
          <Dashboard
            here={here}
            view={editor.input.view}
            pageKey={editor.input.page.key}
            o={o}
            asStart={false}
            paged={false}
            preview
          />
        </div>
      </div>
    );
  return (
    <div className={s.root} data-dash-editor={view.dashboard.id}>
      <div className={cx(s.dash, s.dashEdit)}>
        <section className={cx(s.card, ms.editbar)}>
          <CardHead
            icon={Pencil}
            title={fill(e.editing, { name: draft.name })}
            sub={draft.shared ? e.shared : e.personal}
            end={
              <>
                <Link to={back as never} className={cx(s.btn, s.btnSm)}>
                  {e.cancel}
                </Link>
                <button
                  type="button"
                  className={cx(s.btn, s.btnSm, s.btnPri)}
                  onClick={done}
                  disabled={save.isPending}
                  data-dash-done=""
                >
                  {save.isPending ? e.saving : e.done}
                </button>
              </>
            }
          />
        </section>
        {problem ? (
          <p className={ms.error} role="alert">
            {problem}
          </p>
        ) : null}
        <div className={ms.toolbar}>
          <button type="button" className={cx(s.btn, s.btnSm)} onClick={openLibrary}>
            <Icon icon={Plus} size={15} />
            {e.addSection}
          </button>
          <button
            type="button"
            className={cx(s.btn, s.btnSm)}
            disabled={!editor.canUndo}
            onClick={() => edit({ type: 'undo' })}
          >
            {e.undo}
          </button>
          <button
            type="button"
            className={cx(s.btn, s.btnSm)}
            onClick={() => {
              editor.close();
              editor.setPreview(true);
            }}
          >
            {e.preview}
          </button>
          <small>{e.hint}</small>
        </div>
        <div ref={layout} className={cx(ms.elayout, adding === null && shut && ms.wide)}>
          <div className={cx(adding !== null && ms.editorAside)}>
            <Heading>{e.pages}</Heading>
            <div className={ms.epages}>
              {draft.pages.map((p, i) => (
                <span
                  key={p.key}
                  className={ms.epage}
                  aria-current={i === draft.page ? 'true' : undefined}
                  {...dropOn('pages', i, movePage)}
                >
                  <Grip list="pages" index={i} count={draft.pages.length} label={e.drag} move={movePage} />
                  <button
                    type="button"
                    className={ms.epageName}
                    onClick={() => edit({ type: 'page', index: i })}
                  >
                    {p.title}
                    {p.bar ? <span className={ms.barMark}>{e.inBar}</span> : null}
                  </button>
                  <button
                    type="button"
                    className={ms.x}
                    aria-label={fill(e.removeItem, { name: p.title })}
                    disabled={draft.pages.length <= 1}
                    onClick={() => edit({ type: 'pageRemove', index: i })}
                  >
                    <Icon icon={X} size={13} />
                  </button>
                </span>
              ))}
              <button
                type="button"
                className={ms.eadd}
                onClick={() => edit({ type: 'pageAdd', title: e.newPage })}
              >
                <Icon icon={Plus} size={15} />
                {e.addPage}
              </button>
            </div>
            {page ? (
              <>
                <div className={ms.epageOpts}>
                  <label className={ms.epageTitle}>
                    <span className={s.label}>{e.pageTitle}</span>
                    <input
                      className={ms.field}
                      defaultValue={page.title}
                      key={`${page.key}-${page.title}`}
                      maxLength={80}
                      onBlur={(ev) => edit({ type: 'pageTitle', index: draft.page, title: ev.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnSm)}
                    aria-pressed={page.bar}
                    onClick={() => edit({ type: 'pageBar', index: draft.page })}
                  >
                    {fill(page.bar ? e.barOff : e.barOn, { name: page.title })}
                  </button>
                </div>
                <Heading>{fill(e.sections, { page: page.title })}</Heading>
                {page.sections.length === 0 ? <p className={s.quiet}>{w.page.empty}</p> : null}
                {page.sections.map((sec, i) => (
                  <EditSection
                    // biome-ignore lint/suspicious/noArrayIndexKey: sections have no id; their place on the page is their key
                    key={`${page.key}-${i}-${sec.kind}`}
                    draft={draft}
                    index={i}
                    count={page.sections.length}
                    w={w}
                    edit={edit}
                    moveSection={moveSection}
                    editor={editor}
                    onAddItems={() => editor.browse(i)}
                  />
                ))}
                <button
                  type="button"
                  className={cx(ms.eadd, ms.eaddWide)}
                  onClick={openLibrary}
                  aria-expanded={adding !== null}
                  data-dash-add-section=""
                >
                  <Icon icon={Plus} size={17} />
                  {e.addSection}
                </button>
              </>
            ) : null}
          </div>
          {adding === null && shut ? null : adding && adding !== 'kinds' ? (
            <Picker key={`${adding}-${editor.into}`} editor={editor} kind={adding} />
          ) : (
            <WidgetLibrary
              editor={editor}
              onClose={() => {
                editor.close();
                setShut(true);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function EditSection({
  editor,
  draft,
  index,
  count,
  w,
  edit,
  moveSection,
  onAddItems,
}: {
  draft: DashDraft;
  index: number;
  count: number;
  w: HomeDashboardWords;
  edit: (a: DashEdit) => void;
  moveSection: (from: number, to: number) => void;
  editor: DashboardEditor;
  onAddItems: () => void;
}) {
  const e = w.edit;
  const sec = draft.pages[draft.page]?.sections[index];
  const [title, setTitle] = useDashTitleField(sec?.title ?? '');
  if (!sec) return null;
  const items = dashItems(draft, sec, e.lightsOn, { item: e.offItem, home: w.chips.home });
  const kind = w.kinds[sec.kind].name;
  const moveItem = (from: number, to: number) => editor.edit({ type: 'move', list: index, from, to });
  const selected = editor.selected === index;
  const setOption = (option: string | boolean) => edit({ type: 'sectionOptions', index, option });
  const section = editor.sections.find((x) => x.key === `${index}-${sec.kind}`);
  const toggle =
    sec.kind === 'lights'
      ? { on: sec.all, label: e.allRow }
      : sec.kind === 'readings'
        ? { on: sec.items.every((item) => item.chart), label: e.chart }
        : sec.kind === 'greeting'
          ? { on: sec.mode, label: e.showMode }
          : null;
  return (
    <div
      className={cx(ms.esec, selected && ms.selected)}
      data-dash-edit-section={sec.kind}
      {...dropOn('sections', index, moveSection)}
    >
      <div className={ms.eh}>
        <Grip list="sections" index={index} count={count} label={e.drag} move={moveSection} />
        <span className={ms.kind}>{kind}</span>
        <input
          className={ms.ttl}
          aria-label={e.titleLabel}
          placeholder={e.noTitle}
          value={title}
          maxLength={40}
          onChange={(ev) => setTitle(ev.target.value)}
          onBlur={(ev) => {
            if (ev.target.value.trim() !== (sec.title ?? ''))
              edit({ type: 'sectionTitle', index, title: ev.target.value });
          }}
        />
        <span className={ms.ehActs}>
          <button
            type="button"
            aria-label={e.up}
            disabled={index === 0}
            onClick={() => edit({ type: 'sectionMove', index, by: -1 })}
          >
            <Icon icon={ChevronUp} size={15} />
          </button>
          <button
            type="button"
            aria-label={e.down}
            disabled={index === count - 1}
            onClick={() => edit({ type: 'sectionMove', index, by: 1 })}
          >
            <Icon icon={ChevronDown} size={15} />
          </button>
          <button type="button" aria-label={e.remove} onClick={() => edit({ type: 'sectionRemove', index })}>
            <Icon icon={Trash2} size={15} />
          </button>
        </span>
      </div>
      <WidgetPreview
        editor={editor}
        section={section}
        label={fill(e.editWidget, { name: sec.title ?? kind })}
        expanded={selected}
        onSelect={() => {
          editor.close();
          editor.select(selected ? null : index);
        }}
      />
      {draft.widgets ? (
        <ShowWhen
          e={e}
          when={sec.showWhen ?? null}
          onChange={(when) => edit({ type: 'sectionShowWhen', index, when })}
        />
      ) : null}
      {selected ? (
        <div className={ms.settings}>
          {sec.kind === 'gauge' ? (
            <GaugeRange
              key={`${sec.value}-${sec.min}-${sec.max}`}
              e={e}
              min={sec.min}
              max={sec.max}
              onChange={(min, max) => edit({ type: 'sectionRange', index, min, max })}
            />
          ) : null}
          {toggle ? (
            <div className={ms.option}>
              <DashSwitch label={toggle.label} on={toggle.on} onChange={setOption} />
              {toggle.label}
            </div>
          ) : null}
          {sec.kind === 'rooms' ? (
            <div className={ms.segc}>
              {(['tiles', 'rows'] as const).map((x) => (
                <button type="button" key={x} aria-pressed={sec.style === x} onClick={() => setOption(x)}>
                  {e.style[x]}
                </button>
              ))}
            </div>
          ) : null}
          {sec.kind === 'note' ? (
            <textarea
              className={ms.ptext}
              key={sec.text}
              aria-label={e.pick.note}
              defaultValue={sec.text}
              maxLength={280}
              onBlur={(ev) => {
                if (ev.target.value.trim() && ev.target.value.trim() !== sec.text) setOption(ev.target.value);
                else ev.target.value = sec.text;
              }}
            />
          ) : null}
          <button type="button" className={cx(s.btn, s.btnSm)} onClick={() => editor.select(null)}>
            {e.close}
          </button>
        </div>
      ) : null}
      {selected && (items.length > 0 || dashCanAddItems(sec)) ? (
        <div className={ms.eitems}>
          {items.map((it, j) => (
            <span key={it.key} className={ms.eitem} {...dropOn(`items-${index}`, j, moveItem)}>
              <Grip list={`items-${index}`} index={j} count={items.length} label={e.drag} move={moveItem} />
              {it.name}
              {dashItemFixed(sec, j) ? null : (
                <button
                  type="button"
                  className={ms.x}
                  aria-label={fill(e.removeItem, { name: it.name })}
                  onClick={() => edit({ type: 'itemRemove', section: index, item: j })}
                >
                  <Icon icon={X} size={13} />
                </button>
              )}
            </span>
          ))}
          {dashCanAddItems(sec) ? (
            <button type="button" className={ms.eadd} onClick={onAddItems}>
              <Icon icon={Plus} size={14} />
              {e.add}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** When a widget shows (Home API 2.38). Every widget shows while editing, so the choice is written beside it. */
function ShowWhen({
  e,
  when,
  onChange,
}: {
  e: HomeDashboardWords['edit'];
  when: DashShowWhen | null;
  onChange: (when: DashShowWhen | null) => void;
}) {
  return (
    <label className={ms.showWhen} data-dash-show-when={when ?? 'always'}>
      <Icon icon={Eye} size={17} />
      <span className={ms.showWhenLabel}>{e.showWhen}</span>
      <select
        className={ms.field}
        value={when ?? ''}
        title={e.showWhenHint}
        onChange={(ev) => onChange((ev.target.value || null) as DashShowWhen | null)}
      >
        <option value="">{e.when.always}</option>
        {DASH_SHOW_WHEN.map((x) => (
          <option key={x} value={x}>
            {e.when[x]}
          </option>
        ))}
      </select>
      {when ? <small className={ms.showWhenHint}>{e.showWhenHint}</small> : null}
    </label>
  );
}

/** A gauge's range, saved when both ends make sense. */
function GaugeRange({
  e,
  min,
  max,
  onChange,
}: {
  e: HomeDashboardWords['edit'];
  min: number;
  max: number;
  onChange: (min: number, max: number) => void;
}) {
  const [low, setLow] = useState(String(min));
  const [high, setHigh] = useState(String(max));
  const lo = Number(low.replace(',', '.'));
  const hi = Number(high.replace(',', '.'));
  const bad =
    low.trim() === '' || high.trim() === '' || !Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi;
  const commit = () => {
    if (!bad && (lo !== min || hi !== max)) onChange(lo, hi);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: two labelled fields under one name, not a form of their own
    <span className={ms.range} role="group" aria-label={e.range}>
      <label>
        <span className={s.label}>{e.rangeMin}</span>
        <input
          className={ms.field}
          inputMode="decimal"
          value={low}
          aria-invalid={bad || undefined}
          onChange={(ev) => setLow(ev.target.value)}
          onBlur={commit}
        />
      </label>
      <label>
        <span className={s.label}>{e.rangeMax}</span>
        <input
          className={ms.field}
          inputMode="decimal"
          value={high}
          aria-invalid={bad || undefined}
          onChange={(ev) => setHigh(ev.target.value)}
          onBlur={commit}
        />
      </label>
      {bad ? (
        <small className={ms.error} role="alert">
          {e.rangeBad}
        </small>
      ) : null}
    </span>
  );
}

function pickTitle(kind: DashboardSectionKind, pick: DashPickKind, e: HomeDashboardWords['edit']): string {
  if (kind in e.pickMore) return e.pickMore[kind as keyof typeof e.pickMore];
  switch (kind) {
    case 'climate':
    case 'greeting':
    case 'lights':
    case 'blinds':
    case 'switches':
    case 'chips':
      return e.pick[kind];
    default:
      return pick === 'rooms'
        ? e.pick.rooms
        : pick === 'scenes'
          ? e.pick.scenes
          : pick === 'pages'
            ? e.pick.pages
            : pick === 'note'
              ? e.pick.note
              : e.pick.values;
  }
}

function Picker({ editor, kind }: { editor: DashboardEditor; kind: DashboardSectionKind }) {
  const {
    w,
    input: { o },
    close: onClose,
    add: onAdd,
  } = editor;
  const onBack = () => editor.browse();
  const e = w.edit;
  const {
    pick,
    max,
    min,
    unit,
    find,
    setFind,
    picked,
    chart,
    setChart,
    all,
    setAll,
    style,
    setStyle,
    text,
    setText,
    toggle,
    rooms,
    sceneList,
    pageList,
    groups,
    lightsOnShown,
    offsShown,
    made,
    loading,
    empty,
    sample,
  } = useDashPicker(editor, kind);
  const title = pickTitle(kind, pick, e);

  const row = (key: string, name: string, line: string | null, val: string | null) => {
    const on = picked.includes(key);
    return (
      // biome-ignore lint/a11y/useSemanticElements: a whole row to tap, with its own tick drawn like the mock's
      <button
        key={key}
        type="button"
        className={ms.vrow}
        role="checkbox"
        aria-checked={on}
        onClick={() => toggle(key)}
      >
        <span className={cx(ms.cbox, on && ms.cboxOn)} aria-hidden="true">
          {on ? <Icon icon={Check} size={13} /> : null}
        </span>
        <span className={s.tx}>
          <b>{name}</b>
          {line ? <small>{line}</small> : null}
        </span>
        {val ? <span className={cx(s.val, ms.vval)}>{val}</span> : null}
      </button>
    );
  };

  return (
    <aside className={ms.panel} aria-label={title} data-dash-picker={kind}>
      <div className={ms.phd}>
        <button type="button" className={cx(s.btn, s.btnSm, s.btnGhost, ms.pback)} onClick={onBack}>
          <Icon icon={ChevronLeft} size={15} />
          {e.backKinds}
        </button>
        <span className={cx(s.spacer, ms.pspacer)} />
        <button
          type="button"
          className={cx(s.btn, s.btnSm, s.btnIcon)}
          aria-label={e.close}
          onClick={onClose}
        >
          <Icon icon={X} size={16} />
        </button>
      </div>
      <div className={ms.pbody}>
        <b className={ms.ptitle}>{title}</b>
        {pick === 'values' ? (
          <span className={ms.pfind}>
            <Icon icon={Search} size={16} />
            <input
              aria-label={e.find}
              placeholder={e.find}
              value={find}
              onChange={(ev) => setFind(ev.target.value)}
            />
          </span>
        ) : null}
        {pick !== 'note' ? (
          <div className={ms.popts}>
            {kind === 'readings' ? (
              <>
                <DashSwitch on={chart} label={e.chart} onChange={setChart} />
                {e.chart}
              </>
            ) : null}
            {kind === 'lights' ? (
              <>
                <DashSwitch on={all} label={e.allRow} onChange={setAll} />
                {e.allRow}
              </>
            ) : null}
            {kind === 'rooms' ? (
              // biome-ignore lint/a11y/useSemanticElements: two toggle buttons, not a fieldset of inputs
              <span className={ms.segc} role="group" aria-label={w.kinds.rooms.name}>
                <button type="button" aria-pressed={style === 'tiles'} onClick={() => setStyle('tiles')}>
                  {e.style.tiles}
                </button>
                <button type="button" aria-pressed={style === 'rows'} onClick={() => setStyle('rows')}>
                  {e.style.rows}
                </button>
              </span>
            ) : null}
            {unit ? <span>{fill(e.sameUnit, { unit })}</span> : null}
            <span className={ms.pmax}>
              {min > 1 && picked.length < min ? fill(e.atLeast, { n: min }) : fill(e.max, { n: max })}
            </span>
          </div>
        ) : null}
      </div>
      <div className={ms.vlist}>
        {sample ? (
          <div className={ms.pbody}>
            <WidgetPreview editor={editor} section={sample} compact />
          </div>
        ) : null}
        {loading ? <p className={ms.vh}>{e.loading}</p> : null}
        {lightsOnShown ? row(LIGHTS_ON, e.lightsOn, null, null) : null}
        {offsShown.length > 0 ? (
          <div data-dash-pick-offs="">
            <p className={ms.vh}>{e.allOff}</p>
            {offsShown.map((r) => row(r.key, r.name, r.line, null))}
          </div>
        ) : null}
        {groups.map((g) => (
          <div key={g.room}>
            <p className={ms.vh}>{g.room}</p>
            {g.values.map((v) => {
              const slot = kind === 'air' ? dashAirSlot(v) : null;
              return row(
                v.value,
                v.name,
                slot ? `${e.slots[slot]} · ${v.deviceName}` : v.deviceName,
                dashFigure(v.reading, o.locale).text,
              );
            })}
          </div>
        ))}
        {pick === 'rooms' ? rooms.map((r) => row(r.room, r.name, null, null)) : null}
        {pick === 'scenes' ? sceneList.map((x) => row(x.scene, x.name, null, null)) : null}
        {pick === 'pages' ? pageList.map((p) => row(p.key, p.title, null, null)) : null}
        {pick === 'note' ? (
          <textarea
            className={ms.ptext}
            aria-label={e.pick.note}
            maxLength={280}
            value={text}
            onChange={(ev) => setText(ev.target.value)}
          />
        ) : null}
        {empty ? (
          <p className={ms.vh}>{kind in e.needs ? e.needs[kind as keyof typeof e.needs] : e.nothing}</p>
        ) : null}
      </div>
      <div className={ms.pfoot}>
        {pick !== 'note' ? (
          <span className={cx(s.btn, ms.pbtn, ms.pcount)} aria-live="polite">
            {fill(e.picked, { n: picked.length })}
          </span>
        ) : null}
        <button
          type="button"
          className={cx(s.btn, s.btnPri, ms.pbtn)}
          disabled={!made}
          onClick={() => made && onAdd(made)}
          data-dash-pick-add=""
        >
          {pick === 'note' || picked.length <= 1 ? e.addIt : fill(e.addN, { n: picked.length })}
        </button>
      </div>
    </aside>
  );
}
