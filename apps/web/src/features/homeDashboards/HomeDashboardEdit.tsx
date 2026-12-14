/**
 * Edit mode: the dashboard as its editor, under a dark bar “Editing Family” with Cancel and Done. Pages are chips; the
 * chosen page's sections are blocks with their kind, title, ↑ ↓ and remove, their items chips with ×; pages, sections
 * and items move by their grips. “What kind?” waits beside the editor on a wide screen and opens over it on a phone,
 * then the kind's picker. Done saves the whole dashboard once with the revision it was opened at, so a save never
 * overwrites someone else's: the editor says so and opens their version.
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { DeviceRow, HomeViewOptions } from '@whombat/client/home-box';
import { homeBoxQueryKey, useHomeOverview } from '@whombat/client/home-box/react';
import type { DashboardLightsPlace, DashboardSectionKind, DashboardView } from '@whombat/client/home-box-app';
import {
  DASH_KINDS,
  type DashDraft,
  type DashEdit,
  type DashPickKind,
  type DashPickValue,
  dashCanAddItems,
  dashDraftOf,
  dashDraftSave,
  dashEdit,
  dashFigure,
  dashItems,
  dashKindMax,
  dashPickFound,
  dashPickGroups,
  dashPickKind,
  dashPickValues,
  dashSectionOf,
  type HomeDashboardWords,
  homeAppError,
  homeDashboardPagesSpoken,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  homeDashboardConflict,
  useDashTitleField,
  useHomeDashboardEditing,
  useHomeDashboardPageNames,
  useHomeDashboardSave,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import {
  Blinds,
  ChartLine,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  EvCharger,
  GripVertical,
  House,
  Lightbulb,
  List,
  Lock,
  type LucideIcon,
  Pencil,
  Plus,
  Power,
  Search,
  Sparkles,
  StickyNote,
  Sun,
  Thermometer,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { type DragEvent, useEffect, useMemo, useReducer, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { type HomeBoxHere, useHomeApi } from '../homeBoxApp/context';
import { DASH_ICONS, DashSwitch, SectionLabel } from './dashParts';
import s from './HomeDashboards.module.css';
import ms from './HomeDashboardsManage.module.css';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

const KIND_ICONS: Record<DashboardSectionKind, LucideIcon> = {
  greeting: Sun,
  chips: List,
  people: Users,
  rooms: House,
  pages: ChevronRight,
  readings: ChartLine,
  lights: Lightbulb,
  all_lights: Power,
  scenes: Sparkles,
  blinds: Blinds,
  climate: Thermometer,
  switches: Lock,
  energy: Zap,
  charger: EvCharger,
  note: StickyNote,
};

type Draft = { draft: DashDraft; changed: boolean };
type Action = DashEdit | { type: 'reset'; draft: DashDraft };

function reduce(state: Draft, a: Action): Draft {
  if (a.type === 'reset') return { draft: a.draft, changed: false };
  const next = dashEdit(state.draft, a);
  // Opening a page, or its names coming in, isn't an edit of the person's.
  const theirs = a.type !== 'page' && a.type !== 'names';
  return next === state.draft ? state : { draft: next, changed: state.changed || theirs };
}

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

function steps(from: number, to: number, step: (at: number, by: -1 | 1) => void) {
  const by = to > from ? 1 : -1;
  for (let at = from; at !== to; at += by) step(at, by);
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
  const start = Math.max(
    0,
    view.dashboard.pages.findIndex((p) => p.key === pageKey),
  );
  const [{ draft }, edit] = useReducer(reduce, undefined, () => ({
    draft: dashDraftOf(view, start, here.state.phase === 'open' ? here.state.api : here.version),
    changed: false,
  }));
  const [adding, setAdding] = useState<DashboardSectionKind | 'kinds' | null>(null);
  // The section “+ Add” picks more items for; null for a new section.
  const [into, setInto] = useState<number | null>(null);
  // “What kind?” waits beside the editor until its × puts it away; Add a section brings it back.
  const [shut, setShut] = useState(false);
  const save = useHomeDashboardSave(here.app);
  const toast = useToast();
  const navigate = useNavigate();
  const back = `${here.base}/dashboards/${view.dashboard.id}`;
  const page = draft.pages[draft.page];
  // The names on the page being edited, from its own answer (Home API 2.15), for its item chips.
  const names = useHomeDashboardPageNames(here.app, view, page?.key);
  useEffect(() => {
    if (names) edit({ type: 'names', names });
  }, [names]);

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
  const movePage = (from: number, to: number) =>
    steps(from, to, (index, by) => edit({ type: 'pageMove', index, by }));
  const moveSection = (from: number, to: number) =>
    steps(from, to, (index, by) => edit({ type: 'sectionMove', index, by }));

  return (
    <div className={s.root} data-dash-editor={view.dashboard.id}>
      <div className={cx(s.dash, s.dashEdit)}>
        <div className={ms.editbar}>
          <Icon icon={Pencil} size={17} />
          <span>
            <b>{fill(e.editing, { name: draft.name })}</b>
            <br />
            <small>{draft.shared ? e.shared : e.personal}</small>
          </span>
          <span className={ms.acts}>
            <Link to={back as never} className={cx(s.btn, s.btnSm, ms.ebtn)}>
              {e.cancel}
            </Link>
            <button
              type="button"
              className={cx(s.btn, s.btnSm, s.btnPri, ms.ebtn, ms.ebtnPri)}
              onClick={done}
              disabled={save.isPending}
              data-dash-done=""
            >
              {save.isPending ? e.saving : e.done}
            </button>
          </span>
        </div>
        {problem ? (
          <p className={ms.error} role="alert">
            {problem}
          </p>
        ) : null}
        <div className={ms.elayout}>
          <div className={cx(adding !== null && s.editorAside)}>
            <SectionLabel>{e.pages}</SectionLabel>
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
                    <Icon icon={DASH_ICONS[p.icon]} size={15} />
                    {p.title}
                    {p.bar ? <span className={ms.barMark}>· {e.inBar}</span> : null}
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
                      key={`${page.key}-title`}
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
                <SectionLabel>{fill(e.sections, { page: page.title })}</SectionLabel>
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
                    onAddItems={() => {
                      setInto(i);
                      setAdding(sec.kind);
                    }}
                  />
                ))}
                <button
                  type="button"
                  className={cx(ms.eadd, ms.eaddWide)}
                  onClick={() => {
                    setInto(null);
                    setShut(false);
                    setAdding('kinds');
                  }}
                  aria-expanded={adding !== null}
                  data-dash-add-section=""
                >
                  <Icon icon={Plus} size={17} />
                  {e.addSection}
                </button>
              </>
            ) : null}
          </div>
          {adding === null && shut ? null : (
            <AddPanel
              here={here}
              draft={draft}
              adding={adding ?? 'kinds'}
              idle={adding === null}
              w={w}
              o={o}
              onKind={(k) => {
                if (dashPickKind(k) === null) {
                  const made = dashSectionOf(k, {});
                  if (made) edit({ type: 'sectionAdd', section: made.section, names: made.names });
                  setAdding(null);
                } else setAdding(k);
              }}
              onBack={() => {
                setInto(null);
                setAdding('kinds');
              }}
              onClose={() => {
                setAdding(null);
                setShut(true);
              }}
              onAdd={(made) => {
                if (into !== null)
                  edit({ type: 'itemsAdd', section: into, from: made.section, names: made.names });
                else edit({ type: 'sectionAdd', section: made.section, names: made.names });
                setAdding(null);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function EditSection({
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
  onAddItems: () => void;
}) {
  const e = w.edit;
  const sec = draft.pages[draft.page]?.sections[index];
  const [title, setTitle] = useDashTitleField(sec?.title ?? '');
  if (!sec) return null;
  const items = dashItems(draft, sec, e.lightsOn, { item: e.offItem, home: w.chips.home });
  const kind = w.kinds[sec.kind].name;
  const moveItem = (from: number, to: number) =>
    steps(from, to, (item, by) => edit({ type: 'itemMove', section: index, item, by }));
  return (
    <div className={ms.esec} data-dash-edit-section={sec.kind} {...dropOn('sections', index, moveSection)}>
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
          onBlur={(ev) => edit({ type: 'sectionTitle', index, title: ev.target.value })}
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
      {items.length > 0 ? (
        <div className={ms.eitems}>
          {items.map((it, j) => (
            <span key={it.key} className={ms.eitem} {...dropOn(`items-${index}`, j, moveItem)}>
              <Grip list={`items-${index}`} index={j} count={items.length} label={e.drag} move={moveItem} />
              {it.name}
              <button
                type="button"
                className={ms.x}
                aria-label={fill(e.removeItem, { name: it.name })}
                onClick={() => edit({ type: 'itemRemove', section: index, item: j })}
              >
                <Icon icon={X} size={13} />
              </button>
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

/** Every device of the home, for the picker (the automations' read, shared). */
function useAllDevices(enabled: boolean) {
  const api = useHomeApi();
  return useQuery({
    queryKey: homeBoxQueryKey('devices', { all: true }),
    queryFn: async () => {
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < 8; page++) {
        const out = await api.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...out.rows);
        if (!out.next) break;
        after = out.next;
      }
      return { rows };
    },
    enabled,
  });
}

