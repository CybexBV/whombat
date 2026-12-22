import type { DashSectionView } from './dashboards';
import { DASH_LAYOUT_KINDS } from './dashboardWidgets';
import type { DashRoomPreviewSection } from './dashRoomPreview';

/** Sections drawn as a card of their own; when two or more follow each other they flow in two columns (decision 15). */
const CARD_KINDS: ReadonlySet<DashSectionView['kind'] | DashRoomPreviewSection['kind']> = new Set([
  'people',
  'pages',
  'lights',
  'all_lights',
  'blinds',
  'climate',
  'switches',
  'access',
  'note',
  'widget',
]);

/**
 * How a page lays its sections out at desktop width: bands, rooms and scenes across the whole width, and cards that
 * follow each other in two balanced columns, as Home's room page has its cards. A card alone spans the width. The date
 * line isn't among them: it is drawn under the title.
 */
export type DashBlock<T = DashSectionView> =
  | { kind: 'one'; key: string; section: T }
  | { kind: 'cards'; key: string; sections: T[] };

export function dashBlocks<T extends DashSectionView | DashRoomPreviewSection>(
  sections: readonly T[],
): DashBlock<T>[] {
  const out: DashBlock<T>[] = [];
  let run: T[] = [];
  const flush = () => {
    const first = run[0];
    if (first && run.length === 1) out.push({ kind: 'one', key: first.key, section: first });
    else if (first) out.push({ kind: 'cards', key: first.key, sections: run });
    run = [];
  };
  for (const s of sections) {
    if (s.kind === 'greeting') continue;
    if (CARD_KINDS.has(s.kind)) {
      run.push(s);
      continue;
    }
    flush();
    out.push({ kind: 'one', key: s.key, section: s });
  }
  flush();
  return out;
}

/** Old dashboards keep their normal columns until the first width, divider or layout widget is added. */
export function dashboardUsesGrid(sections: readonly DashSectionView[]) {
  return sections.some(
    (s) =>
      s.width !== undefined || (s.kind === 'widget' && DASH_LAYOUT_KINDS.some((k) => k === s.widget.kind)),
  );
}

export function dashboardSectionWidth(s: DashSectionView) {
  if (s.kind === 'widget' && s.widget.kind === 'heading') return 'full';
  if (s.width) return s.width;
  if (s.kind === 'widget' && s.widget.kind === 'tile') return 'small';
  if (s.kind === 'widget' && s.widget.kind === 'clock') return 'full';
  return CARD_KINDS.has(s.kind) ? 'half' : 'full';
}
