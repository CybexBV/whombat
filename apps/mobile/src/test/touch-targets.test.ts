/**
 * Static audit of every `<Touchable>` / `<Pressable>` / `<Switch>` in the mobile app (every `.tsx` under `src/`,
 * excluding `Touchable.tsx` itself, tests and stories): each one that declares an explicit pixel size must reach the 44dp minimum
 * (README "Accessibility") once its `hitSlop` is added, either literally sized (`minHeight: 44`) or padded
 * with `hitSlopFor()`/`hitSlop` (see `ui/touchTarget.ts`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { meetsMinTouchTarget } from '../ui/touchTarget';

const ROOT = new URL('../../', import.meta.url);

/** Every screen and part of the app: each `<Touchable>`, `<Pressable>` and `<Switch>` in them is checked. */
const FILES = (readdirSync(new URL('src/', ROOT), { recursive: true }) as string[])
  .map((f) => f.split('\\').join('/'))
  .filter((f) => f.endsWith('.tsx') && !/\.(test|stories)\.tsx$/.test(f) && f !== 'ui/Touchable.tsx')
  .map((f) => `src/${f}`)
  .sort();

interface Site {
  tag: string;
  props: string;
}

/** Finds every `<Touchable ...>` / `<Pressable ...>` (or `tags`) opening tag and its prop text (brace-depth aware). */
function findSites(source: string, tags = /<(Touchable|Pressable)\b/g): Site[] {
  const sites: Site[] = [];
  const re = new RegExp(tags.source, 'g');
  let m: RegExpExecArray | null = re.exec(source);
  while (m) {
    const tag = m[1] as string;
    let i = re.lastIndex;
    let depth = 0;
    const start = i;
    while (i < source.length) {
      const ch = source[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0) break;
      i++;
    }
    sites.push({ tag, props: source.slice(start, i) });
    m = re.exec(source);
  }
  return sites;
}

/** A `n` / `{n}` numeric prop value, e.g. `width={34}` or (inside a style object) `width: 34`. */
function numberProp(props: string, name: string): number | undefined {
  const m = new RegExp(`\\b${name}(?::|=\\{)\\s*(\\d+(?:\\.\\d+)?)`).exec(props);
  return m ? Number(m[1]) : undefined;
}

/**
 * A site's declared size on one axis: its `height` (or `width`), else its `minHeight` (`minWidth`). A minimum of 0 is
 * how a flex row lets its text shrink, not a size.
 */
function sizeProp(props: string, axis: 'height' | 'width'): number | undefined {
  const exact = numberProp(props, axis);
  if (exact !== undefined) return exact;
  const min = numberProp(props, axis === 'height' ? 'minHeight' : 'minWidth');
  return min ? min : undefined;
}

/** `hitSlop={6}`, `hitSlop={{top: 6, ...}}` or `hitSlop={hitSlopFor(32)}` (resolved against the real helper). */
function hitSlop(props: string): { top: number; bottom: number; left: number; right: number } {
  const zero = { top: 0, bottom: 0, left: 0, right: 0 };
  const fn = /hitSlop=\{hitSlopFor\((\d+(?:\.\d+)?)\)\}/.exec(props);
  if (fn) {
    // biome-ignore lint/style/noNonNullAssertion: matched by the regex above
    const size = Number(fn[1]!);
    const pad = Math.max(0, Math.ceil((44 - size) / 2));
    return { top: pad, bottom: pad, left: pad, right: pad };
  }
  const num = /hitSlop=\{(\d+(?:\.\d+)?)\}/.exec(props);
  if (num) {
    // biome-ignore lint/style/noNonNullAssertion: matched by the regex above
    const n = Number(num[1]!);
    return { top: n, bottom: n, left: n, right: n };
  }
  const obj = /hitSlop=\{\{([^}]*)\}\}/.exec(props);
  if (obj) {
    const edges = {
      top: numberProp(obj[1] ?? '', 'top') ?? 0,
      bottom: numberProp(obj[1] ?? '', 'bottom') ?? 0,
      left: numberProp(obj[1] ?? '', 'left') ?? 0,
      right: numberProp(obj[1] ?? '', 'right') ?? 0,
    };
    // `[first ? 'left' : 'right']: 4`: one of a pair grows on its own side only. Whichever it is, that axis gets it.
    const either =
      /\[[^\]]*\?\s*'(left|right|top|bottom)'\s*:\s*'(left|right|top|bottom)'\s*\]:\s*(\d+(?:\.\d+)?)/.exec(
        obj[1] ?? '',
      );
    const [one, other] = [either?.[1], either?.[2]] as (keyof typeof edges | undefined)[];
    const across = (side: string | undefined) => side === 'left' || side === 'right';
    if (one && other && across(one) === across(other)) edges[one] += Number(either?.[3]);
    return edges;
  }
  return zero;
}

