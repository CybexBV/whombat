/**
 * Pure formatters shared by `CdpBrowserDriver`:
 * - Accessibility tree formatter (`formatAxTree`) emitting compact or full indented snapshots with
 *   sequential `@eN` refs while never echoing protected (password) field values.
 * - Playwright-style key chord parser (`parseKeyChord`) for CDP `Input.dispatchKeyEvent`.
 */

/* Accessibility snapshot formatter -------------------------------------------------------------------------------- */

export interface CdpAxNode {
  readonly nodeId: string;
  readonly ignored?: boolean;
  readonly role?: { readonly value?: unknown };
  readonly name?: { readonly value?: unknown };
  readonly value?: { readonly value?: unknown };
  readonly properties?: readonly { readonly name?: string; readonly value?: { readonly value?: unknown } }[];
  readonly childIds?: readonly string[];
  readonly backendDOMNodeId?: number;
}

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'option',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
]);

const COMPACT_CONTEXT_ROLES = new Set([
  'heading',
  'dialog',
  'alert',
  'status',
  'img',
  'form',
  'navigation',
  'main',
]);

const SKIP_CONTAINER_ROLES = new Set([
  'RootWebArea',
  'WebArea',
  'generic',
  'none',
  'presentation',
  'InlineTextBox',
  'LineBreak',
]);

function axProp(node: CdpAxNode, name: string): unknown {
  return node.properties?.find((p) => p.name === name)?.value?.value;
}

function escapeQuote(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim();
}

export interface FormattedSnapshot {
  readonly snapshot: string;
  readonly refs: Map<string, number>;
  readonly elementCount: number;
}

/**
 * Formats Chromium's `Accessibility.getFullAXTree` nodes into a compact or full indented tree
 * with sequential refs (`e1`, `e2`, ...) mapped to `backendDOMNodeId`s for click/type/get_text.
 */
export function formatAxTree(nodes: readonly CdpAxNode[], full: boolean): FormattedSnapshot {
  const byId = new Map<string, CdpAxNode>();
  for (const n of nodes) byId.set(n.nodeId, n);
  const root = nodes[0];
  if (!root) return { snapshot: '', refs: new Map(), elementCount: 0 };

  const refs = new Map<string, number>();
  const lines: string[] = [];
  let nextRef = 0;

  const visit = (nodeId: string, depth: number, parentName: string): void => {
    const node = byId.get(nodeId);
    if (!node) return;
    const role = typeof node.role?.value === 'string' ? node.role.value : '';
    const name = typeof node.name?.value === 'string' ? escapeQuote(node.name.value) : '';
    const children = node.childIds ?? [];

    if (node.ignored || SKIP_CONTAINER_ROLES.has(role)) {
      for (const childId of children) visit(childId, depth, parentName);
      return;
    }

    const interactive = INTERACTIVE_ROLES.has(role);
    const contextRole = COMPACT_CONTEXT_ROLES.has(role);

    // Avoid duplicating a button/link/heading's label as a nested StaticText child.
    if (role === 'StaticText') {
      if (!full || !name || name === parentName) return;
      const indent = '  '.repeat(Math.min(depth, 10));
      lines.push(`${indent}- text "${name}"`);
      return;
    }

    const include =
      full || interactive || (contextRole && (Boolean(name) || role === 'dialog' || role === 'alert'));
    if (!include) {
      for (const childId of children) visit(childId, depth, name || parentName);
      return;
    }

    const attrs: string[] = [];
    if (typeof node.backendDOMNodeId === 'number' && (interactive || (full && Boolean(name)))) {
      nextRef += 1;
      const refId = `e${nextRef}`;
      refs.set(refId, node.backendDOMNodeId);
      attrs.push(`ref=${refId}`);
    }

    const level = axProp(node, 'level');
    if (typeof level === 'number') attrs.push(`level=${level}`);
    if (axProp(node, 'disabled') === true) attrs.push('disabled');
    if (axProp(node, 'checked') === 'true' || axProp(node, 'checked') === true) attrs.push('checked');
    if (axProp(node, 'selected') === true) attrs.push('selected');
    if (axProp(node, 'expanded') === true) attrs.push('expanded');

    // Never echo protected (password) field values into snapshots.
    const isProtected = axProp(node, 'protected') === true;
    const rawVal = !isProtected && typeof node.value?.value === 'string' ? escapeQuote(node.value.value) : '';

    const indent = '  '.repeat(Math.min(depth, 10));
    const roleLabel = role.toLowerCase();
    const namePart = name ? ` "${name}"` : '';
    const attrPart = attrs.length ? ` [${attrs.join(', ')}]` : '';
    const valuePart = rawVal && rawVal !== name ? `: "${rawVal}"` : '';
    lines.push(`${indent}- ${roleLabel}${namePart}${attrPart}${valuePart}`);

    for (const childId of children) visit(childId, depth + 1, name || parentName);
  };

  visit(root.nodeId, 0, '');
  return { snapshot: lines.join('\n'), refs, elementCount: refs.size };
}

