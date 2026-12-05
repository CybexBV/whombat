/**
 * GPU-accelerated HiDPI `<canvas>` renderers for the Software page, tuned for low CPU/GPU/power draw on always-on
 * appliances (including high-refresh panels like 180 Hz displays):
 * - `FlowRiverCanvas`: cropped tightly to `RIVER_BOX` (`136 × 490`, 13.5× fewer pixels than the full stage), capped at
 *   30 fps, pre-baking static Bézier ribbons and maker radial-glow sprite stamps into offscreen canvases so each frame
 *   does minimal drawImage blits with zero per-frame gradient allocations, and pausing when streams are empty or the
 *   document is hidden.
 * - `SparkCanvas`: smooth 60-minute area sparkline drawn once per data change (no animation loop, no `shadowBlur`).
 * - `ScopeCanvas`: wide 1-hour dual-trace CPU/Memory oscilloscope drawn once per data change (no animation loop, no
 *   `shadowBlur`).
 *
 * Every colour is read at runtime from `@whombat/tokens` CSS custom properties (`--maker-*`, `--chart1`, `--chart4`,
 * `--line2`, `--on-solid`, `--bg`), so dark and light themes stay true to the token system with no literal colours.
 */

import { memo, useEffect, useMemo, useRef } from 'react';
import { evalCubic, type FlowStream, RIVER_BOX } from './flowsLayout';
import type { DeskFlowMakerId } from './types';

export type Spotlight =
  | { type: 'maker'; id: DeskFlowMakerId }
  | { type: 'thread'; id: string }
  | { type: 'whombat' }
  | { type: 'council' }
  | null;

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const FALLBACK_RGB: Rgb = { r: 160, g: 150, b: 140 };
/** Cap flow river animation to 30 fps so 120–180 Hz panels don't burn 4–6× excess GPU/power. */
const FRAME_INTERVAL_MS = 1000 / 30;
/** Smooth fade-in and fade-out duration when streams start or stop between 10-second snapshots. */
const FADE_SECONDS = 0.45;
/** Size of each pre-baked radial glow stamp in pixels. */
const STAMP_PX = 48;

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
  makers: Record<DeskFlowMakerId, Rgb>;
  makerCss: Record<DeskFlowMakerId, string>;
  bright: Rgb;
  brightCss: string;
  light: boolean;
  stamps: Record<DeskFlowMakerId, HTMLCanvasElement>;
}

/** Pre-bakes one soft radial glow sprite per maker so animation frames never call `createRadialGradient`. */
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
  const light = isLightRgb(bg);
  const makers: Record<DeskFlowMakerId, Rgb> = {
    claude: parseRgb(cs.getPropertyValue('--maker-claude')),
    openai: parseRgb(cs.getPropertyValue('--maker-openai')),
    gemini: parseRgb(cs.getPropertyValue('--maker-gemini')),
  };
  const bright = light ? parseRgb(cs.getPropertyValue('--ink')) : parseRgb(cs.getPropertyValue('--on-solid'));
  return {
    makers,
    makerCss: {
      claude: rgbStr(makers.claude),
      openai: rgbStr(makers.openai),
      gemini: rgbStr(makers.gemini),
    },
    bright,
    brightCss: rgbStr(bright),
    light,
    stamps: {
      claude: makeGlowStamp(makers.claude, bright),
      openai: makeGlowStamp(makers.openai, bright),
      gemini: makeGlowStamp(makers.gemini, bright),
    },
  };
}

interface Particle {
  phase: number;
  speed: number;
  radius: number;
  jitter: number;
}

interface PreparedStream {
  stream: FlowStream;
  /** Local coordinates inside `RIVER_BOX` (`0..RIVER_BOX.width`, `0..RIVER_BOX.height`). */
  p0: { x: number; y: number };
  p1: { x: number; y: number };
  p2: { x: number; y: number };
  p3: { x: number; y: number };
  speed: number;
  cometCount: number;
  particles: Particle[];
}