describe('mobile touch targets', () => {
  it('reads a hitSlop that grows one of a pair on its own side', () => {
    const slop = (key: string) => hitSlop(`hitSlop={{ top: 4, bottom: 4, [${key}]: 4 }}`);
    expect(slop("first ? 'left' : 'right'")).toEqual({ top: 4, bottom: 4, left: 4, right: 0 });
    // Sides of different axes: neither is sure to get it.
    expect(slop("first ? 'left' : 'top'")).toEqual({ top: 4, bottom: 4, left: 0, right: 0 });
    expect(slop('side')).toEqual({ top: 4, bottom: 4, left: 0, right: 0 });
  });

  it('reaches 44dp (size + hitSlop) wherever a call site declares an explicit pixel size', () => {
    const failures: string[] = [];
    for (const path of FILES) {
      const source = readFileSync(new URL(path, ROOT), 'utf8');
      for (const site of findSites(source)) {
        const height = sizeProp(site.props, 'height');
        const width = sizeProp(site.props, 'width');
        // Flex-driven or content-driven axes (no explicit px size) aren't checkable statically; the
        // known sites without an explicit height/width were reviewed by hand (see docs/decisions/accessibility.md).
        if (height === undefined && width === undefined) continue;
        const slop = hitSlop(site.props);
        const ok = meetsMinTouchTarget({ width: width ?? 44, height: height ?? 44 }, slop);
        if (!ok)
          failures.push(
            `${path}: <${site.tag}> ${width ?? '?'}x${height ?? '?'} + hitSlop ${JSON.stringify(slop)}`,
          );
      }
    }
    expect(failures).toEqual([]);
  });

  it('keeps every <Switch> at least 44dp tall (Android draws it smaller)', () => {
    const failures: string[] = [];
    let switches = 0;
    for (const path of FILES) {
      const source = readFileSync(new URL(path, ROOT), 'utf8');
      const sites = findSites(source, /<(Switch)\b/g);
      switches += sites.length;
      for (const site of sites)
        if ((numberProp(site.props, 'minHeight') ?? 0) < 44) failures.push(`${path}: <Switch> under 44dp`);
    }
    expect(failures).toEqual([]);
    // The walk found the app's switches (a broken glob would pass with none).
    expect(switches).toBeGreaterThan(20);
  });

  it('keeps every tapped iOS menu button at least 44dp itself (a native view takes no hitSlop)', () => {
    const failures: string[] = [];
    let menus = 0;
    for (const path of FILES) {
      const source = readFileSync(new URL(path, ROOT), 'utf8');
      for (const site of findSites(source, /<(NativeMenu)\b/g)) {
        if (!/trigger="tap"/.test(site.props)) continue;
        menus++;
        // The style is written in place, or named: then its declaration in the same file says the size.
        const named = /style=\{([A-Za-z_]\w*)\}/.exec(site.props)?.[1];
        let style = site.props;
        if (named) {
          const at = new RegExp(`const ${named}\\b[^=]*=`).exec(source)?.index;
          style = at === undefined ? '' : source.slice(at, source.indexOf(';', at));
        }
        const height = sizeProp(style, 'height');
        const width = sizeProp(style, 'width');
        if ((height !== undefined && height < 44) || (width !== undefined && width < 44))
          failures.push(`${path}: tapped <NativeMenu> ${width ?? '?'}x${height ?? '?'}`);
      }
    }
    expect(failures).toEqual([]);
    expect(menus).toBeGreaterThan(8);
  });

  it('pads with hitSlopFor(n) only a control that is n dp on some axis (no assumed sizes)', () => {
    // `hitSlopFor(28)` on a text button with no size of its own claimed 28dp while the button was ~27dp
    // tall inside a 36dp chip that clips touches (Android verification): the padding must match a real size.
    // Sized by their content, reviewed by hand: the 36dp avatar (chat header title) and the
    // receipt row (20dp badge + two lines + 10dp padding ≥ 40dp).
    const sizedByContent: Record<string, number[]> = {
      'src/ui/chat.tsx': [40],
      'src/ui/headers.tsx': [36],
    };
    const failures: string[] = [];
    for (const path of FILES) {
      const source = readFileSync(new URL(path, ROOT), 'utf8');
      const reviewed = [...(sizedByContent[path] ?? [])];
      for (const site of findSites(source)) {
        const fn = /hitSlop=\{hitSlopFor\((\d+(?:\.\d+)?)\)\}/.exec(site.props);
        if (!fn) continue;
        const claimed = Number(fn[1]);
        const sizes = ['height', 'minHeight', 'width', 'minWidth'].map((n) => numberProp(site.props, n));
        if (sizes.includes(claimed)) continue;
        const i = reviewed.indexOf(claimed);
        if (i >= 0) reviewed.splice(i, 1);
        else failures.push(`${path}: <${site.tag}> hitSlopFor(${claimed}) without that size`);
      }
    }
    expect(failures).toEqual([]);
  });
});