function AddPanel({
  here,
  draft,
  adding,
  idle,
  w,
  o,
  onKind,
  onBack,
  onClose,
  onAdd,
}: {
  here: HomeBoxHere;
  draft: DashDraft;
  adding: DashboardSectionKind | 'kinds';
  /** Nothing asked for yet: the kinds wait beside the editor on a wide screen and stay out of the way on a phone. */
  idle: boolean;
  w: HomeDashboardWords;
  o: HomeViewOptions;
  onKind: (k: DashboardSectionKind) => void;
  onBack: () => void;
  onClose: () => void;
  onAdd: (made: Made) => void;
}) {
  const e = w.edit;
  if (adding === 'kinds')
    return (
      <aside className={cx(ms.panel, idle && s.panelIdle)} aria-label={e.whatKind} data-dash-kinds="">
        <div className={ms.phd}>
          <b>{e.whatKind}</b>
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
        <div className={ms.kinds}>
          {DASH_KINDS.map((k) => (
            <button key={k} type="button" className={ms.kindBtn} onClick={() => onKind(k)} data-dash-kind={k}>
              <Icon icon={KIND_ICONS[k]} size={18} />
              <b>{w.kinds[k].name}</b>
              <small>{w.kinds[k].line}</small>
            </button>
          ))}
        </div>
      </aside>
    );
  return (
    <Picker
      key={adding}
      here={here}
      draft={draft}
      kind={adding}
      w={w}
      o={o}
      onBack={onBack}
      onClose={onClose}
      onAdd={onAdd}
    />
  );
}