function prepareStreams(streams: readonly FlowStream[]): PreparedStream[] {
  const ox = RIVER_BOX.x;
  const oy = RIVER_BOX.y;
  return streams.map((stream, idx) => {
    const speed = 0.36 + stream.intensity * 0.32;
    const rate = stream.rate ?? 40;
    const cometCount = rate > 220 ? 2 : 1;
    const count = Math.round(3 + stream.intensity * 7);
    const particles: Particle[] = Array.from({ length: count }, (_, k) => ({
      phase: (k / count + idx * 0.17 + stream.phase * 0.43) % 1,
      speed: speed * (0.78 + ((k * 37) % 100) / 220),
      radius: 1.2 + ((k * 19) % 10) * 0.13,
      jitter: (((k * 29) % 11) - 5) * 0.4,
    }));
    return {
      stream,
      p0: { x: stream.p0.x - ox, y: stream.p0.y - oy },
      p1: { x: stream.p1.x - ox, y: stream.p1.y - oy },
      p2: { x: stream.p2.x - ox, y: stream.p2.y - oy },
      p3: { x: stream.p3.x - ox, y: stream.p3.y - oy },
      speed,
      cometCount,
      particles,
    };
  });
}

function streamDimmed(stream: FlowStream, spotlight: Spotlight): boolean {
  if (!spotlight) return false;
  if (spotlight.type === 'maker') return stream.who !== spotlight.id;
  if (spotlight.type === 'thread') return stream.at !== `row:${spotlight.id}`;
  if (spotlight.type === 'whombat') return stream.kind !== 'whombat';
  if (spotlight.type === 'council') return stream.kind !== 'council';
  return false;
}

/** Structural key so identical snapshots across 2–10 s polls never rebuild offscreen layers or reset animation phase. */
function streamsSignature(streams: readonly FlowStream[]): string {
  return streams
    .map(
      (s) =>
        `${s.key}:${s.p0.y.toFixed(1)}:${s.p3.y.toFixed(1)}:${s.intensity.toFixed(2)}:${(s.rate ?? -1).toFixed(0)}`,
    )
    .join('|');
}

function spotlightSignature(s: Spotlight): string {
  if (!s) return '';
  return 'id' in s ? `${s.type}:${s.id}` : s.type;
}

interface FadeEntry {
  item: PreparedStream;
  alpha: number;
  target: 0 | 1;
}

/** Draws one stream's ambient glow ribbon and crisp filament guide at the given opacity multiplier. */
function drawRibbon(
  ctx: CanvasRenderingContext2D,
  item: PreparedStream,
  spotlight: Spotlight,
  palette: Palette,
  useGpu: boolean,
  fade: number,
) {
  const { stream: r, p0, p1, p2, p3 } = item;
  const colCss = palette.makerCss[r.who];
  const alphaScale = (streamDimmed(r, spotlight) ? 0.12 : 1) * fade;
  const additive = useGpu && !palette.light;

  if (useGpu) {
    ctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    ctx.strokeStyle = colCss;
    ctx.globalAlpha = (palette.light ? 0.08 : 0.1 + r.intensity * 0.11) * alphaScale;
    ctx.lineWidth = 5.5 + r.intensity * 5;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
  ctx.strokeStyle = colCss;
  ctx.globalAlpha = (palette.light ? 0.34 : 0.28 + r.intensity * 0.16) * alphaScale;
  ctx.lineWidth = 1.25;
  ctx.lineCap = 'round';
  ctx.stroke();
}

/** Pre-bakes the static ambient ribbon glow + crisp filament guide curves onto an offscreen canvas. */
function bakeStaticLayer(
  prepared: readonly PreparedStream[],
  spotlight: Spotlight,
  palette: Palette,
  dpr: number,
  useGpu: boolean,
): HTMLCanvasElement {
  const layer = document.createElement('canvas');
  layer.width = RIVER_BOX.width * dpr;
  layer.height = RIVER_BOX.height * dpr;
  const ctx = layer.getContext('2d');
  if (!ctx || prepared.length === 0) return layer;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const item of prepared) drawRibbon(ctx, item, spotlight, palette, useGpu, 1);
  return layer;
}