/* Playwright-style key chord parser ------------------------------------------------------------------------------- */

export interface KeyChord {
  readonly modifiers: number;
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
  readonly text: string;
}

const NAMED_KEYS: Readonly<Record<string, { key: string; code: string; vk: number; text?: string }>> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  Insert: { key: 'Insert', code: 'Insert', vk: 45 },
  F1: { key: 'F1', code: 'F1', vk: 112 },
  F2: { key: 'F2', code: 'F2', vk: 113 },
  F3: { key: 'F3', code: 'F3', vk: 114 },
  F4: { key: 'F4', code: 'F4', vk: 115 },
  F5: { key: 'F5', code: 'F5', vk: 116 },
  F6: { key: 'F6', code: 'F6', vk: 117 },
  F7: { key: 'F7', code: 'F7', vk: 118 },
  F8: { key: 'F8', code: 'F8', vk: 119 },
  F9: { key: 'F9', code: 'F9', vk: 120 },
  F10: { key: 'F10', code: 'F10', vk: 121 },
  F11: { key: 'F11', code: 'F11', vk: 122 },
  F12: { key: 'F12', code: 'F12', vk: 123 },
};

const MODIFIER_BITS: Readonly<Record<string, number>> = {
  Alt: 1,
  Control: 2,
  Ctrl: 2,
  Meta: 4,
  Cmd: 4,
  Shift: 8,
};

/** Parses Playwright key notation (`Enter`, `Control+a`, `Shift+ArrowDown`, `/`) into CDP fields. */
export function parseKeyChord(spec: string): KeyChord {
  const parts = spec.length === 1 ? [spec] : spec.split('+');
  let modifiers = 0;
  for (let i = 0; i < parts.length - 1; i++) {
    const bit = MODIFIER_BITS[parts[i] as string];
    if (bit) modifiers |= bit;
  }
  const main = parts[parts.length - 1] as string;
  const named = NAMED_KEYS[main];
  if (named) {
    return {
      modifiers,
      key: named.key,
      code: named.code,
      windowsVirtualKeyCode: named.vk,
      text: modifiers & 7 ? '' : (named.text ?? ''),
    };
  }
  const ch = main.length === 1 ? main : (main[0] ?? '');
  const upper = ch.toUpperCase();
  const isLetter = /^[A-Z]$/.test(upper);
  const isDigit = /^[0-9]$/.test(ch);
  const code = isLetter ? `Key${upper}` : isDigit ? `Digit${ch}` : '';
  const vk = isLetter || isDigit ? upper.charCodeAt(0) : ch.charCodeAt(0);
  const printable = ch.length === 1 && (modifiers & 7) === 0;
  return { modifiers, key: ch, code, windowsVirtualKeyCode: vk, text: printable ? ch : '' };
}
