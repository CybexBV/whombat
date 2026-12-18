import type { AppProduct } from '@whombat/protocol/session';

const GATE = /process\.env\.EXPO_PUBLIC_WHOMBAT_PRODUCT\s*===\s*'home'\s*\?/g;
const MODE_GATE = /process\.env\.EXPO_PUBLIC_WHOMBAT_MODE\s*===\s*'fixtures'\s*\?/g;

/** The end of the expression that starts at `from`: the first `:` (or `stop`) outside brackets and strings. */
function branchEnd(source: string, from: string | number, stops: string): number {
  let depth = 0;
  for (let i = Number(from); i < source.length; i++) {
    const c = source[i] as string;
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === '\\') i++;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && stops.includes(c)) return i;
  }
  return source.length;
}

function foldGate(source: string, gate: RegExp, takeThen: boolean): string {
  let out = source;
  gate.lastIndex = 0;
  for (let m = gate.exec(out); m; m = gate.exec(out)) {
    const thenStart = m.index + m[0].length;
    const thenEnd = branchEnd(out, thenStart, ':');
    const elseEnd = branchEnd(out, thenEnd + 1, ';,');
    const kept = takeThen ? out.slice(thenStart, thenEnd) : out.slice(thenEnd + 1, elseEnd);
    out = `${out.slice(0, m.index)}(${kept.trim()})${out.slice(elseEnd)}`;
    gate.lastIndex = m.index + 1;
  }
  gate.lastIndex = 0;
  return out;
}

/** The source as `product`'s bundle keeps it: the other side of each product gate taken out. */
export function keptFor(source: string, product: AppProduct, options?: { release?: boolean }): string {
  const byProduct = foldGate(source, GATE, product === 'home');
  return options?.release ? foldGate(byProduct, MODE_GATE, false) : byProduct;
}
