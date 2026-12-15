/**
 * GPU-accelerated HiDPI `<canvas>` renderers for the Software page, tuned for low CPU/GPU/power draw on always-on
 * appliances (including high-refresh panels like 180 Hz displays):
 * - `FlowRiverCanvas`: two tightly cropped canvases — `RIVER_BOX` (`120 × 490`) for model tokens and `WAY_RIVER_BOX`
 *   (`480 × 474`) for checks, joins, reverse amber fix loops and vertical release/app drops — driven by one shared
 *   display-paced frame loop at up to 60 fps (`framePacer`), pre-baking settled Bézier ribbons and radial-glow sprite stamps into offscreen canvases so each frame does minimal drawImage blits with zero per-frame gradient
 *   allocations, and pausing when both rivers are empty or the document is hidden. How the streams move between frames
 *   and views is `flowsMotion.ts`.
 * - `SparkCanvas`: smooth 60-minute area sparkline drawn once per data change (no animation loop, no `shadowBlur`).
 * - `ScopeCanvas`: wide 1-hour dual-trace CPU/Memory oscilloscope drawn once per data change (no animation loop, no
 *   `shadowBlur`).
 *
 * Every colour is read at runtime from `@whombat/tokens` CSS custom properties (`--maker-*`, `--ok`, `--warn`, `--sf`,
 * `--chart1`, `--chart4`, `--line2`, `--on-solid`, `--ink`, `--bg`), so dark and light themes stay true to the token
 * system with no literal colours.
 */

import { memo, useEffect, useRef } from 'react';
import {
  evalCubic,
  type FlowStream,
  RIVER_BOX,
  WAY_RIVER_BOX,
  type WayStream,
  type WayStreamTone,
} from './flowsLayout';
import { advanceMoments, type LiveMoment, momentDuration, type WayMoment } from './flowsMoments';
import {
  advanceMotion,
  advanceWayMotion,
  cometAt,
  framePacer,
  localQuad,
  type Quad,
  type Shown,
  SPARKS,
  sparkAt,
  sparkStart,
  syncMotion,
  syncWayMotion,
  type WayShown,
  wayCometAt,
  wayLocalQuad,
  waySparkAt,
} from './flowsMotion';
import { drawWayOverlay, type WayDrawPalette, type WayVisuals, wayVisualsNeedFrames } from './flowsWayDraw';
import type { DeskFlowMakerId } from './types';

export type { WayVisuals } from './flowsWayDraw';

export type Spotlight =
  | { type: 'maker'; id: DeskFlowMakerId }
  | { type: 'thread'; id: string }
  | { type: 'whombat' }
  | { type: 'council' }
  | { type: 'change'; id: string }
  | { type: 'release' }
  | { type: 'app'; platform: 'android' | 'ios' }
  | null;

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const FALLBACK_RGB: Rgb = { r: 160, g: 150, b: 140 };
/** Size of each pre-baked radial glow stamp in pixels. */
const STAMP_PX = 48;
/** The river canvas' pixels per stage pixel. */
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

