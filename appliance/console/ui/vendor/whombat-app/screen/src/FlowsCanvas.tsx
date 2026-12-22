/**
 * The Software page's moving lines on one HiDPI `<canvas>` (`RIVER_BOX`), tuned for a screen that is always on: a
 * display-paced frame loop at up to 60 fps (`framePacer`) that sleeps between the frames it draws and stops when
 * nothing moves or the page is hidden. The faint lines are baked once they settle and each light is a sprite made
 * beforehand, so a frame makes no gradients. How the lines move between frames and views is `flowsMotion.ts`.
 *
 * Every colour is read at runtime from `@whombat/tokens` CSS custom properties, so both themes stay true to them.
 */

import { memo, useEffect, useRef } from 'react';
import { evalCubic, RIVER_BOX, type Stream, type StreamColour } from './flowsLayout';
import {
  advanceMotion,
  cometAt,
  framePacer,
  type Quad,
  type Shown,
  SPARKS,
  sparkAt,
  sparkStart,
  syncMotion,
} from './flowsMotion';
import type { DeskFlowWho } from './types';

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const FALLBACK_RGB: Rgb = { r: 160, g: 150, b: 140 };
/** Size of each pre-baked radial glow stamp in pixels. */
const STAMP_PX = 48;
/** The canvas' pixels per stage pixel. */
const DPR = 2;
/** A frame that comes late (a busy moment, a hidden page) moves the river on by at most this many seconds. */
const MAX_STEP_SECONDS = 0.1;

const smoothstep = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