/* 1. GPU Flow River Canvas ---------------------------------------------------------------------------------------- */

export const FlowRiverCanvas = memo(function FlowRiverCanvas({
  streams,
  spotlight,
  still,
  className,
}: {
  streams: readonly FlowStream[];
  spotlight: Spotlight;
  /** True while editing or under reduced motion: no animation loop. */
  still: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const prepared = useMemo(() => prepareStreams(streams), [streams]);
  const streamKey = useMemo(() => streamsSignature(streams), [streams]);
  const spotKey = spotlightSignature(spotlight);

  // Keep latest scene data and fade state in refs so stream updates never tear down the canvas or jump comet phase.
  const sceneRef = useRef<{
    mounted: boolean;
    streamKey: string;
    spotKey: string;
    fades: Map<string, FadeEntry>;
    spotlight: Spotlight;
    staticLayer: HTMLCanvasElement | null;
    palette: Palette | null;
    ensureLoop: (() => void) | null;
  }>({
    mounted: false,
    streamKey: '',
    spotKey: '',
    fades: new Map(),
    spotlight: null,
    staticLayer: null,
    palette: null,
    ensureLoop: null,
  });

  // Sync refs, smooth fade targets, and pre-baked static layer whenever streams or spotlight actually change.
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const sc = sceneRef.current;
    const reduced = still || prefersReducedMotion();
    if (!sc.palette) sc.palette = readPalette(canvas);
    if (sc.mounted && sc.streamKey === streamKey && sc.spotKey === spotKey) return;

    const firstMount = !sc.mounted;
    const spotChanged = sc.spotKey !== spotKey;
    sc.mounted = true;
    sc.streamKey = streamKey;
    sc.spotKey = spotKey;
    sc.spotlight = spotlight;

    if (firstMount || reduced) {
      sc.fades.clear();
      for (const item of prepared) sc.fades.set(item.stream.key, { item, alpha: 1, target: 1 });
      sc.staticLayer = bakeStaticLayer(prepared, spotlight, sc.palette, 2, !reduced);
    } else {
      for (const entry of sc.fades.values()) entry.target = 0;
      let anyTransition = false;
      for (const item of prepared) {
        const existing = sc.fades.get(item.stream.key);
        if (existing) {
          existing.item = item;
          existing.target = 1;
          if (existing.alpha < 0.999) anyTransition = true;
        } else {
          sc.fades.set(item.stream.key, { item, alpha: 0, target: 1 });
          anyTransition = true;
        }
      }
      for (const entry of sc.fades.values()) {
        if (entry.target === 0) anyTransition = true;
      }
      if (anyTransition) {
        sc.staticLayer = null;
      } else if (spotChanged || !sc.staticLayer) {
        sc.staticLayer = bakeStaticLayer(prepared, spotlight, sc.palette, 2, true);
      }
      if (sc.fades.size > 0) sc.ensureLoop?.();
    }

    if (!reduced && sc.fades.size > 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const targetW = RIVER_BOX.width * 2;
    const targetH = RIVER_BOX.height * 2;
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, targetW, targetH);
    if (sc.staticLayer) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(sc.staticLayer, 0, 0);
    }
    if (prepared.length === 0) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.lineCap = 'round';
    for (const item of prepared) {
      const { stream: r, p0, p1, p2, p3, cometCount } = item;
      const colCss = sc.palette.makerCss[r.who];
      const alphaScale = streamDimmed(r, spotlight) ? 0.12 : 1;
      for (let c = 0; c < cometCount; c++) {
        const t = (r.phase + c / cometCount + 0.35) % 1;
        const tailLen = 0.15 + r.intensity * 0.09;
        for (let s = 0; s < 4; s++) {
          const u0 = t - (s / 4) * tailLen;
          const u1 = t - ((s + 1) / 4) * tailLen;
          if (u0 < 0 || u1 > 1) continue;
          const a = evalCubic(p0, p1, p2, p3, Math.max(0, u1));
          const b = evalCubic(p0, p1, p2, p3, Math.min(1, u0));
          const fade = (1 - s / 4) ** 1.65;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = colCss;
          ctx.globalAlpha = fade * (0.78 + r.intensity * 0.2) * alphaScale;
          ctx.lineWidth = (1.8 + r.intensity * 1.7) * (0.45 + 0.55 * fade);
          ctx.stroke();
        }
      }
      ctx.fillStyle = colCss;
      ctx.globalAlpha = 0.85 * alphaScale;
      ctx.beginPath();
      ctx.arc(p3.x, p3.y, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }, [prepared, spotlight, still, streamKey, spotKey]);

  // Persistent animation loop: runs at 30 fps while streams are active or fading out, and auto-stops when quiet.
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = 2;
    const targetW = RIVER_BOX.width * dpr;
    const targetH = RIVER_BOX.height * dpr;
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const reduced = still || prefersReducedMotion();
    const palette = readPalette(canvas);
    const sc = sceneRef.current;
    sc.palette = palette;
    const initialItems = [...sc.fades.values()].filter((e) => e.target === 1).map((e) => e.item);
    sc.staticLayer = bakeStaticLayer(initialItems, sc.spotlight, palette, dpr, !reduced);

    const draw = (nowSec: number, dtSec: number): boolean => {
      const { fades, spotlight: spot, palette: pal } = sc;
      if (!pal) return false;
      const useGpu = !reduced;
      const additive = useGpu && !pal.light;

      let transitioning = false;
      if (useGpu && dtSec > 0) {
        const step = dtSec / FADE_SECONDS;
        for (const [key, entry] of fades) {
          if (entry.target === 1 && entry.alpha < 1) {
            entry.alpha = Math.min(1, entry.alpha + step);
            if (entry.alpha < 0.999) transitioning = true;
          } else if (entry.target === 0) {
            entry.alpha = Math.max(0, entry.alpha - step);
            if (entry.alpha <= 0.005) fades.delete(key);
            else transitioning = true;
          }
        }
      } else {
        for (const entry of fades.values()) {
          if (entry.alpha < 0.999 || entry.target === 0) {
            transitioning = true;
            break;
          }
        }
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, targetW, targetH);
      if (fades.size === 0) {
        sc.staticLayer = null;
        return false;
      }

      if (!transitioning) {
        if (!sc.staticLayer) {
          const settled = [...fades.values()].map((e) => e.item);
          sc.staticLayer = bakeStaticLayer(settled, spot, pal, dpr, useGpu);
        }
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.drawImage(sc.staticLayer, 0, 0);
      } else {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        for (const entry of fades.values()) {
          drawRibbon(ctx, entry.item, spot, pal, useGpu, smoothstep(entry.alpha));
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';
      ctx.lineCap = 'round';

      for (const entry of fades.values()) {
        const { item, alpha } = entry;
        const { stream: r, p0, p1, p2, p3, speed, cometCount, particles } = item;
        const colCss = pal.makerCss[r.who];
        const stamp = pal.stamps[r.who];
        const alphaScale = (streamDimmed(r, spot) ? 0.12 : 1) * smoothstep(alpha);

        // 1. Traveling comets (6 smooth segments + pre-baked radial head stamp)
        for (let c = 0; c < cometCount; c++) {
          const rawT = (nowSec * speed + r.phase + c / cometCount) % 1;
          const t = useGpu ? rawT : (r.phase + c / cometCount + 0.35) % 1;
          const tailLen = 0.15 + r.intensity * 0.09;
          const steps = useGpu ? 6 : 4;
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
            ctx.strokeStyle = s === 0 && additive ? pal.brightCss : colCss;
            ctx.globalAlpha = fade * (0.78 + r.intensity * 0.2) * alphaScale;
            ctx.lineWidth = (1.8 + r.intensity * 1.7) * (0.45 + 0.55 * fade);
            ctx.stroke();
          }
          if (useGpu && t > 0.01 && t < 0.99) {
            const head = evalCubic(p0, p1, p2, p3, t);
            const radius = 8 + r.intensity * 5;
            ctx.globalAlpha = (pal.light ? 0.6 : 0.85) * alphaScale;
            ctx.drawImage(stamp, head.x - radius, head.y - radius, radius * 2, radius * 2);
          }
        }

        // 2. Drifting spark particles
        if (useGpu) {
          ctx.fillStyle = colCss;
          for (const p of particles) {
            const u = (nowSec * p.speed + p.phase) % 1;
            const pt = evalCubic(p0, p1, p2, p3, u);
            const edgeFade = Math.sin(u * Math.PI);
            const perp = Math.sin(nowSec * 3.1 + p.phase * 14) * p.jitter;
            ctx.globalAlpha = edgeFade * (0.45 + r.intensity * 0.38) * alphaScale;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y + perp, p.radius, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // 3. Arrival flare where stream enters the card's left accent bar
        const pulse = useGpu ? 0.72 + 0.28 * Math.sin(nowSec * 3.4 + r.phase * 12) : 0.75;
        if (useGpu) {
          const flareR = 9 + r.intensity * 4;
          ctx.globalAlpha = (pal.light ? 0.52 : 0.75) * pulse * alphaScale;
          ctx.drawImage(stamp, p3.x - flareR, p3.y - flareR, flareR * 2, flareR * 2);
        } else {
          ctx.fillStyle = colCss;
          ctx.globalAlpha = 0.85 * alphaScale;
          ctx.beginPath();
          ctx.arc(p3.x, p3.y, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      return true;
    };

    // Immediate first frame at a lively non-zero phase so first paint and screenshots always show active flows.
    const startMs = performance.now();
    let lastMs = startMs;
    draw(1.24, 0);
    if (reduced) {
      sc.ensureLoop = null;
      return;
    }

    // Drive at 30 fps with setInterval rather than requestAnimationFrame so high-refresh displays (120–180 Hz) don't
    // wake Chromium's BeginMainFrame and Wayland compositor 4–6× faster than needed.
    let timer = 0;
    const stop = () => {
      if (!timer) return;
      window.clearInterval(timer);
      timer = 0;
    };
    const start = () => {
      if (timer || document.hidden || sc.fades.size === 0) return;
      lastMs = performance.now();
      timer = window.setInterval(() => {
        if (document.hidden) return;
        const nowMs = performance.now();
        const dtSec = Math.min(0.1, Math.max(0, (nowMs - lastMs) / 1000));
        lastMs = nowMs;
        if (!draw(1.24 + (nowMs - startMs) / 1000, dtSec)) stop();
      }, FRAME_INTERVAL_MS);
    };
    sc.ensureLoop = start;
    const onVis = () => {
      if (document.hidden) stop();
      else if (sc.fades.size > 0) {
        lastMs = performance.now();
        draw(1.24 + (lastMs - startMs) / 1000, 0);
        start();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    start();
    return () => {
      sc.ensureLoop = null;
      document.removeEventListener('visibilitychange', onVis);
      stop();
    };
  }, [still]);

  return (
    <canvas
      ref={ref}
      className={className}
      style={{
        left: RIVER_BOX.x,
        top: RIVER_BOX.y,
        width: RIVER_BOX.width,
        height: RIVER_BOX.height,
      }}
    />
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
