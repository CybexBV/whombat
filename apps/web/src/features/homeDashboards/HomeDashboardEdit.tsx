/* Edit the dashboard in place. Live cards are inert while editing, including in the picker. */

import { Link, useNavigate } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import type { DashboardSectionKind, DashboardView } from '@whombat/client/home-box-app';
import {
  DASH_ALERT_LIMIT,
  DASH_ALERT_MINUTES,
  DASH_POWER_WATTS,
  DASH_TILE_ICONS,
  DASH_TILE_TAPS,
  DASH_TILE_TONES,
  type DashboardSection,
  type DashDraft,
  type DashEdit,
  type DashPickKind,
  type DashShowWhen,
  type DashWidth,
  dashAirSlot,
  dashboardSectionWidth,
  dashboardUsesGrid,
  dashCanAddItems,
  dashDraftSave,
  dashFigure,
  dashGroupOf,
  dashGroups,
  dashItemFixed,
  dashItems,
  dashPageShowWhen,
  dashWidthOf,
  dashWidthsFor,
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
  SlidersHorizontal,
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
  const grid = draft.layout && dashboardUsesGrid(editor.sections);
  const [shut, setShut] = useState(grid);
  const [pageSettings, setPageSettings] = useState(false);
  const arrangingGrid = grid && shut && adding === null;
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
    setShut(grid);
    editor.browse();
  }
  if (preview)
    return (
      <div className={s.root}>
        <div className={ms.previewBar} data-dash-preview-bar="">
          {draft.layout ? (
            <span className={ms.barText}>
              <b>{e.previewTitle}</b>
              <small>{e.previewHint}</small>
            </span>
          ) : null}
          <button type="button" className={cx(s.btn, s.btnPri)} onClick={() => editor.setPreview(false)}>
            {draft.layout ? (
              <>
                <Icon icon={Pencil} size={15} />
                {e.backToEdit}
              </>
            ) : (
              e.resume
            )}
          </button>
          {draft.layout ? (
            <>
              <Link to={back as never} className={cx(s.btn, s.btnGhost)}>
                {e.cancel}
              </Link>
              <button
                type="button"
                className={cx(s.btn, s.btnPri)}
                onClick={done}
                disabled={save.isPending}
                data-dash-done=""
              >
                {save.isPending ? e.saving : e.done}
              </button>
            </>
          ) : null}
        </div>
        {problem ? (
          <p className={ms.error} role="alert">
            {problem}
          </p>
        ) : null}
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
          {draft.layout ? (
            <span className={ms.barText}>
              <b>{e.arrange}</b>
              <small>{e.arrangeHint}</small>
            </span>
          ) : null}
          <button type="button" className={cx(s.btn, s.btnSm)} onClick={openLibrary}>
            <Icon icon={Plus} size={15} />
            {e.addSection}
          </button>
          {draft.layout ? (
            <button
              type="button"
              className={cx(s.btn, s.btnSm)}
              onClick={() => {
                setShut(grid);
                editor.choose('heading');
              }}
              data-dash-add-heading=""
            >
              <Icon icon={Plus} size={15} />
              {e.section}
            </button>
          ) : null}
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
            <Icon icon={Eye} size={15} />
            {e.preview}
          </button>
          {draft.layout ? null : <small>{e.hint}</small>}
        </div>
        <div ref={layout} className={cx(ms.elayout, adding === null && shut && ms.wide)}>
          <div className={cx(adding !== null && ms.editorAside)}>
            {arrangingGrid ? (
              <div className={cx(s.tabs, s.widgetTabs)} data-dash-arrange-tabs="">
                {draft.pages.map((p, i) => (
                  <button
                    type="button"
                    className={cx(s.tab, ms.pageTab)}
                    aria-current={i === draft.page ? 'page' : undefined}
                    key={p.key}
                    onClick={() => edit({ type: 'page', index: i })}
                  >
                    {p.title}
                  </button>
                ))}
                <button
                  type="button"
                  className={cx(s.btn, s.btnSm, ms.pageOptions)}
                  aria-label={e.pages}
                  onClick={() => setPageSettings(!pageSettings)}
                  aria-expanded={pageSettings}
                >
                  <Icon icon={Pencil} size={14} />
                  {e.pages}
                </button>
              </div>
            ) : null}
            <div hidden={arrangingGrid && !pageSettings}>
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
              ) : null}
            </div>
            {page ? (
              <>
                {!arrangingGrid ? <Heading>{fill(e.sections, { page: page.title })}</Heading> : null}
                {page.sections.length === 0 ? <p className={s.quiet}>{w.page.empty}</p> : null}
                <div className={arrangingGrid ? cx(s.layout, ms.arrangeGrid) : undefined}>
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
                </div>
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
  if (sec.kind === 'heading')
    return (
      <EditHeading
        draft={draft}
        index={index}
        count={count}
        w={w}
        edit={edit}
        moveSection={moveSection}
        title={title}
        setTitle={setTitle}
      />
    );
  const items = dashItems(draft, sec, e.lightsOn, { item: e.offItem, home: w.chips.home });
  const kind = w.kinds[sec.kind].name;
  const moveItem = (from: number, to: number) => editor.edit({ type: 'move', list: index, from, to });
  const selected = editor.selected === index;
  const setOption = (option: string | boolean) => edit({ type: 'sectionOptions', index, option });
  const section = editor.sections.find((x) => x.key === `${index}-${sec.kind}`);
  const arranging = editor.arranging === index;
  const width = section ? (dashboardSectionWidth(section) as DashWidth) : dashWidthOf(sec);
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
      className={cx(ms.esec, selected && ms.selected, dashboardUsesGrid(editor.sections) && s.cell)}
      data-kind={sec.kind}
      data-span={selected || arranging ? 'full' : width}
      data-expanded={selected || arranging || undefined}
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
            aria-label={draft.layout ? e.earlierShort : e.up}
            disabled={index === 0}
            onClick={() => edit({ type: 'sectionMove', index, by: -1 })}
          >
            <Icon icon={ChevronUp} size={15} />
          </button>
          {draft.layout ? (
            <button
              type="button"
              className={ms.size}
              aria-label={fill(e.layoutFor, { name: sec.title ?? kind })}
              aria-expanded={arranging}
              onClick={() => editor.arrange(arranging ? null : index)}
              data-dash-size={width}
            >
              <Icon icon={SlidersHorizontal} size={15} />
              {e.widths[width]}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={draft.layout ? e.laterShort : e.down}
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
      {arranging ? (
        <LayoutPanel
          e={e}
          draft={draft}
          index={index}
          sec={sec}
          width={width}
          name={sec.title ?? kind}
          edit={edit}
        />
      ) : null}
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
      {draft.widgets && !draft.layout ? (
        <ShowWhen
          e={e}
          choices={dashPageShowWhen(draft)}
          when={sec.showWhen ?? null}
          onChange={(when) => edit({ type: 'sectionShowWhen', index, when })}
        />
      ) : null}
      {selected ? (
        <div className={ms.settings}>
          <WidgetSettings
            canTap={
              sec.kind === 'tile' && !!editor.input.view.values.find((v) => v.value === sec.value)?.control
            }
            e={e}
            sec={sec}
            rooms={(editor.overview.data?.floors ?? []).flatMap((f) => f.rooms)}
            set={(set) => edit({ type: 'sectionSet', index, set })}
          />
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
  choices,
  when,
  onChange,
  inPanel = false,
}: {
  e: HomeDashboardWords['edit'];
  choices: readonly DashShowWhen[];
  when: DashShowWhen | null;
  onChange: (when: DashShowWhen | null) => void;
  inPanel?: boolean;
}) {
  return (
    <label className={cx(ms.showWhen, inPanel && ms.showWhenIn)} data-dash-show-when={when ?? 'always'}>
      <Icon icon={Eye} size={17} />
      <span className={ms.showWhenLabel}>{e.showWhen}</span>
      <select
        className={ms.field}
        value={when ?? ''}
        title={e.showWhenHint}
        onChange={(ev) => onChange((ev.target.value || null) as DashShowWhen | null)}
      >
        <option value="">{e.when.always}</option>
        {choices.map((x) => (
          <option key={x} value={x}>
            {e.when[x]}
          </option>
        ))}
      </select>
      {when ? <small className={ms.showWhenHint}>{e.showWhenHint}</small> : null}
    </label>
  );
}

/** A heading starts a section of the page: its name, how many widgets it holds, and moved like a widget. */
function EditHeading({
  draft,
  index,
  count,
  w,
  edit,
  moveSection,
  title,
  setTitle,
}: {
  draft: DashDraft;
  index: number;
  count: number;
  w: HomeDashboardWords;
  edit: (a: DashEdit) => void;
  moveSection: (from: number, to: number) => void;
  title: string;
  setTitle: (text: string) => void;
}) {
  const e = w.edit;
  const sections = draft.pages[draft.page]?.sections ?? [];
  const sec = sections[index];
  if (sec?.kind !== 'heading') return null;
  const n = dashGroups(sections).find((g) => g.heading === index)?.members.length ?? 0;
  return (
    <div
      className={cx(ms.esec, ms.ehead)}
      data-span="full"
      data-dash-edit-section="heading"
      {...dropOn('sections', index, moveSection)}
    >
      <div className={ms.eh}>
        <Grip list="sections" index={index} count={count} label={e.drag} move={moveSection} />
        <input
          className={cx(ms.ttl, ms.headTtl)}
          aria-label={e.headingLabel}
          value={title}
          maxLength={40}
          onChange={(ev) => setTitle(ev.target.value)}
          onBlur={(ev) => {
            const next = ev.target.value.trim();
            if (!next) setTitle(sec.title);
            else if (next !== sec.title) edit({ type: 'sectionTitle', index, title: next });
          }}
        />
        <small className={ms.count}>{e.widgetCount(n, { count: n })}</small>
        <span className={ms.ehActs}>
          <button
            type="button"
            aria-label={e.earlierShort}
            disabled={index === 0}
            onClick={() => edit({ type: 'sectionMove', index, by: -1 })}
          >
            <Icon icon={ChevronUp} size={15} />
          </button>
          <button
            type="button"
            aria-label={e.laterShort}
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
      {n === 0 ? <p className={ms.emptySection}>{e.emptySection}</p> : null}
    </div>
  );
}

/** The columns a width sample draws: Wide two of three, the rest equal parts of the row. */
const SAMPLE: Record<DashWidth, number[]> = {
  small: [1, 1, 1, 1],
  third: [1, 1, 1],
  half: [1, 1],
  wide: [2, 1],
  full: [1],
};

/** A widget's layout, as the mock's: its width on larger screens, its section and when it shows (Home API 2.39). */
function LayoutPanel({
  e,
  draft,
  index,
  sec,
  width,
  name,
  edit,
}: {
  e: HomeDashboardWords['edit'];
  draft: DashDraft;
  index: number;
  sec: DashboardSection;
  width: DashWidth;
  name: string;
  edit: (a: DashEdit) => void;
}) {
  const sections = draft.pages[draft.page]?.sections ?? [];
  const groups = dashGroups(sections);
  const group = dashGroupOf(sections, index);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a few labelled controls under one name, not a form of their own
    <div className={ms.layoutPanel} role="group" aria-label={fill(e.layoutFor, { name })} data-dash-layout="">
      <b className={ms.layoutTitle}>{e.layout}</b>
      <span className={s.label}>{e.width}</span>
      <div className={ms.sizes}>
        {dashWidthsFor(sec.kind).map((x) => (
          <button
            key={x}
            type="button"
            aria-pressed={x === width}
            onClick={() => edit({ type: 'sectionWidth', index, width: x })}
          >
            <span className={ms.sample} aria-hidden="true">
              {SAMPLE[x].map((flex, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing of columns
                <span key={j} style={{ flex }} />
              ))}
            </span>
            {e.widths[x]}
          </button>
        ))}
      </div>
      {groups.length > 1 ? (
        <label className={ms.layoutField}>
          <span className={s.label}>{e.inSection}</span>
          <select
            className={ms.field}
            value={group}
            onChange={(ev) => edit({ type: 'sectionGroup', index, heading: Number(ev.target.value) })}
          >
            {groups.map((g) => (
              <option key={g.heading} value={g.heading}>
                {g.title ?? e.noSection}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {draft.widgets ? (
        <ShowWhen
          e={e}
          choices={dashPageShowWhen(draft)}
          when={sec.showWhen ?? null}
          onChange={(when) => edit({ type: 'sectionShowWhen', index, when })}
          inPanel
        />
      ) : null}
      <small className={ms.layoutHint}>{e.layoutHint}</small>
    </div>
  );
}

/** The settings of a 2.39 widget: a clock's format, a tile's look and tap, an alert's limits, a power filter's. */
function WidgetSettings({
  canTap,
  e,
  sec,
  rooms,
  set,
}: {
  e: HomeDashboardWords['edit'];
  canTap: boolean;
  sec: DashboardSection;
  rooms: readonly { id: string; name: string }[];
  set: (set: Extract<DashEdit, { type: 'sectionSet' }>['set']) => void;
}) {
  switch (sec.kind) {
    case 'clock':
      return (
        // biome-ignore lint/a11y/useSemanticElements: two toggle buttons, not a fieldset of inputs
        <span className={ms.segc} role="group" aria-label={e.timeFormat}>
          <button type="button" aria-pressed={!sec.hour12} onClick={() => set({ hour12: false })}>
            {e.hour24}
          </button>
          <button type="button" aria-pressed={!!sec.hour12} onClick={() => set({ hour12: true })}>
            {e.hour12}
          </button>
        </span>
      );
    case 'tile':
      return (
        <span className={ms.layoutRow}>
          <label className={ms.layoutField}>
            <span className={s.label}>{e.icon}</span>
            <select
              className={ms.field}
              value={sec.icon ?? 'switch'}
              onChange={(ev) => set({ icon: ev.target.value as (typeof DASH_TILE_ICONS)[number] })}
            >
              {DASH_TILE_ICONS.map((x) => (
                <option key={x} value={x}>
                  {e.icons[x]}
                </option>
              ))}
            </select>
          </label>
          <label className={ms.layoutField}>
            <span className={s.label}>{e.tone}</span>
            <select
              className={ms.field}
              value={sec.tone ?? 'amber'}
              onChange={(ev) => set({ tone: ev.target.value as (typeof DASH_TILE_TONES)[number] })}
            >
              {DASH_TILE_TONES.map((x) => (
                <option key={x} value={x}>
                  {e.tones[x]}
                </option>
              ))}
            </select>
          </label>
          <label className={ms.layoutField}>
            <span className={s.label}>{e.tap}</span>
            <select
              className={ms.field}
              value={canTap ? (sec.tap ?? 'control') : 'details'}
              onChange={(ev) => set({ tap: ev.target.value as (typeof DASH_TILE_TAPS)[number] })}
            >
              {DASH_TILE_TAPS.filter((x) => canTap || x === 'details').map((x) => (
                <option key={x} value={x}>
                  {e.taps[x]}
                </option>
              ))}
            </select>
          </label>
        </span>
      );
    case 'alerts':
      return (
        <span className={ms.layoutRow}>
          {sec.humidity ? (
            <NumberSetting
              key={`limit-${sec.limit}`}
              e={e}
              label={e.limit}
              value={sec.limit ?? DASH_ALERT_LIMIT}
              min={0}
              max={100}
              onChange={(limit) => set({ limit })}
            />
          ) : null}
          {sec.contacts ? (
            <NumberSetting
              key={`minutes-${sec.minutes}`}
              e={e}
              label={e.minutes}
              value={sec.minutes ?? DASH_ALERT_MINUTES}
              min={0}
              max={1440}
              whole
              onChange={(minutes) => set({ minutes })}
            />
          ) : null}
        </span>
      );
    case 'power_filter':
      return (
        <span className={ms.layoutRow}>
          <NumberSetting
            key={`watts-${sec.watts}`}
            e={e}
            label={e.watts}
            value={sec.watts ?? DASH_POWER_WATTS}
            min={0}
            max={10_000_000}
            onChange={(watts) => set({ watts })}
          />
          <label className={ms.layoutField}>
            <span className={s.label}>{e.room}</span>
            <select
              className={ms.field}
              value={sec.room ?? ''}
              onChange={(ev) => set({ room: ev.target.value || null })}
            >
              <option value="">{e.anyRoom}</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
              {sec.room && !rooms.some((r) => r.id === sec.room) ? (
                <option value={sec.room}>{sec.room}</option>
              ) : null}
            </select>
          </label>
        </span>
      );
    default:
      return null;
  }
}

/** A number a widget keeps, saved when it is one in range. */
function NumberSetting({
  e,
  label,
  value,
  min,
  max,
  whole = false,
  onChange,
}: {
  e: HomeDashboardWords['edit'];
  label: string;
  value: number;
  min: number;
  max: number;
  whole?: boolean;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const n = Number(text.replace(',', '.'));
  const bad =
    text.trim() === '' || !Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n));
  return (
    <label className={ms.layoutField}>
      <span className={s.label}>{label}</span>
      <input
        className={ms.field}
        inputMode={whole ? 'numeric' : 'decimal'}
        value={text}
        aria-invalid={bad || undefined}
        onChange={(ev) => setText(ev.target.value)}
        onBlur={() => {
          if (!bad && n !== value) onChange(n);
        }}
      />
      {bad ? (
        <small className={ms.error} role="alert">
          {fill(e.numberBad, { min, max })}
        </small>
      ) : null}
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
              : pick === 'heading'
                ? e.newSection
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
        {pick !== 'note' && pick !== 'heading' ? (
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
        {pick === 'heading' ? (
          <input
            className={ms.field}
            aria-label={e.heading}
            placeholder={e.heading}
            maxLength={40}
            value={text}
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' && made) onAdd(made);
            }}
          />
        ) : null}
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
        {pick !== 'note' && pick !== 'heading' ? (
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
          {pick === 'note' || pick === 'heading' || picked.length <= 1
            ? e.addIt
            : fill(e.addN, { n: picked.length })}
        </button>
      </div>
    </aside>
  );
}