/** Parses a computed CSS token string (`#rrggbb` or `rgb(r, g, b)`) into RGB channels. */
function parseRgb(raw: string): Rgb {
  const s = raw.trim();
  if (s.startsWith('#') && s.length === 7) {
    const n = Number.parseInt(s.slice(1), 16);
    if (Number.isFinite(n)) return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(s);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  return FALLBACK_RGB;
}

const rgba = (c: Rgb, a: number) => `rgba(${c.r}, ${c.g}, ${c.b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
const rgbStr = (c: Rgb) => `rgb(${c.r}, ${c.g}, ${c.b})`;
const isLightRgb = (c: Rgb) => c.r * 0.299 + c.g * 0.587 + c.b * 0.114 > 140;

/** Reads whether the host asks for reduced motion (the box's kiosk sets this when drawing in software). */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

interface Palette {
  css: Record<StreamColour, string>;
  stamps: Record<StreamColour, HTMLCanvasElement>;
  brightCss: string;
  orbit: Record<DeskFlowWho, string>;
  warnCss: string;
  light: boolean;
}

/** Pre-bakes one soft radial glow sprite per stream colour so animation frames never call `createRadialGradient`. */
function makeGlowStamp(col: Rgb, bright: Rgb): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = STAMP_PX;
  c.height = STAMP_PX;
  const gctx = c.getContext('2d');
  if (gctx) {
    const half = STAMP_PX / 2;
    const g = gctx.createRadialGradient(half, half, 0.8, half, half, half);
    g.addColorStop(0, rgbStr(bright));
    g.addColorStop(0.36, rgbStr(col));
    g.addColorStop(1, rgba(col, 0));
    gctx.fillStyle = g;
    gctx.fillRect(0, 0, STAMP_PX, STAMP_PX);
  }
  return c;
}

const COLOURS: Record<StreamColour, string> = {
  claude: '--maker-claude',
  openai: '--maker-openai',
  gemini: '--maker-gemini',
  ok: '--ok',
  warn: '--warn',
};

function readPalette(el: HTMLElement): Palette {
  const cs = getComputedStyle(el);
  const token = (name: string) => parseRgb(cs.getPropertyValue(name));
  const light = isLightRgb(token('--bg'));
  const bright = light ? token('--ink') : token('--on-solid');
  const of = <T,>(make: (c: Rgb) => T) =>
    Object.fromEntries(Object.entries(COLOURS).map(([k, name]) => [k, make(token(name))])) as Record<
      StreamColour,
      T
    >;
  const css = of(rgbStr);
  return {
    css,
    // On a light page a dark heart would read as a smudge.
    stamps: of((c) => makeGlowStamp(c, light ? c : bright)),
    brightCss: rgbStr(bright),
    orbit: { claude: css.claude, openai: css.openai, gemini: css.gemini, other: rgbStr(token('--brand')) },
    warnCss: css.warn,
    light,
  };
}

/** Helpers circling their lane's dot, or the ring that spreads around one waiting for the person. */
export interface LiveDot {
  key: string;
  kind: 'helpers' | 'waits';
  node: string;
  x: number;
  y: number;
  n: number;
  who: DeskFlowWho;
}

/** Helpers circle this far from their lane's dot; the drawing without a canvas puts them there too. */
export const ORBIT_R = 18;

const streamDimmed = (s: Stream, nodes: ReadonlySet<string> | null) =>
  !!nodes && !(nodes.has(s.from) && nodes.has(s.to));

/** What one line's faint ribbon needs. */
type Ribbon = Pick<Shown, 'stream' | 'pts' | 'level'>;

/** A line's soft light (`glow`) and the thin thread in it. */
function drawRibbon(
  ctx: CanvasRenderingContext2D,
  { stream: r, pts: [p0, p1, p2, p3], level }: Ribbon,
  nodes: ReadonlySet<string> | null,
  pal: Palette,
  glow: boolean,
  fade: number,
) {
  const share = (streamDimmed(r, nodes) ? 0.12 : 1) * fade;
  const root = r.kind === 'root';
  ctx.strokeStyle = pal.css[r.colour];
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
  if (glow && !root) {
    ctx.globalCompositeOperation = pal.light ? 'source-over' : 'lighter';
    ctx.globalAlpha = (pal.light ? 0.08 : 0.1 + level * 0.11) * share;
    ctx.lineWidth = 5.5 + level * 5;
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = root ? 0.32 * share : (pal.light ? 0.34 : 0.28 + level * 0.16) * share;
  ctx.lineWidth = root ? 1 : 1.25;
  if (r.kind === 'wait') ctx.setLineDash([4, 5]);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** Bakes the settled lines onto a canvas of their own (`reuse`, to keep one). */
function bake(
  ribbons: Iterable<Ribbon>,
  nodes: ReadonlySet<string> | null,
  pal: Palette,
  reuse: HTMLCanvasElement | null,
): HTMLCanvasElement {
  const layer = reuse ?? document.createElement('canvas');
  sizeBox(layer, RIVER_BOX);
  const ctx = layer.getContext('2d');
  if (!ctx) return layer;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, layer.width, layer.height);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  for (const item of ribbons) drawRibbon(ctx, item, nodes, pal, true, 1);
  return layer;
}

/** Sizes a canvas' backing store; changing it clears the canvas, so only when it differs. */
function sizeBox(canvas: HTMLCanvasElement, box: { width: number; height: number }) {
  const w = box.width * DPR;
  const h = box.height * DPR;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}

/** A comet: a tail of six fading parts ending at `t` along the path. A long line's keeps the length of a short one's. */
function strokeComet(
  ctx: CanvasRenderingContext2D,
  s: Stream,
  [p0, p1, p2, p3]: Quad,
  t: number,
  level: number,
  alpha: number,
  headCss: string,
  colCss: string,
) {
  const steps = 6;
  const tail = (0.15 + level * 0.09) * (s.long ? 0.5 : 1);
  for (let i = 0; i < steps; i++) {
    const u0 = t - (i / steps) * tail;
    const u1 = t - ((i + 1) / steps) * tail;
    if (u0 < 0 || u1 > 1) continue;
    const a = evalCubic(p0, p1, p2, p3, Math.max(0, u1));
    const b = evalCubic(p0, p1, p2, p3, Math.min(1, u0));
    const fade = (1 - i / steps) ** 1.65;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = i === 0 ? headCss : colCss;
    ctx.globalAlpha = fade * (0.78 + level * 0.2) * alpha;
    ctx.lineWidth = (1.8 + level * 1.7) * (0.45 + 0.55 * fade);
    ctx.stroke();
  }
}

/** One line in motion: its comets and their light, its drifting sparks, and the light where it arrives. */
function drawMotion(
  ctx: CanvasRenderingContext2D,
  e: Shown,
  nodes: ReadonlySet<string> | null,
  pal: Palette,
  nowSec: number,
) {
  const { stream: r, pts, level } = e;
  const [p0, p1, p2, p3] = pts;
  const css = pal.css[r.colour];
  const stamp = pal.stamps[r.colour];
  const share = (streamDimmed(r, nodes) ? 0.12 : 1) * smoothstep(e.alpha);
  const light = (x: number, y: number, radius: number, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.drawImage(stamp, x - radius, y - radius, radius * 2, radius * 2);
  };

  for (const c of [0, 1] as const) {
    const out = c === 0 ? 1 : smoothstep(e.second);
    if (out <= 0.001) continue;
    const t = cometAt(e, c);
    strokeComet(ctx, r, pts, t, level, share * out, pal.light ? css : pal.brightCss, css);
    if (t > 0.01 && t < 0.99) {
      const head = evalCubic(p0, p1, p2, p3, t);
      const radius = r.kind === 'root' ? 4 : 8 + level * 5;
      light(head.x, head.y, radius, (pal.light ? 0.6 : 0.85) * share * out);
    }
  }

  ctx.fillStyle = css;
  for (let k = 0; k < SPARKS; k++) {
    const out = smoothstep(e.sparks[k] ?? 0);
    if (out <= 0.001) continue;
    const u = sparkAt(e, k);
    const p = evalCubic(p0, p1, p2, p3, u);
    const jitter = (((k * 29) % 11) - 5) * 0.4;
    const drift = Math.sin(nowSec * 3.1 + sparkStart(k, r.phase) * 14) * jitter;
    ctx.globalAlpha = Math.sin(u * Math.PI) * (0.45 + level * 0.38) * share * out;
    ctx.beginPath();
    ctx.arc(p.x, p.y + drift, 1.2 + ((k * 19) % 10) * 0.13, 0, Math.PI * 2);
    ctx.fill();
  }

  if (r.flare) {
    const pulse = 0.72 + 0.28 * Math.sin(nowSec * 3.4 + r.phase * 12);
    light(p3.x, p3.y, 9 + level * 4, (pal.light ? 0.52 : 0.75) * pulse * share);
  }
}

function drawDots(
  ctx: CanvasRenderingContext2D,
  dots: readonly LiveDot[],
  nodes: ReadonlySet<string> | null,
  pal: Palette,
  nowSec: number,
) {
  ctx.globalCompositeOperation = 'source-over';
  for (const d of dots) {
    const x = d.x - RIVER_BOX.x;
    const y = d.y - RIVER_BOX.y;
    const share = nodes && !nodes.has(d.node) ? 0.2 : 1;
    if (d.kind === 'waits') {
      const t = (nowSec * 0.6) % 1;
      ctx.globalAlpha = 0.55 * (1 - t) * share;
      ctx.strokeStyle = pal.warnCss;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 9 + 12 * t, 0, Math.PI * 2);
      ctx.stroke();
      continue;
    }
    ctx.globalAlpha = share;
    ctx.fillStyle = pal.orbit[d.who];
    for (let i = 0; i < d.n; i++) {
      const a = nowSec * 0.7 + (i / d.n) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * ORBIT_R, y + Math.sin(a) * ORBIT_R, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

interface Scene {
  /** The lines as shown now, by key; kept across views so nothing jumps. */
  shown: Map<string, Shown>;
  dots: readonly LiveDot[];
  /** Whether the canvas took its first view (its lines are there at once, without fading in). */
  opened: boolean;
  nodes: ReadonlySet<string> | null;
  layer: HTMLCanvasElement | null;
  baked: boolean;
  /** Starts the frame loop again on a new view or a tap. */
  wake: (() => void) | null;
}

export const RiverCanvas = memo(function RiverCanvas({
  streams,
  dots,
  activeNodes,
  still,
  className,
}: {
  streams: readonly Stream[];
  dots: readonly LiveDot[];
  /** The nodes of what was tapped, the rest dimmed. */
  activeNodes: ReadonlySet<string> | null;
  /** While editing or under reduced motion: nothing here, the page's own still lines show. */
  still: boolean;
  className?: string | undefined;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<Scene>({
    shown: new Map(),
    dots: [],
    opened: false,
    nodes: null,
    layer: null,
    baked: false,
    wake: null,
  });

  // A new view only says where each line goes next.
  useEffect(() => {
    if (still) return;
    const sc = sceneRef.current;
    const changed = syncMotion(sc.shown, streams, !sc.opened);
    if (changed || sc.nodes !== activeNodes) sc.baked = false;
    sc.opened = true;
    sc.dots = dots;
    sc.nodes = activeNodes;
    sc.wake?.();
  }, [streams, dots, activeNodes, still]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || still) return;
    sizeBox(canvas, RIVER_BOX);
    const sc = sceneRef.current;
    const pal = readPalette(canvas);
    sc.baked = false;

    /** Draws one frame; false once nothing moves any more. */
    const draw = (nowSec: number, dt: number): boolean => {
      const { shown, nodes } = sc;
      const { settled } = advanceMotion(shown, dt);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (settled) {
        if (!sc.baked) sc.layer = bake(shown.values(), nodes, pal, sc.layer);
        sc.baked = true;
        if (sc.layer) ctx.drawImage(sc.layer, 0, 0);
      }
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      if (!settled) {
        sc.baked = false;
        for (const e of shown.values()) drawRibbon(ctx, e, nodes, pal, true, smoothstep(e.alpha));
      }
      ctx.lineCap = 'round';
      ctx.globalCompositeOperation = pal.light ? 'source-over' : 'lighter';
      for (const e of shown.values()) drawMotion(ctx, e, nodes, pal, nowSec);
      drawDots(ctx, sc.dots, nodes, pal, nowSec);
      // A thread waiting for an answer doesn't keep an otherwise still page drawing.
      return shown.size > 0;
    };

    // Frames come from requestAnimationFrame, so each drawn frame lands on one of the display's and stays on screen
    // as long as the others; between them the loop sleeps on a timer that wakes it just before the next one it draws.
    // Everything moves by the time between drawn frames, taken from the frames' own timestamps.
    const pacer = framePacer();
    let raf = 0;
    let timer = 0;
    let next = false;
    let last = 0;
    const ask = (atOnce: boolean) => {
      next = atOnce;
      raf = window.requestAnimationFrame(frame);
    };
    function frame(ts: number) {
      raf = 0;
      if (document.hidden) return;
      if (pacer.due(ts, next)) {
        const dt = last > 0 ? Math.min(MAX_STEP_SECONDS, Math.max(0, (ts - last) / 1000)) : 0;
        last = ts;
        if (!draw(ts / 1000, dt)) return;
      }
      const wait = pacer.wait(performance.now());
      if (wait < 1) ask(true);
      else
        timer = window.setTimeout(() => {
          timer = 0;
          if (!document.hidden) ask(false);
        }, wait);
    }
    const wake = () => {
      if (raf || timer || document.hidden) return;
      last = 0;
      pacer.reset();
      ask(true);
    };
    sc.wake = wake;

    // The first frame at once, so first paint and screenshots show the flows.
    draw(performance.now() / 1000, 0);
    const onVis = () => {
      if (!document.hidden) wake();
    };
    document.addEventListener('visibilitychange', onVis);
    wake();
    return () => {
      sc.wake = null;
      document.removeEventListener('visibilitychange', onVis);
      if (raf) window.cancelAnimationFrame(raf);
      if (timer) window.clearTimeout(timer);
      raf = 0;
      timer = 0;
    };
  }, [still]);

  return (
    <canvas
      ref={ref}
      className={className}
      style={{ left: RIVER_BOX.x, top: RIVER_BOX.y, width: RIVER_BOX.width, height: RIVER_BOX.height }}
    />
  );
});
