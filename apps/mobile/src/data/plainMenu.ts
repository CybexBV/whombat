/**
 * Shared iOS native menu spec types and `plainMenu` builder for both Whombat and Whombat Home.
 * Kept apart from `data/nativeMenu.ts` so Home builds do not pull Whombat's message/thread/file menu helpers.
 */

/** One line of a menu (`whombat-menu`'s `MenuSpec.Item`). */
export interface NativeMenuItem {
  id: string;
  title: string;
  /** A quiet line under the title. */
  subtitle?: string | null;
  /** An SF Symbol. */
  icon?: string | null;
  destructive?: boolean;
  disabled?: boolean;
  /** Ticked: the one chosen in its group. */
  checked?: boolean;
  /** A submenu: its groups, a line between them; the line itself is then no pick. */
  children?: NativeMenuItem[][] | null;
}

/** What `whombat-menu` reads (its `MenuSpec`). */
export interface NativeMenuSpec {
  title: string | null;
  reactions: { id: string; value: string; mine: boolean; label: string }[] | null;
  more: NativeMenuItem | null;
  sections: NativeMenuItem[][];
}

/** A menu of groups with a line between them, under a quiet title (a file's name) or none. */
export function plainMenu(sections: NativeMenuItem[][], title: string | null = null): NativeMenuSpec {
  return { title, reactions: null, more: null, sections: sections.filter((s) => s.length > 0) };
}