interface Palette extends WayDrawPalette {
  makerCss: Record<DeskFlowMakerId, string>;
  wayCss: Record<WayStreamTone, string>;
  brightCss: string;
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

function readPalette(el: HTMLElement): Palette {
  const cs = getComputedStyle(el);
  const bg = parseRgb(cs.getPropertyValue('--bg'));
  const sf = parseRgb(cs.getPropertyValue('--sf'));
  const ink = parseRgb(cs.getPropertyValue('--ink'));
  const bad = parseRgb(cs.getPropertyValue('--bad'));
  const brand = parseRgb(cs.getPropertyValue('--brand'));
  const light = isLightRgb(bg);
  const makers: Record<DeskFlowMakerId, Rgb> = {
    claude: parseRgb(cs.getPropertyValue('--maker-claude')),
    openai: parseRgb(cs.getPropertyValue('--maker-openai')),
    gemini: parseRgb(cs.getPropertyValue('--maker-gemini')),
  };
  const way: Record<WayStreamTone, Rgb> = {
    ok: parseRgb(cs.getPropertyValue('--ok')),
    warn: parseRgb(cs.getPropertyValue('--warn')),
  };
  const bright = light ? ink : parseRgb(cs.getPropertyValue('--on-solid'));
  return {
    makers,
    makerCss: {
      claude: rgbStr(makers.claude),
      openai: rgbStr(makers.openai),
      gemini: rgbStr(makers.gemini),
    },
    way,
    wayCss: {
      ok: rgbStr(way.ok),
      warn: rgbStr(way.warn),
    },
    bad,
    brand,
    ink,
    surface: sf,
    bright,
    brightCss: rgbStr(bright),
    light,
    stamps: {
      claude: makeGlowStamp(makers.claude, bright),
      openai: makeGlowStamp(makers.openai, bright),
      gemini: makeGlowStamp(makers.gemini, bright),
    },
    wayStamps: {
      ok: makeGlowStamp(way.ok, bright),
      warn: makeGlowStamp(way.warn, bright),
    },
    brandStamp: makeGlowStamp(brand, bright),
  };
}

function streamDimmed(stream: FlowStream, activeNodes: ReadonlySet<string> | null): boolean {
  if (!activeNodes) return false;
  return !(activeNodes.has(`maker:${stream.who}`) && activeNodes.has(stream.at));
}

function wayStreamDimmed(stream: WayStream, activeNodes: ReadonlySet<string> | null): boolean {
  if (!activeNodes) return false;
  if (stream.kind === 'release') return !activeNodes.has('release');
  return !stream.nodes.every((n) => activeNodes.has(n));
}

function spotlightSignature(s: Spotlight): string {
  if (!s) return '';
  if ('id' in s) return `${s.type}:${s.id}`;
  if ('platform' in s) return `${s.type}:${s.platform}`;
  return s.type;
}

/** What one token stream's faint line needs: its maker, its path and the intensity shown. */
interface Ribbon {
  stream: FlowStream;
  pts: Quad;
  level: number;
}

/** What one right-hand delivery stream's faint line needs. */
interface WayRibbon {
  stream: WayStream;
  pts: Quad;
  level: number;
}

/** Draws one token stream's ambient glow ribbon (`glow`) and crisp filament guide at the given opacity multiplier. */
function drawRibbon(
  ctx: CanvasRenderingContext2D,
  { stream: r, pts: [p0, p1, p2, p3], level }: Ribbon,
  activeNodes: ReadonlySet<string> | null,
  palette: Palette,
  glow: boolean,
  fade: number,
) {
  const colCss = palette.makerCss[r.who];
  const alphaScale = (streamDimmed(r, activeNodes) ? 0.12 : 1) * fade;

  if (glow) {
    ctx.globalCompositeOperation = palette.light ? 'source-over' : 'lighter';
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    ctx.strokeStyle = colCss;
    ctx.globalAlpha = (palette.light ? 0.08 : 0.1 + level * 0.11) * alphaScale;
    ctx.lineWidth = 5.5 + level * 5;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
  ctx.strokeStyle = colCss;
  ctx.globalAlpha = (palette.light ? 0.34 : 0.28 + level * 0.16) * alphaScale;
  ctx.lineWidth = 1.25;
  ctx.lineCap = 'round';
  ctx.stroke();
}

/** Draws one right-hand delivery stream's ambient glow and filament, in its change's colour. */
function drawWayRibbon(
  ctx: CanvasRenderingContext2D,
  { stream: r, pts: [p0, p1, p2, p3], level }: WayRibbon,
  activeNodes: ReadonlySet<string> | null,
  palette: Palette,
  glow: boolean,
  fade: number,
) {
  const stroke = palette.wayCss[r.tone];
  const alphaScale = (wayStreamDimmed(r, activeNodes) ? 0.12 : 1) * fade;

  if (glow) {
    ctx.globalCompositeOperation = palette.light ? 'source-over' : 'lighter';
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    ctx.strokeStyle = stroke;
    ctx.globalAlpha =
      (palette.light ? 0.08 : r.short ? 0.08 + level * 0.08 : 0.09 + level * 0.11) * alphaScale;
    ctx.lineWidth = r.short ? 3.2 + level * 2.5 : 5 + level * 4.5;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
  ctx.strokeStyle = stroke;
  ctx.globalAlpha = (palette.light ? 0.36 : 0.28 + level * 0.18) * alphaScale;
  ctx.lineWidth = 1.25;
  ctx.lineCap = 'round';
  if (r.dashed) ctx.setLineDash([4, 5]);
  ctx.stroke();
  if (r.dashed) ctx.setLineDash([]);
}

/** Pre-bakes settled left ribbons onto an offscreen canvas (reusing `reuse` to avoid churn). */
function bakeStaticLayer(
  ribbons: readonly Ribbon[],
  activeNodes: ReadonlySet<string> | null,
  palette: Palette,
  glow: boolean,
  reuse?: HTMLCanvasElement | null,
): HTMLCanvasElement {
  const layer = reuse ?? document.createElement('canvas');
  sizeBox(layer, RIVER_BOX);
  const ctx = layer.getContext('2d');
  if (!ctx) return layer;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, layer.width, layer.height);
  if (ribbons.length === 0) return layer;

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  for (const item of ribbons) drawRibbon(ctx, item, activeNodes, palette, glow, 1);
  return layer;
}

/** Pre-bakes settled right delivery ribbons onto an offscreen canvas (reusing `reuse` to avoid churn). */
function bakeWayStaticLayer(
  ribbons: readonly WayRibbon[],
  activeNodes: ReadonlySet<string> | null,
  palette: Palette,
  glow: boolean,
  reuse?: HTMLCanvasElement | null,
): HTMLCanvasElement {
  const layer = reuse ?? document.createElement('canvas');
  sizeBox(layer, WAY_RIVER_BOX);
  const ctx = layer.getContext('2d');
  if (!ctx) return layer;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, layer.width, layer.height);
  if (ribbons.length === 0) return layer;

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  for (const item of ribbons) drawWayRibbon(ctx, item, activeNodes, palette, glow, 1);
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

/** A comet: a tail of `steps` fading segments ending at `t` along the path. */
function strokeComet(
  ctx: CanvasRenderingContext2D,
  [p0, p1, p2, p3]: Quad,
  t: number,
  level: number,
  steps: number,
  alpha: number,
  headCss: string,
  colCss: string,
  short = false,
) {
  const tailLen = short ? 0.38 : 0.15 + level * 0.09;
  for (let s = 0; s < steps; s++) {
    const u0 = t - (s / steps) * tailLen;
    const u1 = t - ((s + 1) / steps) * tailLen;
    if (u0 < 0 || u1 > 1) continue;
    const a = evalCubic(p0, p1, p2, p3, Math.max(0, u1));
    const b = evalCubic(p0, p1, p2, p3, Math.min(1, u0));
    const fade = (1 - s / steps) ** 1.65;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = s === 0 ? headCss : colCss;
    ctx.globalAlpha = fade * (0.78 + level * 0.2) * alpha;
    ctx.lineWidth = (short ? 1.5 + level * 1.1 : 1.8 + level * 1.7) * (0.45 + 0.55 * fade);
    ctx.stroke();
  }
}

/** The left river standing still (Settings' previews, reduced motion): faint lines, one comet each, a dot at each card. */
function drawStill(
  canvas: HTMLCanvasElement,
  streams: readonly FlowStream[],
  activeNodes: ReadonlySet<string> | null,
  pal: Palette,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  sizeBox(canvas, RIVER_BOX);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.lineCap = 'round';
  for (const r of streams) {
    const pts = localQuad(r);
    const p3 = pts[3];
    const colCss = pal.makerCss[r.who];
    const alphaScale = streamDimmed(r, activeNodes) ? 0.12 : 1;
    drawRibbon(ctx, { stream: r, pts, level: r.intensity }, activeNodes, pal, false, 1);
    const comets = (r.rate ?? 40) > 220 ? 2 : 1;
    for (let c = 0; c < comets; c++) {
      strokeComet(ctx, pts, (r.phase + c / comets + 0.35) % 1, r.intensity, 4, alphaScale, colCss, colCss);
    }
    ctx.fillStyle = colCss;
    ctx.globalAlpha = 0.85 * alphaScale;
    ctx.beginPath();
    ctx.arc(p3.x, p3.y, 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** The right delivery canvas standing still (Settings' previews, reduced motion). */
function drawWayStill(
  canvas: HTMLCanvasElement,
  streams: readonly WayStream[],
  activeNodes: ReadonlySet<string> | null,
  pal: Palette,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  sizeBox(canvas, WAY_RIVER_BOX);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.lineCap = 'round';
  for (const r of streams) {
    const pts = wayLocalQuad(r);
    const p3 = pts[3];
    const colCss = pal.wayCss[r.tone];
    const alphaScale = wayStreamDimmed(r, activeNodes) ? 0.12 : 1;
    drawWayRibbon(ctx, { stream: r, pts, level: r.intensity }, activeNodes, pal, false, 1);
    for (let c = 0; c < r.comets; c++) {
      strokeComet(
        ctx,
        pts,
        (r.phase + c / r.comets + 0.35) % 1,
        r.intensity,
        4,
        alphaScale,
        colCss,
        colCss,
        r.short,
      );
    }
    ctx.fillStyle = colCss;
    ctx.globalAlpha = 0.85 * alphaScale;
    ctx.beginPath();
    ctx.arc(p3.x, p3.y, r.short ? 2.2 : 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* 1. GPU Flow River Canvas (Left Token River + Right Delivery River) ---------------------------------------------- */

export interface MomentBatch {
  seq: number;
  items: readonly Exclude<WayMoment, { kind: 'count' }>[];
}

interface RiverScene {
  /** Left token streams as shown now, by key; preserved across views so nothing jumps. */
  shown: Map<string, Shown>;
  /** Right delivery, fix-loop and release streams as shown now, by key. */
  wayShown: Map<string, WayShown>;
  /** Right-column transit rails, release cargo beads and app bars drawn on the right canvas. */
  wayVisuals: WayVisuals | null;
  /** Eased fill percentages for the release bar and phone app bars. */
  eased: Map<string, number>;
  /** Active one-off celebration moments (rings, sweeps, conduit bead drop, Beta & app landing glows). */
  liveMoments: LiveMoment[];
  /** Sequence number of the last moment batch queued, so StrictMode / spotlight toggles never double-fire. */
  lastMomentSeq: number;
  /** Whether the moving rivers have taken their first view (streams appear at once, without fading in). */
  opened: boolean;
  activeNodes: ReadonlySet<string> | null;
  spotKey: string;
  staticLayer: HTMLCanvasElement | null;
  staticLayerValid: boolean;
  wayStaticLayer: HTMLCanvasElement | null;
  wayStaticLayerValid: boolean;
  /** Tracks whether each canvas has pixels to clear when its stream map empties. */
  leftDirty: boolean;
  rightDirty: boolean;
  /** Whether the right canvas has a static visual change (rails, bars, spotlight) that needs one repaint. */
  rightNeedsPaint: boolean;
  /** Whether a right-column bar was easing on the previous frame (needs frames until settled). */
  rightEasing: boolean;
  palette: Palette | null;
  /** Starts the shared frame loop again (or paints one frame when quiet) on any view or spotlight change. */
  wake: (() => void) | null;
}

export const FlowRiverCanvas = memo(function FlowRiverCanvas({
  streams,
  wayStreams,
  wayVisuals,
  momentBatch,
  spotlight,
  activeNodes,
  still,
  className,
}: {
  streams: readonly FlowStream[];
  wayStreams: readonly WayStream[];
  wayVisuals?: WayVisuals | null | undefined;
  momentBatch?: MomentBatch | undefined;
  spotlight: Spotlight;
  activeNodes: ReadonlySet<string> | null;
  /** True while editing or under reduced motion: no animation loop. */
  still: boolean;
  className?: string;
}) {
  const leftRef = useRef<HTMLCanvasElement>(null);
  const rightRef = useRef<HTMLCanvasElement>(null);
  const spotKey = spotlightSignature(spotlight);
  const sceneRef = useRef<RiverScene>({
    shown: new Map(),
    wayShown: new Map(),
    wayVisuals: null,
    eased: new Map(),
    liveMoments: [],
    lastMomentSeq: 0,
    opened: false,
    activeNodes: null,
    spotKey: '',
    staticLayer: null,
    staticLayerValid: false,
    wayStaticLayer: null,
    wayStaticLayerValid: false,
    leftDirty: false,
    rightDirty: false,
    rightNeedsPaint: true,
    rightEasing: false,
    palette: null,
    wake: null,
  });

  // Each new view: still rivers draw once; moving ones only learn where their streams, rails and moments go next.
  useEffect(() => {
    const left = leftRef.current;
    const right = rightRef.current;
    if (!left || !right) return;
    const sc = sceneRef.current;
    if (!sc.palette) sc.palette = readPalette(left);
    if (still || prefersReducedMotion()) {
      sc.shown.clear();
      sc.wayShown.clear();
      sc.liveMoments.length = 0;
      sc.opened = false;
      sc.staticLayerValid = false;
      sc.wayStaticLayerValid = false;
      drawStill(left, streams, activeNodes, sc.palette);
      drawWayStill(right, wayStreams, activeNodes, sc.palette);
      return;
    }
    const spotChanged = sc.spotKey !== spotKey;
    const nextVisuals = wayVisuals ?? null;
    const visualsChanged = sc.wayVisuals !== nextVisuals;
    sc.activeNodes = activeNodes;
    sc.spotKey = spotKey;
    sc.wayVisuals = nextVisuals;
    let addedMoments = false;
    if (momentBatch && momentBatch.seq > sc.lastMomentSeq) {
      sc.lastMomentSeq = momentBatch.seq;
      for (const moment of momentBatch.items) {
        sc.liveMoments.push({ moment, age: 0, duration: momentDuration(moment) });
        addedMoments = true;
      }
    }
    const leftChanged = syncMotion(sc.shown, streams, !sc.opened);
    const rightChanged = syncWayMotion(sc.wayShown, wayStreams, !sc.opened);
    sc.opened = true;
    if (leftChanged || spotChanged) sc.staticLayerValid = false;
    if (rightChanged || spotChanged) sc.wayStaticLayerValid = false;
    if (rightChanged || visualsChanged || spotChanged || addedMoments) sc.rightNeedsPaint = true;
    sc.wake?.();
  }, [streams, wayStreams, wayVisuals, momentBatch, activeNodes, spotKey, still]);

  // One shared display-paced frame loop driving both cropped canvases at up to 60 fps, pausing when both are quiet.
  useEffect(() => {
    const left = leftRef.current;
    const right = rightRef.current;
    if (!left || !right || still || prefersReducedMotion()) return;
    const lctx = left.getContext('2d');
    const rctx = right.getContext('2d');
    if (!lctx || !rctx) return;
    sizeBox(left, RIVER_BOX);
    sizeBox(right, WAY_RIVER_BOX);
    const sc = sceneRef.current;
    const pal = readPalette(left);
    sc.palette = pal;
    sc.staticLayerValid = false;
    sc.wayStaticLayerValid = false;
    sc.rightNeedsPaint = true;
    const additive = !pal.light;
    const headCss = additive ? pal.brightCss : '';

    const drawLeft = (nowSec: number, dt: number): boolean => {
      const { shown, activeNodes: nodes } = sc;
      const { settled } = advanceMotion(shown, dt);
      if (shown.size === 0) {
        if (sc.leftDirty) {
          lctx.setTransform(1, 0, 0, 1, 0, 0);
          lctx.clearRect(0, 0, left.width, left.height);
          sc.leftDirty = false;
        }
        sc.staticLayerValid = false;
        return false;
      }
      sc.leftDirty = true;
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.clearRect(0, 0, left.width, left.height);

      if (settled) {
        if (!sc.staticLayerValid || !sc.staticLayer) {
          sc.staticLayer = bakeStaticLayer([...shown.values()], nodes, pal, true, sc.staticLayer);
          sc.staticLayerValid = true;
        }
        lctx.globalCompositeOperation = 'source-over';
        lctx.globalAlpha = 1;
        lctx.drawImage(sc.staticLayer, 0, 0);
      } else {
        sc.staticLayerValid = false;
        lctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        for (const e of shown.values()) drawRibbon(lctx, e, nodes, pal, true, smoothstep(e.alpha));
      }

      lctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      lctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';
      lctx.lineCap = 'round';

      for (const e of shown.values()) {
        const { stream: r, pts, level } = e;
        const [p0, p1, p2, p3] = pts;
        const colCss = pal.makerCss[r.who];
        const stamp = pal.stamps[r.who];
        const alphaScale = (streamDimmed(r, nodes) ? 0.12 : 1) * smoothstep(e.alpha);

        for (const c of [0, 1] as const) {
          const out = c === 0 ? 1 : smoothstep(e.second);
          if (out <= 0.001) continue;
          const t = cometAt(e, c);
          strokeComet(lctx, pts, t, level, 6, alphaScale * out, headCss || colCss, colCss);
          if (t > 0.01 && t < 0.99) {
            const head = evalCubic(p0, p1, p2, p3, t);
            const radius = 8 + level * 5;
            lctx.globalAlpha = (pal.light ? 0.6 : 0.85) * alphaScale * out;
            lctx.drawImage(stamp, head.x - radius, head.y - radius, radius * 2, radius * 2);
          }
        }

        lctx.fillStyle = colCss;
        for (let k = 0; k < SPARKS; k++) {
          const out = smoothstep(e.sparks[k] ?? 0);
          if (out <= 0.001) continue;
          const u = sparkAt(e, k);
          const pt = evalCubic(p0, p1, p2, p3, u);
          const edgeFade = Math.sin(u * Math.PI);
          const jitter = (((k * 29) % 11) - 5) * 0.4;
          const perp = Math.sin(nowSec * 3.1 + sparkStart(k, r.phase) * 14) * jitter;
          lctx.globalAlpha = edgeFade * (0.45 + level * 0.38) * alphaScale * out;
          lctx.beginPath();
          lctx.arc(pt.x, pt.y + perp, 1.2 + ((k * 19) % 10) * 0.13, 0, Math.PI * 2);
          lctx.fill();
        }

        const pulse = 0.72 + 0.28 * Math.sin(nowSec * 3.4 + r.phase * 12);
        const flareR = 9 + level * 4;
        lctx.globalAlpha = (pal.light ? 0.52 : 0.75) * pulse * alphaScale;
        lctx.drawImage(stamp, p3.x - flareR, p3.y - flareR, flareR * 2, flareR * 2);
      }
      lctx.globalCompositeOperation = 'source-over';
      lctx.globalAlpha = 1;
      return true;
    };

    const drawRight = (nowSec: number, dt: number): boolean => {
      const { wayShown, wayVisuals: visuals, liveMoments, eased, activeNodes: nodes } = sc;
      const hadWay = wayShown.size > 0;
      const hadMoments = liveMoments.length > 0;
      const { settled } = advanceWayMotion(wayShown, dt);
      advanceMoments(liveMoments, dt);
      if ((hadWay && wayShown.size === 0) || (hadMoments && liveMoments.length === 0)) {
        sc.rightNeedsPaint = true;
      }
      if (wayShown.size === 0 && !visuals && liveMoments.length === 0) {
        if (sc.rightDirty) {
          rctx.setTransform(1, 0, 0, 1, 0, 0);
          rctx.clearRect(0, 0, right.width, right.height);
          sc.rightDirty = false;
        }
        sc.wayStaticLayerValid = false;
        sc.rightNeedsPaint = false;
        sc.rightEasing = false;
        return false;
      }
      // Skip clearing and re-uploading the 956×948 right canvas while the right column is settled and idle:
      // drawLeft may keep the shared 60 fps loop running, but the right canvas stays completely untouched until
      // a stream, moment, spotlight or snapshot changes it.
      const needsAnim =
        wayShown.size > 0 || wayVisualsNeedFrames(visuals, liveMoments.length, sc.rightEasing);
      if (!needsAnim && !sc.rightNeedsPaint) {
        return false;
      }
      sc.rightDirty = true;
      sc.rightNeedsPaint = false;
      rctx.setTransform(1, 0, 0, 1, 0, 0);
      rctx.clearRect(0, 0, right.width, right.height);

      if (wayShown.size > 0) {
        if (settled) {
          if (!sc.wayStaticLayerValid || !sc.wayStaticLayer) {
            sc.wayStaticLayer = bakeWayStaticLayer(
              [...wayShown.values()],
              nodes,
              pal,
              true,
              sc.wayStaticLayer,
            );
            sc.wayStaticLayerValid = true;
          }
          rctx.globalCompositeOperation = 'source-over';
          rctx.globalAlpha = 1;
          rctx.drawImage(sc.wayStaticLayer, 0, 0);
        } else {
          sc.wayStaticLayerValid = false;
          rctx.setTransform(DPR, 0, 0, DPR, 0, 0);
          for (const e of wayShown.values()) drawWayRibbon(rctx, e, nodes, pal, true, smoothstep(e.alpha));
        }

        rctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        rctx.lineCap = 'round';

        for (const e of wayShown.values()) {
          const { stream: r, pts, level } = e;
          const [p0, p1, p2, p3] = pts;
          const endCss = pal.wayCss[r.tone];
          const stamp = pal.wayStamps[r.tone];
          const alphaScale = (wayStreamDimmed(r, nodes) ? 0.12 : 1) * smoothstep(e.alpha);

          rctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';
          for (const c of [0, 1] as const) {
            const out = c === 0 ? 1 : smoothstep(e.second);
            if (out <= 0.001) continue;
            const t = wayCometAt(e, c);
            strokeComet(rctx, pts, t, level, 6, alphaScale * out, headCss || endCss, endCss, r.short);
            if (t > 0.02 && t < 0.98) {
              const head = evalCubic(p0, p1, p2, p3, t);
              const radius = r.short ? 4.6 + level * 2.4 : 7.5 + level * 4.5;
              rctx.globalAlpha = (pal.light ? 0.56 : r.short ? 0.78 : 0.85) * alphaScale * out;
              rctx.drawImage(stamp, head.x - radius, head.y - radius, radius * 2, radius * 2);
            }
          }

          rctx.fillStyle = endCss;
          for (let k = 0; k < SPARKS; k++) {
            const out = smoothstep(e.sparks[k] ?? 0);
            if (out <= 0.001) continue;
            const u = waySparkAt(e, k);
            const pt = evalCubic(p0, p1, p2, p3, u);
            const edgeFade = Math.sin(u * Math.PI);
            const jitter = r.short ? 1 : (((k * 29) % 11) - 5) * 0.36;
            const perp = Math.sin(nowSec * 3.1 + sparkStart(k, r.phase) * 14) * jitter;
            rctx.globalAlpha = edgeFade * (0.42 + level * 0.36) * alphaScale * out;
            rctx.beginPath();
            rctx.arc(
              pt.x + (r.short ? perp * 0.5 : 0),
              pt.y + (r.short ? 0 : perp),
              1.1 + ((k * 19) % 10) * 0.12,
              0,
              Math.PI * 2,
            );
            rctx.fill();
          }

          const pulse = 0.72 + 0.28 * Math.sin(nowSec * 3.4 + r.phase * 12);
          const flareR = r.short ? 5.2 + level * 2.2 : 8.5 + level * 3.8;
          rctx.globalAlpha = (pal.light ? 0.5 : r.short ? 0.68 : 0.75) * pulse * alphaScale;
          rctx.drawImage(stamp, p3.x - flareR, p3.y - flareR, flareR * 2, flareR * 2);
        }
      } else {
        sc.wayStaticLayerValid = false;
      }

      let easing = false;
      if (visuals) {
        rctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        easing = drawWayOverlay(rctx, visuals, eased, liveMoments, nodes, pal, nowSec, dt).easing;
      }

      sc.rightEasing = easing;
      rctx.globalCompositeOperation = 'source-over';
      rctx.globalAlpha = 1;
      return wayShown.size > 0 || wayVisualsNeedFrames(visuals, liveMoments.length, easing);
    };

    const draw = (nowSec: number, dt: number): boolean => {
      const a = drawLeft(nowSec, dt);
      const b = drawRight(nowSec, dt);
      return a || b;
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
    <>
      <canvas
        ref={leftRef}
        className={className}
        style={{
          left: RIVER_BOX.x,
          top: RIVER_BOX.y,
          width: RIVER_BOX.width,
          height: RIVER_BOX.height,
        }}
      />
      <canvas
        ref={rightRef}
        className={className}
        style={{
          left: WAY_RIVER_BOX.x,
          top: WAY_RIVER_BOX.y,
          width: WAY_RIVER_BOX.width,
          height: WAY_RIVER_BOX.height,
        }}
      />
    </>
  );
});

/* 2. Smooth 60-minute Provider Sparkline Canvas ------------------------------------------------------------------- */

export const SparkCanvas = memo(function SparkCanvas({
  values,
  who,
  live,
  still,
  className,
}: {
  values: readonly number[];
  who: DeskFlowMakerId;
  live: boolean;
  still: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const sliced = values.length > 60 ? values.slice(-60) : values;
  const sig = sliced.join(',');

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !sig) return;
    const nums = sig.split(',').map(Number);
    if (nums.length < 2) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = 396;
    const h = 68;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.clearRect(0, 0, w, h);

    const cs = getComputedStyle(canvas);
    const col = parseRgb(cs.getPropertyValue(`--maker-${who}`));
    const mut = parseRgb(cs.getPropertyValue('--mut'));
    const bright = isLightRgb(parseRgb(cs.getPropertyValue('--bg')))
      ? col
      : parseRgb(cs.getPropertyValue('--on-solid'));
    const useGlow = live && !still && !prefersReducedMotion();

    const max = Math.max(1, ...nums) * 1.12;
    const padY = 8;
    const pts: [number, number][] = nums.map((v, i) => [
      (i / (nums.length - 1)) * (w - 14) + 2,
      h - padY - (Math.max(0, v) / max) * (h - padY * 2),
    ]);

    const first = pts[0];
    const last = pts[pts.length - 1];
    if (!first || !last) return;

    const strokeSmooth = () => {
      ctx.moveTo(first[0], first[1]);
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1] ?? first;
        const curr = pts[i] ?? last;
        ctx.quadraticCurveTo(prev[0], prev[1], (prev[0] + curr[0]) / 2, (prev[1] + curr[1]) / 2);
      }
      ctx.lineTo(last[0], last[1]);
    };

    // Area gradient
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, live ? rgba(col, 0.34) : rgba(mut, 0.14));
    grad.addColorStop(1, rgba(live ? col : mut, 0));
    ctx.beginPath();
    strokeSmooth();
    ctx.lineTo(last[0], h);
    ctx.lineTo(first[0], h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Smooth curve
    ctx.beginPath();
    strokeSmooth();
    ctx.strokeStyle = live ? rgbStr(col) : rgba(mut, 0.55);
    ctx.lineWidth = live ? 2.6 : 1.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Glowing live tip dot (fast radial gradient halo instead of expensive shadowBlur)
    if (live) {
      if (useGlow) {
        const halo = ctx.createRadialGradient(last[0], last[1], 1.5, last[0], last[1], 13);
        halo.addColorStop(0, rgba(col, 0.72));
        halo.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(last[0], last[1], 13, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(last[0], last[1], 4.2, 0, Math.PI * 2);
      ctx.fillStyle = rgbStr(bright);
      ctx.fill();
    }
  }, [sig, who, live, still]);

  return <canvas ref={ref} className={className} />;
});

/* 3. Wide 1-Hour Dual-Trace Server Oscilloscope Canvas ------------------------------------------------------------ */

export const ScopeCanvas = memo(function ScopeCanvas({
  cpu,
  memory,
  still,
  className,
}: {
  cpu: readonly number[];
  memory: readonly number[];
  still: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const cpuSig = cpu.join(',');
  const memSig = memory.join(',');

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cpuArr = cpuSig ? cpuSig.split(',').map(Number) : [];
    const memArr = memSig ? memSig.split(',').map(Number) : [];

    const w = 780;
    const h = 148;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.clearRect(0, 0, w, h);

    const cs = getComputedStyle(canvas);
    const cpuRgb = parseRgb(cs.getPropertyValue('--chart1'));
    const memRgb = parseRgb(cs.getPropertyValue('--chart4'));
    const lineRgb = parseRgb(cs.getPropertyValue('--line2'));
    const light = isLightRgb(parseRgb(cs.getPropertyValue('--bg')));
    const tipRgb = light ? cpuRgb : parseRgb(cs.getPropertyValue('--on-solid'));
    const reduced = still || prefersReducedMotion();

    // Subtle dashed 25 / 50 / 75 % reference grid lines
    ctx.save();
    ctx.strokeStyle = rgba(lineRgb, light ? 0.35 : 0.42);
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 7]);
    for (const frac of [0.25, 0.5, 0.75]) {
      const y = Math.round(h * frac) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();

    const drawTrace = (arr: readonly number[], rgb: Rgb, fill: boolean, dashed: boolean) => {
      if (arr.length < 2) return;
      const pad = 10;
      const pts: [number, number][] = arr.map((v, i) => {
        const clamped = Math.max(0, Math.min(100, v));
        return [(i / (arr.length - 1)) * (w - 16) + 4, h - pad - (clamped / 100) * (h - pad * 2)];
      });
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (!first || !last) return;

      const pathSmooth = () => {
        ctx.moveTo(first[0], first[1]);
        for (let i = 1; i < pts.length; i++) {
          const prev = pts[i - 1] ?? first;
          const curr = pts[i] ?? last;
          ctx.quadraticCurveTo(prev[0], prev[1], (prev[0] + curr[0]) / 2, (prev[1] + curr[1]) / 2);
        }
        ctx.lineTo(last[0], last[1]);
      };

      if (fill) {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, rgba(rgb, light ? 0.22 : 0.34));
        g.addColorStop(1, rgba(rgb, 0));
        ctx.beginPath();
        pathSmooth();
        ctx.lineTo(last[0], h);
        ctx.lineTo(first[0], h);
        ctx.closePath();
        ctx.fillStyle = g;
        ctx.fill();
      }

      ctx.save();
      ctx.beginPath();
      pathSmooth();
      ctx.strokeStyle = rgbStr(rgb);
      ctx.lineWidth = dashed ? 2.2 : 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (dashed) ctx.setLineDash([8, 6]);
      ctx.stroke();
      ctx.restore();

      // Luminous tip dot drawn once per 10 s sample (zero continuous rAF loop)
      if (!dashed) {
        if (!reduced) {
          const halo = ctx.createRadialGradient(last[0], last[1], 1.5, last[0], last[1], 15);
          halo.addColorStop(0, rgba(rgb, 0.78));
          halo.addColorStop(1, rgba(rgb, 0));
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(last[0], last[1], 15, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(last[0], last[1], 4.5, 0, Math.PI * 2);
        ctx.fillStyle = rgbStr(tipRgb);
        ctx.fill();
      }
    };

    drawTrace(memArr, memRgb, false, true);
    drawTrace(cpuArr, cpuRgb, true, false);
  }, [cpuSig, memSig, still]);

  return <canvas ref={ref} className={className} />;
});
