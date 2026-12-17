import { type DashSectionView, dashLightSummary } from '@whombat/client/home-box-app';
import { type DashboardEditor, useWidgetLibrary } from '@whombat/client/home-box-app/react';
import { Plus, Search, X } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { type DashCtx, DashDateLine, DashSections } from './dashboardSections';
import s from './HomeDashboards.module.css';
import ms from './HomeDashboardsManage.module.css';

/** The real cards, including their controls. The edit button is a sibling, never a parent of interactive content. */
export function WidgetPreview({
  editor,
  section,
  label,
  onSelect,
  expanded,
  compact = false,
}: {
  editor: DashboardEditor;
  section: DashSectionView | undefined;
  label?: string;
  onSelect?: () => void;
  expanded?: boolean;
  compact?: boolean;
}) {
  const { input, here, w, live, overview } = editor;
  const { view, o, homeLights } = input;
  const summary =
    input.page === view.dashboard.pages[0] &&
    section?.kind === 'chips' &&
    section.tiles.some((t) => t.lights) &&
    (compact ||
      section === editor.sections.find((s) => s.kind === 'chips' && s.tiles.some((t) => t.lights))) &&
    overview.data
      ? dashLightSummary(overview.data, o)
      : null;
  const ctx: DashCtx = {
    view,
    o,
    w,
    homeLights,
    app: here.app,
    api: here.api,
    canSwitch: live,
    press: null,
    act: () => {},
    link: (page) => ({ to: '.', search: { page } }),
    startLights: section && summary ? { section: section.key, summary } : null,
  };
  return (
    <div className={cx(ms.preview, compact && ms.compact)} data-widget-preview={section?.kind}>
      <div inert aria-hidden="true" className={cx(s.root, ms.drawing)}>
        <div className={s.body}>
          {section?.kind === 'greeting' ? (
            <DashDateLine section={section} ctx={ctx} />
          ) : section ? (
            <DashSections sections={[section]} ctx={ctx} />
          ) : (
            <p className={s.quiet}>{w.edit.unavailable}</p>
          )}
        </div>
      </div>
      {onSelect ? (
        <button
          type="button"
          className={ms.cover}
          aria-expanded={expanded}
          aria-label={label}
          onClick={onSelect}
        />
      ) : null}
    </div>
  );
}

export function WidgetLibrary({ editor, onClose }: { editor: DashboardEditor; onClose: () => void }) {
  const { w, adding, query, search, choose } = editor;
  const entries = useWidgetLibrary(editor);
  const e = w.edit;
  return (
    <aside className={cx(ms.panel, !adding && ms.idle)} aria-label={e.whatKind} data-dash-kinds="">
      <div className={ms.phd}>
        <b>{e.whatKind}</b>
        <span className={s.spacer} />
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
        <label className={ms.pfind}>
          <Icon icon={Search} size={16} />
          <input
            type="search"
            aria-label={e.searchWidgets}
            placeholder={e.searchWidgets}
            value={query}
            onChange={(ev) => search(ev.target.value)}
          />
        </label>
      </div>
      <div className={ms.kinds}>
        {entries.map(({ kind, section, message }) => {
          const words = w.kinds[kind];
          return (
            <div key={kind} className={ms.example}>
              <div className={ms.exampleHead}>
                <div>
                  <b>{words.name}</b>
                  <small>{words.line}</small>
                </div>
                {!message ? <Icon icon={Plus} size={18} /> : null}
              </div>
              {message ? (
                <p className={ms.sub}>{message}</p>
              ) : (
                <WidgetPreview editor={editor} section={section} compact />
              )}
              <button
                type="button"
                aria-label={`${words.name}. ${words.line}`}
                className={ms.cover}
                disabled={!!message}
                data-dash-kind={kind}
                onClick={() => choose(kind)}
              />
            </div>
          );
        })}
        {entries.length === 0 ? <p className={s.quiet}>{e.nothing}</p> : null}
      </div>
    </aside>
  );
}
