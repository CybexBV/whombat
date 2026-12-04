/**
 * GPU-accelerated HiDPI `<canvas>` renderers for the Software page:
 * - `FlowRiverCanvas`: 60 fps cubic Bézier token streams, glowing comets, drifting spark particles and radial arrival
 *   flares connecting AI models to T3 Code threads, Whombat and the Council Chamber.
 * - `SparkCanvas`: smooth 60-minute area sparkline with live tip dot on each AI model card.
 * - `ScopeCanvas`: wide 1-hour dual-trace CPU/Memory oscilloscope on each server card.
 *
 * Every colour is read at runtime from `@whombat/tokens` CSS custom properties (`--maker-*`, `--chart1`, `--chart4`,
 * `--line`, `--on-solid`, `--bg`), so dark and light themes stay true to the token system with no literal colours.
 * Under `prefers-reduced-motion: reduce` (software rendering on VMs) or `editing` (Settings preview), animation loops
 * do not run and a single crisp static frame is drawn instead.
 */

import { useEffect, useMemo, useRef } from 'react';
import { evalCubic, FLOWS_STAGE, type FlowStream } from './flowsLayout';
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
  bright: Rgb;
  light: boolean;
}

function readPalette(el: HTMLElement): Palette {
  const cs = getComputedStyle(el);
  const bg = parseRgb(cs.getPropertyValue('--bg'));
  const light = isLightRgb(bg);
  return {
    makers: {
      claude: parseRgb(cs.getPropertyValue('--maker-claude')),
      openai: parseRgb(cs.getPropertyValue('--maker-openai')),
      gemini: parseRgb(cs.getPropertyValue('--maker-gemini')),
    },
    bright: light ? parseRgb(cs.getPropertyValue('--ink')) : parseRgb(cs.getPropertyValue('--on-solid')),
    light,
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
  speed: number;
  cometCount: number;
  particles: Particle[];
}

function prepareStreams(streams: readonly FlowStream[]): PreparedStream[] {
  return streams.map((stream, idx) => {
    const speed = 0.36 + stream.intensity * 0.32;
    const rate = stream.rate ?? 40;
    const cometCount = rate > 220 ? 2 : 1;
    const count = Math.round(4 + stream.intensity * 10);
    const particles: Particle[] = Array.from({ length: count }, (_, k) => ({
      phase: (k / count + idx * 0.17 + stream.phase * 0.43) % 1,
      speed: speed * (0.78 + ((k * 37) % 100) / 220),
      radius: 1.2 + ((k * 19) % 10) * 0.14,
      jitter: (((k * 29) % 11) - 5) * 0.42,
    }));
    return { stream, speed, cometCount, particles };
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

/* 1. GPU Flow River Canvas ---------------------------------------------------------------------------------------- */

export function FlowRiverCanvas({
  streams,
  spotlight,
  still,
  className,
}: {
  streams: readonly FlowStream[];
  spotlight: Spotlight;
  /** True while editing or under reduced motion: no 60 fps loop. */
  still: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const prepared = useMemo(() => prepareStreams(streams), [streams]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 2);
    canvas.width = FLOWS_STAGE.width * dpr;
    canvas.height = FLOWS_STAGE.height * dpr;

    const reduced = still || prefersReducedMotion();
    const palette = readPalette(canvas);

    const draw = (nowSec: number) => {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, FLOWS_STAGE.width, FLOWS_STAGE.height);

      const useGpu = !reduced;
      const additive = useGpu && !palette.light;

      for (const item of prepared) {
        const { stream: r, speed, cometCount, particles } = item;
        const col = palette.makers[r.who];
        const colCss = rgbStr(col);
        const dim = streamDimmed(r, spotlight);
        const alphaScale = dim ? 0.12 : 1;

        // 1. Soft wide GPU ambient ribbon glow
        if (useGpu) {
          ctx.save();
          ctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';
          ctx.beginPath();
          ctx.moveTo(r.p0.x, r.p0.y);
          ctx.bezierCurveTo(r.p1.x, r.p1.y, r.p2.x, r.p2.y, r.p3.x, r.p3.y);
          ctx.strokeStyle = colCss;
          ctx.globalAlpha = (palette.light ? 0.08 : 0.1 + r.intensity * 0.11) * alphaScale;
          ctx.lineWidth = 5.5 + r.intensity * 5;
          ctx.lineCap = 'round';
          ctx.stroke();
          ctx.restore();
        }

        // 2. Crisp thin filament guide
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(r.p0.x, r.p0.y);
        ctx.bezierCurveTo(r.p1.x, r.p1.y, r.p2.x, r.p2.y, r.p3.x, r.p3.y);
        ctx.strokeStyle = colCss;
        ctx.globalAlpha = (palette.light ? 0.34 : 0.28 + r.intensity * 0.16) * alphaScale;
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.restore();

        // 3. Traveling comets + drifting particles + arrival flare
        ctx.save();
        ctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';

        for (let c = 0; c < cometCount; c++) {
          const rawT = (nowSec * speed + r.phase + c / cometCount) % 1;
          const t = useGpu ? rawT : (r.phase + c / cometCount + 0.35) % 1;
          const tailLen = 0.15 + r.intensity * 0.09;
          const steps = useGpu ? 15 : 6;
          for (let s = 0; s < steps; s++) {
            const u0 = t - (s / steps) * tailLen;
            const u1 = t - ((s + 1) / steps) * tailLen;
            if (u0 < 0 || u1 > 1) continue;
            const a = evalCubic(r.p0, r.p1, r.p2, r.p3, Math.max(0, u1));
            const b = evalCubic(r.p0, r.p1, r.p2, r.p3, Math.min(1, u0));
            const fade = (1 - s / steps) ** 1.65;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = s < 3 && additive ? rgbStr(palette.bright) : colCss;
            ctx.globalAlpha = fade * (0.76 + r.intensity * 0.22) * alphaScale;
            ctx.lineWidth = (1.7 + r.intensity * 1.7) * (0.45 + 0.55 * fade);
            ctx.lineCap = 'round';
            ctx.stroke();
          }
          if (useGpu && t > 0.01 && t < 0.99) {
            const head = evalCubic(r.p0, r.p1, r.p2, r.p3, t);
            const radius = 8 + r.intensity * 5;
            const g = ctx.createRadialGradient(head.x, head.y, 0.5, head.x, head.y, radius);
            g.addColorStop(0, rgbStr(palette.bright));
            g.addColorStop(0.35, colCss);
            g.addColorStop(1, rgba(col, 0));
            ctx.fillStyle = g;
            ctx.globalAlpha = (palette.light ? 0.6 : 0.85) * alphaScale;
            ctx.beginPath();
            ctx.arc(head.x, head.y, radius, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        if (useGpu) {
          for (const p of particles) {
            const u = (nowSec * p.speed + p.phase) % 1;
            const pt = evalCubic(r.p0, r.p1, r.p2, r.p3, u);
            const edgeFade = Math.sin(u * Math.PI);
            const perp = Math.sin(nowSec * 3.1 + p.phase * 14) * p.jitter;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y + perp, p.radius, 0, Math.PI * 2);
            ctx.fillStyle = colCss;
            ctx.globalAlpha = edgeFade * (0.45 + r.intensity * 0.38) * alphaScale;
            ctx.fill();
          }
        }

        // Arrival flare where stream enters the card's left accent bar
        const pulse = useGpu ? 0.72 + 0.28 * Math.sin(nowSec * 3.4 + r.phase * 12) : 0.75;
        if (useGpu) {
          const flareR = 9 + r.intensity * 4;
          const rg = ctx.createRadialGradient(r.p3.x, r.p3.y, 0.8, r.p3.x, r.p3.y, flareR);
          rg.addColorStop(0, rgbStr(palette.bright));
          rg.addColorStop(0.38, colCss);
          rg.addColorStop(1, rgba(col, 0));
          ctx.fillStyle = rg;
          ctx.globalAlpha = (palette.light ? 0.52 : 0.75) * pulse * alphaScale;
          ctx.beginPath();
          ctx.arc(r.p3.x, r.p3.y, flareR, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = colCss;
          ctx.globalAlpha = 0.85 * alphaScale;
          ctx.beginPath();
          ctx.arc(r.p3.x, r.p3.y, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }
      ctx.restore();
    };

    // Draw an immediate first frame at a lively non-zero phase so first paint and screenshots always show active flows.
    const startMs = performance.now();
    draw(1.24);
    if (reduced || prepared.length === 0) return;

    let raf = 0;
    const tick = (ts: number) => {
      draw(1.24 + (ts - startMs) / 1000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [still, prepared, spotlight]);

  return <canvas ref={ref} className={className} />;
}

/* 2. Smooth 60-minute Provider Sparkline Canvas ------------------------------------------------------------------- */

export function SparkCanvas({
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

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || values.length < 2) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = 396;
    const h = 68;
    canvas.width = w;
    canvas.height = h;
    ctx.clearRect(0, 0, w, h);

    const cs = getComputedStyle(canvas);
    const col = parseRgb(cs.getPropertyValue(`--maker-${who}`));
    const mut = parseRgb(cs.getPropertyValue('--mut'));
    const bright = isLightRgb(parseRgb(cs.getPropertyValue('--bg')))
      ? col
      : parseRgb(cs.getPropertyValue('--on-solid'));
    const useGlow = live && !still && !prefersReducedMotion();

    const max = Math.max(1, ...values) * 1.12;
    const padY = 8;
    const pts: [number, number][] = values.map((v, i) => [
      (i / (values.length - 1)) * (w - 14) + 2,
      h - padY - (Math.max(0, v) / max) * (h - padY * 2),
    ]);

    const strokeSmooth = () => {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (!first || !last) return;
      ctx.moveTo(first[0], first[1]);
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1] ?? first;
        const curr = pts[i] ?? last;
        ctx.quadraticCurveTo(prev[0], prev[1], (prev[0] + curr[0]) / 2, (prev[1] + curr[1]) / 2);
      }
      ctx.lineTo(last[0], last[1]);
    };

    const first = pts[0];
    const last = pts[pts.length - 1];
    if (!first || !last) return;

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

    // Glowing live tip dot
    if (live) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(last[0], last[1], 4.5, 0, Math.PI * 2);
      ctx.fillStyle = rgbStr(bright);
      if (useGlow) {
        ctx.shadowColor = rgbStr(col);
        ctx.shadowBlur = 11;
      }
      ctx.fill();
      ctx.restore();
    }
  }, [values, who, live, still]);

  return <canvas ref={ref} className={className} />;
}

/* 3. Wide 1-Hour Dual-Trace Server Oscilloscope Canvas ------------------------------------------------------------ */

export function ScopeCanvas({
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

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = 780;
    const h = 148;
    canvas.width = w;
    canvas.height = h;

    const cs = getComputedStyle(canvas);
    const cpuRgb = parseRgb(cs.getPropertyValue('--chart1'));
    const memRgb = parseRgb(cs.getPropertyValue('--chart4'));
    const lineRgb = parseRgb(cs.getPropertyValue('--line2'));
    const light = isLightRgb(parseRgb(cs.getPropertyValue('--bg')));
    const tipRgb = light ? cpuRgb : parseRgb(cs.getPropertyValue('--on-solid'));
    const reduced = still || prefersReducedMotion();

    const draw = (phase: number) => {
      ctx.clearRect(0, 0, w, h);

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

        if (!dashed) {
          const pulse = reduced ? 1 : 0.85 + 0.15 * Math.sin(phase * 2.6);
          ctx.save();
          ctx.beginPath();
          ctx.arc(last[0], last[1], 4.6 * pulse, 0, Math.PI * 2);
          ctx.fillStyle = rgbStr(tipRgb);
          if (!reduced) {
            ctx.shadowColor = rgbStr(rgb);
            ctx.shadowBlur = 14;
          }
          ctx.fill();
          ctx.restore();
        }
      };

      drawTrace(memory, memRgb, false, true);
      drawTrace(cpu, cpuRgb, true, false);
    };

    draw(0);
    if (reduced || (cpu.length < 2 && memory.length < 2)) return;

    let raf = 0;
    const startMs = performance.now();
    const tick = (ts: number) => {
      draw((ts - startMs) / 1000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cpu, memory, still]);

  return <canvas ref={ref} className={className} />;
}