type Made = NonNullable<ReturnType<typeof dashSectionOf>>;

function pickTitle(kind: DashboardSectionKind, pick: DashPickKind, e: HomeDashboardWords['edit']): string {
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

function Picker({
  here,
  draft,
  kind,
  w,
  o,
  onBack,
  onClose,
  onAdd,
}: {
  here: HomeBoxHere;
  draft: DashDraft;
  kind: DashboardSectionKind;
  w: HomeDashboardWords;
  o: HomeViewOptions;
  onBack: () => void;
  onClose: () => void;
  onAdd: (made: Made) => void;
}) {
  const e = w.edit;
  const pick = dashPickKind(kind);
  const max = dashKindMax(kind, draft);
  const devices = useAllDevices(pick === 'values');
  const api = useHomeApi();
  // Chips offer All off for the whole home, a floor or a room, on a Home box that has it.
  const offering = kind === 'chips' && draft.allOff;
  const overview = useHomeOverview(api, pick === 'rooms' || offering);
  const scenes = useHomeScenes(here.app, undefined, pick === 'scenes');
  const [find, setFind] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [chart, setChart] = useState(true);
  const [all, setAll] = useState(true);
  const [style, setStyle] = useState<'tiles' | 'rows'>('tiles');
  const [text, setText] = useState('');
  const values: DashPickValue[] = useMemo(() => dashPickValues(devices.data?.rows ?? []), [devices.data]);
  const toggle = (key: string) =>
    setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : p.length >= max ? p : [...p, key]));

  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ room: r.id, name: r.name })),
  );
  const offs: OffRow[] = offering
    ? [
        { key: 'off:home', where: null, name: w.chips.home, line: null },
        ...(overview.data?.floors ?? []).map((f) => ({
          key: `off:floor:${f.id}`,
          where: { floor: f.id },
          name: f.name,
          line: e.offFloor,
        })),
        ...(overview.data?.floors ?? []).flatMap((f) =>
          f.rooms.map((r) => ({
            key: `off:room:${r.id}`,
            where: { room: r.id },
            name: r.name,
            line: f.name,
          })),
        ),
      ]
    : [];
  const sceneList = (scenes.data ?? []).map((x) => ({ scene: x.scene, name: x.name }));
  const pageList = draft.pages
    .filter((_, i) => i !== draft.page)
    .map((p) => ({ key: p.key, title: p.title }));
  const groups = pick === 'values' ? dashPickGroups(kind, values, find, e.noRoom) : [];
  // Find goes by Lights on and All off too; one picked and hidden by it stays picked.
  const lightsOnShown = kind === 'chips' && dashPickFound(find, e.lightsOn);
  const offsShown = offs.filter((r) => dashPickFound(find, e.allOff, r.name, r.line));

  const made = ((): Made | null => {
    switch (pick) {
      case 'values': {
        const chosen = picked.flatMap((k) => values.find((v) => v.value === k) ?? []);
        const devicesPicked = new Set(chosen.map((v) => v.device));
        return dashSectionOf(kind, {
          values: chosen,
          deviceValues: values.filter((v) => devicesPicked.has(v.device)),
          chart,
          all,
          lightsOn: picked.includes(LIGHTS_ON),
          offs: offs.filter((r) => picked.includes(r.key)).map(({ where, name }) => ({ where, name })),
        });
      }
      case 'rooms':
        return dashSectionOf(kind, {
          rooms: picked.map((room) => {
            const pageOf = draft.pages.find((p) => p.room === room)?.key;
            return {
              room,
              name: rooms.find((r) => r.room === room)?.name ?? room,
              ...(pageOf ? { page: pageOf } : {}),
            };
          }),
          style,
        });
      case 'scenes':
        return dashSectionOf(kind, {
          scenes: picked.map((scene) => ({
            scene,
            name: sceneList.find((x) => x.scene === scene)?.name ?? scene,
          })),
        });
      case 'pages':
        return dashSectionOf(kind, { pages: picked });
      default:
        return dashSectionOf(kind, { text });
    }
  })();
  const loading =
    (pick === 'values' && devices.isPending) ||
    ((pick === 'rooms' || offering) && overview.isPending) ||
    (pick === 'scenes' && scenes.isPending);
  const empty =
    !loading &&
    ((pick === 'values' && groups.length === 0 && !lightsOnShown && offsShown.length === 0) ||
      (pick === 'rooms' && rooms.length === 0) ||
      (pick === 'scenes' && sceneList.length === 0) ||
      (pick === 'pages' && pageList.length === 0));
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
            <span className={ms.pmax}>{fill(e.max, { n: max })}</span>
          </div>
        ) : null}
      </div>
      <div className={ms.vlist}>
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
            {g.values.map((v) => row(v.value, v.name, v.deviceName, dashFigure(v.reading, o.locale).text))}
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
        {empty ? <p className={ms.vh}>{e.nothing}</p> : null}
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

/** The chips picker's row for the lights-on count, which isn't a value. */
const LIGHTS_ON = 'lights_on';

/** One of the chips picker's All off rows: the whole home (`where` null), a floor or a room. */
type OffRow = { key: string; where: DashboardLightsPlace | null; name: string; line: string | null };
