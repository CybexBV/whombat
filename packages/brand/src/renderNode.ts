import { createElement, type ReactElement } from 'react';
import type { LogoNode } from './logoShapes.js';

/** A node tree as React elements; `rootProps` go on the root `<svg>` only. */
export function renderNode(node: LogoNode, rootProps: Record<string, unknown>, key?: number): ReactElement {
  const props = key === undefined ? { ...node.attrs, ...rootProps } : { key, ...node.attrs };
  return createElement(node.tag, props, ...node.children.map((c, i) => renderNode(c, rootProps, i)));
}
