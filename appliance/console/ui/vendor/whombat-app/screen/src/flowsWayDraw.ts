/**
 * Right-column canvas drawing for the Software page (`FlowsCanvas.tsx`): sleek 3-stop transit rails with check-part
 * ticks and scanning comets, maker-coloured cargo beads on the Release bar, smooth app progress bars, and one-off
 * celebration moments (rings, row sweeps, bead drops along the vertical conduit, and Beta / phone-app landing glows).
 *
 * Uses exact shared stage coordinates from `flowsLayout.ts` (zero per-frame DOM reads) and pre-baked radial glow
 * stamps (zero `shadowBlur` or per-frame radial gradients).
 */
import {
  dashPhase,
  evalCubic,
  type Point,
  type StageRect,
  UPPER_Y,
  WAY_BETA_BOX,
  WAY_BETA_DOT,
  WAY_CHANGES_H,
  WAY_RELEASE_BAR,
  WAY_RELEASE_BOX,
  WAY_RELEASE_CONDUIT_X,
  WAY_RIVER_BOX,
  wayAppBar,
  wayAppBox,
  wayRailBox,
  wayRowBox,
} from './flowsLayout';
import { easeProgress, type LiveMoment, type WayBeadTone } from './flowsMoments';
import type { DeskFlowChange, DeskFlowMakerId } from './types';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface WayDrawPalette {
  makers: Record<DeskFlowMakerId, Rgb>;
  way: Record<'ok' | 'warn', Rgb>;
  bad: Rgb;
  brand: Rgb;
  ink: Rgb;
  surface: Rgb;
  bright: Rgb;
  light: boolean;
  stamps: Record<DeskFlowMakerId, HTMLCanvasElement>;
  wayStamps: Record<'ok' | 'warn', HTMLCanvasElement>;
  brandStamp: HTMLCanvasElement;
}

export interface WayRailItem {
  id: string;
  index: number;
  stop: DeskFlowChange['stop'];
  state: DeskFlowChange['state'];
  done?: number | undefined;
  of?: number | undefined;
  /** Optional known progress (0–100) for a running stop without discrete parts (e.g. a candidate release). */
  pct?: number | undefined;
  who: WayBeadTone;
}

export interface WayVisuals {
  quiet: boolean;
  rails: readonly WayRailItem[];
  release: {
    tone: 'idle' | 'live' | 'wait' | 'done' | 'bad';
    pct: number | undefined;
    running: boolean;
    cargo: readonly WayBeadTone[];
  };
  apps: readonly {
    platform: 'android' | 'ios';
    tone: 'idle' | 'live' | 'wait' | 'done' | 'bad';
    pct: number;
    running: boolean;
  }[];
}

const STOP_AT: Record<DeskFlowChange['stop'], number> = { check: 0, join: 1, release: 2, out: 3 };
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const easeOut = (x: number) => 1 - (1 - clamp(x)) ** 3;
const rgba = (c: Rgb, a: number) => `rgba(${c.r}, ${c.g}, ${c.b}, ${clamp(a).toFixed(3)})`;
export const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => {
  const u = clamp(t);
  return {
    r: Math.round(a.r + (b.r - a.r) * u),
    g: Math.round(a.g + (b.g - a.g) * u),
    b: Math.round(a.b + (b.b - a.b) * u),
  };
};

const lx = (x: number) => x - WAY_RIVER_BOX.x;
const ly = (y: number) => y - WAY_RIVER_BOX.y;
const localRect = (r: StageRect): StageRect => ({ x: lx(r.x), y: ly(r.y), w: r.w, h: r.h });

function beadRgb(who: WayBeadTone, pal: WayDrawPalette): Rgb {
  return who === 'brand' ? pal.brand : pal.makers[who];
}

function beadStamp(who: WayBeadTone, pal: WayDrawPalette): HTMLCanvasElement {
  return who === 'brand' ? pal.brandStamp : pal.stamps[who];
}

function drawStamp(
  ctx: CanvasRenderingContext2D,
  stamp: HTMLCanvasElement,
  x: number,
  y: number,
  radius: number,
  alpha: number,
) {
  if (alpha <= 0.005) return;
  ctx.globalAlpha = clamp(alpha);
  ctx.drawImage(stamp, x - radius, y - radius, radius * 2, radius * 2);
}

function drawLine(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  col: Rgb,
  alpha: number,
  width: number,
) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.strokeStyle = rgba(col, alpha);
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
}

function drawDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, col: Rgb, alpha: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = rgba(col, alpha);
  ctx.fill();
}

function drawHollow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, col: Rgb, alpha: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = rgba(col, alpha);
  ctx.lineWidth = 1.25;
  ctx.stroke();
}

function drawCometLine(
  ctx: CanvasRenderingContext2D,
  path: (u: number) => Point,
  t: number,
  tail: number,
  width: number,
  col: Rgb,
  stamp: HTMLCanvasElement,
  pal: WayDrawPalette,
  alpha: number,
  headRadius = 6,
) {
  const steps = 7;
  ctx.lineCap = 'round';
  const headCol = pal.light ? col : pal.bright;
  for (let s = 0; s < steps; s++) {
    const u0 = t - (s / steps) * tail;
    const u1 = t - ((s + 1) / steps) * tail;
    if (u0 <= 0) break;
    const a = path(clamp(u1));
    const b = path(clamp(u0));
    const fade = (1 - s / steps) ** 1.6;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = s === 0 ? rgba(headCol, alpha) : rgba(col, fade * alpha);
    ctx.lineWidth = width * (0.45 + 0.55 * fade);
    ctx.stroke();
  }
  if (t > 0.01 && t < 0.995) {
    const pt = path(t);
    drawStamp(ctx, stamp, pt.x, pt.y, headRadius, (pal.light ? 0.62 : 0.9) * alpha);
    ctx.globalAlpha = 1;
  }
}

function drawRing(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  col: Rgb,
  age: number,
  dur: number,
  r0: number,
  r1: number,
  width: number,
  alphaScale: number,
) {
  const u = age / dur;
  if (u < 0 || u > 1) return;
  ctx.beginPath();
  ctx.arc(x, y, r0 + (r1 - r0) * easeOut(u), 0, Math.PI * 2);
  ctx.strokeStyle = rgba(col, (1 - u) * 0.9 * alphaScale);
  ctx.lineWidth = width * (1 - u * 0.5);
  ctx.stroke();
}

/** Crisp double-stroke border glow (no expensive `shadowBlur`). */
function drawBorderGlow(
  ctx: CanvasRenderingContext2D,
  rect: StageRect,
  col: Rgb,
  alpha: number,
  radius = 10,
) {
  if (alpha <= 0.01) return;
  const r = localRect(rect);
  ctx.beginPath();
  ctx.roundRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, radius);
  ctx.strokeStyle = rgba(col, alpha * 0.24);
  ctx.lineWidth = 4.5;
  ctx.stroke();
  ctx.strokeStyle = rgba(col, alpha * 0.85);
  ctx.lineWidth = 1.4;
  ctx.stroke();
}

function drawSweep(
  ctx: CanvasRenderingContext2D,
  rect: StageRect,
  col: Rgb,
  age: number,
  dur: number,
  alphaScale: number,
) {
  const u = age / dur;
  if (u < 0 || u > 1) return;
  const r = localRect(rect);
  const band = 90;
  const x = r.x - band + easeOut(u) * (r.w + band);
  const g = ctx.createLinearGradient(x, 0, x + band, 0);
  g.addColorStop(0, rgba(col, 0));
  g.addColorStop(0.6, rgba(col, 0.16 * (1 - u * 0.5) * alphaScale));
  g.addColorStop(1, rgba(col, 0));
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, 6);
  ctx.clip();
  ctx.fillStyle = g;
  ctx.fillRect(x, r.y, band, r.h);
  ctx.restore();
}

function drawBead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  who: WayBeadTone,
  pal: WayDrawPalette,
  alpha: number,
) {
  const col = beadRgb(who, pal);
  const stamp = beadStamp(who, pal);
  const prevOp = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'source-over';
  drawDot(ctx, x, y, 4.7, pal.surface, 0.92 * alpha);
  ctx.globalCompositeOperation = pal.light ? 'source-over' : 'lighter';
  drawStamp(ctx, stamp, x, y, 8, (pal.light ? 0.5 : 0.78) * alpha);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  drawDot(ctx, x, y, 3.2, col, alpha);
  drawDot(ctx, x, y, 1.15, pal.light ? pal.surface : pal.bright, 0.78 * alpha);
  ctx.globalCompositeOperation = prevOp;
}

/** Draws a slim glowing progress bar with smooth sheen and tip bloom, returning the tip point in local coords. */
function drawGlowBar(
  ctx: CanvasRenderingContext2D,
  rect: StageRect,
  pct: number,
  col: Rgb,
  stamp: HTMLCanvasElement,
  pal: WayDrawPalette,
  running: boolean,
  nowSec: number,
  phase: number,
  alphaScale: number,
): Point {
  const r = localRect(rect);
  const y = r.y + r.h / 2;
  const h = Math.max(3, r.h);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = rgba(pal.ink, (pal.light ? 0.1 : 0.09) * alphaScale);
  ctx.beginPath();
  ctx.roundRect(r.x, y - h / 2, r.w, h, h / 2);
  ctx.fill();

  const fw = (r.w * clamp(pct, 0, 100)) / 100;
  const tip = { x: r.x + fw, y };
  if (fw < 1) return tip;

  ctx.globalCompositeOperation = pal.light ? 'source-over' : 'lighter';
  const g = ctx.createLinearGradient(r.x, 0, r.x + fw, 0);
  g.addColorStop(0, rgba(col, (running ? 0.48 : 0.42) * alphaScale));
  g.addColorStop(1, rgba(col, (running ? 0.95 : 0.56) * alphaScale));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(r.x, y - h / 2, fw, h, h / 2);
  ctx.fill();

  if (running) {
    const band = 44;
    const sx = r.x - band + ((nowSec / 2.4 + phase) % 1) * (fw + band);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(r.x, y - h / 2, fw, h, h / 2);
    ctx.clip();
    const sg = ctx.createLinearGradient(sx, 0, sx + band, 0);
    const sheenCol = pal.light ? pal.surface : pal.bright;
    sg.addColorStop(0, rgba(sheenCol, 0));
    sg.addColorStop(0.5, rgba(sheenCol, (pal.light ? 0.42 : 0.52) * alphaScale));
    sg.addColorStop(1, rgba(sheenCol, 0));
    ctx.fillStyle = sg;
    ctx.fillRect(sx, y - h, band, h * 2);
    ctx.restore();

    drawStamp(
      ctx,
      stamp,
      tip.x,
      tip.y,
      8 + Math.sin(nowSec * 3 + phase * 9) * 1.4,
      (pal.light ? 0.56 : 0.85) * alphaScale,
    );
    ctx.globalAlpha = 1;
  }
  return tip;
}

/** Whether the right-side visuals (rails, cargo beads, bars, moments) need ongoing animation frames. */
export function wayVisualsNeedFrames(
  visuals: WayVisuals | null,
  liveMomentsCount: number,
  easingActive: boolean,
): boolean {
  if (liveMomentsCount > 0 || easingActive) return true;
  if (!visuals) return false;
  if (
    visuals.rails.some(
      (r) => r.stop !== 'out' && (r.state === 'running' || r.state === 'fixing' || r.state === 'waiting'),
    )
  )
    return true;
  if (visuals.release.running || visuals.release.cargo.length > 0) return true;
  if (visuals.apps.some((a) => a.running)) return true;
  return false;
}

/**
 * Draws the right-hand transit rails, Release bar with maker-coloured cargo beads, Android/iPhone progress bars, and
 * active one-off transition moments into the shared `WAY_RIVER_BOX` canvas. Returns whether any bar is still easing.
 */
export function drawWayOverlay(
  ctx: CanvasRenderingContext2D,
  visuals: WayVisuals,
  eased: Map<string, number>,
  liveMoments: readonly LiveMoment[],
  activeNodes: ReadonlySet<string> | null,
  pal: WayDrawPalette,
  nowSec: number,
  dt: number,
): { easing: boolean } {
  let easing = false;
  const additive = !pal.light;
  const op = additive ? 'lighter' : 'source-over';

  // 1. Slim 3-stop transit rails for each visible change row.
  ctx.globalCompositeOperation = op;
  for (const rail of visuals.rails) {
    const r = localRect(wayRailBox(rail.index, visuals.quiet));
    const y = r.y + r.h / 2;
    const dim = activeNodes !== null && !activeNodes.has(`change:${rail.id}`);
    const alphaScale = (rail.stop === 'out' ? 0.78 : 1) * (dim ? 0.28 : 1);
    const stopIdx = STOP_AT[rail.stop];
    const ph = dashPhase(rail.id);

    for (let i = 0; i < 3; i++) {
      const a = r.x + (i * r.w) / 3 + (i ? 5 : 0);
      const b = r.x + ((i + 1) * r.w) / 3 - 5;
      const L = b - a;
      ctx.globalCompositeOperation = 'source-over';
      drawLine(ctx, a, y, b, y, pal.ink, (pal.light ? 0.18 : 0.14) * alphaScale, 1.1);
      ctx.globalCompositeOperation = op;

      if (i < stopIdx) {
        drawLine(ctx, a, y, b, y, pal.way.ok, 0.58 * alphaScale, 2);
        drawDot(ctx, b, y, 2.7, pal.way.ok, 0.95 * alphaScale);
        continue;
      }
      if (i > stopIdx) {
        ctx.globalCompositeOperation = 'source-over';
        drawHollow(ctx, b, y, 2.4, pal.ink, (pal.light ? 0.36 : 0.28) * alphaScale);
        ctx.globalCompositeOperation = op;
        continue;
      }

      // Active stop.
      const fixing = rail.state === 'fixing';
      const waiting = rail.state === 'waiting' || (rail.stop === 'release' && rail.state !== 'running');
      const toneKey: 'ok' | 'warn' = fixing || waiting ? 'warn' : 'ok';
      const toneCol = pal.way[toneKey];
      const parts = rail.of && rail.of >= 2 && rail.of <= 8 && (i === 0 || i === 1) ? rail.of : 0;

      if (parts > 1) {
        ctx.globalCompositeOperation = 'source-over';
        for (let k = 1; k < parts; k++) {
          const tx = a + (k * L) / parts;
          drawLine(ctx, tx, y - 3, tx, y + 3, pal.ink, (pal.light ? 0.36 : 0.32) * alphaScale, 1);
        }
        ctx.globalCompositeOperation = op;
      }

      const doneFrac = parts ? clamp((rail.done ?? 0) / parts) : 0;
      if (doneFrac > 0) {
        drawLine(ctx, a, y, a + doneFrac * L, y, pal.way.ok, 0.86 * alphaScale, 2);
        drawStamp(ctx, pal.wayStamps.ok, a + doneFrac * L, y, 4.5, 0.38 * alphaScale);
        ctx.globalAlpha = 1;
      }

      if (waiting) {
        ctx.setLineDash([3, 4]);
        drawLine(ctx, a, y, b, y, pal.way.warn, 0.52 * alphaScale, 1.25);
        ctx.setLineDash([]);
        const breath = 0.52 + 0.22 * Math.sin(nowSec * 1.8 + ph * 6);
        drawStamp(
          ctx,
          pal.wayStamps.warn,
          a,
          y,
          5.5 + Math.sin(nowSec * 1.8 + ph * 6) * 1.3,
          breath * alphaScale,
        );
        ctx.globalAlpha = 1;
      } else if (parts) {
        const pa = a + doneFrac * L;
        const pb = Math.min(b, pa + L / parts);
        const breathe = 0.5 + 0.5 * Math.sin(nowSec * 2.4 + ph * 6);
        drawLine(ctx, pa, y, pb, y, toneCol, (0.26 + 0.22 * breathe) * alphaScale, 2);
        if (fixing) {
          const u = (nowSec / 1.8 + ph) % 1;
          drawCometLine(
            ctx,
            (v) => ({ x: pb - v * (pb - r.x), y }),
            u,
            0.45,
            2.2,
            pal.way.warn,
            pal.wayStamps.warn,
            pal,
            alphaScale,
            6,
          );
          drawStamp(ctx, pal.wayStamps.warn, (pa + pb) / 2, y, 8, (0.3 + 0.2 * breathe) * alphaScale);
          ctx.globalAlpha = 1;
        } else {
          const u = (nowSec / 1.3 + ph) % 1;
          drawCometLine(
            ctx,
            (v) => ({ x: pa + v * (pb - pa), y }),
            u,
            0.52,
            2.2,
            pal.way.ok,
            pal.wayStamps.ok,
            pal,
            alphaScale,
            6,
          );
        }
      } else if (rail.state === 'running' || fixing) {
        const u = (nowSec / 1.8 + ph) % 1;
        if (!fixing && rail.pct !== undefined) {
          const fw = L * clamp(rail.pct / 100);
          if (fw > 1) {
            drawLine(ctx, a, y, a + fw, y, pal.way.ok, 0.85 * alphaScale, 2);
            drawCometLine(
              ctx,
              (v) => ({ x: a + v * fw, y }),
              u,
              0.35,
              2.2,
              pal.way.ok,
              pal.wayStamps.ok,
              pal,
              alphaScale,
              5,
            );
            drawStamp(ctx, pal.wayStamps.ok, a + fw, y, 5.5, (pal.light ? 0.45 : 0.72) * alphaScale);
            ctx.globalAlpha = 1;
          } else {
            drawCometLine(
              ctx,
              (v) => ({ x: a + v * L, y }),
              u,
              0.4,
              2.2,
              pal.way.ok,
              pal.wayStamps.ok,
              pal,
              alphaScale,
              6,
            );
          }
        } else {
          drawLine(ctx, a, y, b, y, toneCol, 0.24 * alphaScale, 2);
          if (fixing) {
            drawCometLine(
              ctx,
              (v) => ({ x: b - v * (b - r.x), y }),
              u,
              0.42,
              2.2,
              pal.way.warn,
              pal.wayStamps.warn,
              pal,
              alphaScale,
              6,
            );
          } else {
            drawCometLine(
              ctx,
              (v) => ({ x: a + v * L, y }),
              u,
              0.4,
              2.2,
              pal.way.ok,
              pal.wayStamps.ok,
              pal,
              alphaScale,
              6,
            );
          }
        }
      } else {
        drawLine(ctx, a, y, b, y, toneCol, 0.55 * alphaScale, 2);
      }

      drawHollow(ctx, b, y, 2.7, toneCol, (0.55 + 0.25 * Math.sin(nowSec * 2.2 + ph * 6)) * alphaScale);
    }
  }

  // 2. Release bar + maker-coloured cargo beads.
  const rel = visuals.release;
  const showRelBar = rel.pct !== undefined || rel.running || rel.cargo.length > 0;
  if (showRelBar) {
    const dim = activeNodes !== null && !activeNodes.has('release');
    const alphaScale = dim ? 0.28 : 1;
    const targetPct = rel.pct ?? (rel.running ? 38 : 0);
    const curPct = easeProgress(eased.get('release'), targetPct, dt, 1.8);
    if (Math.abs(curPct - targetPct) > 0.15) easing = true;
    eased.set('release', curPct);

    const barCol = rel.tone === 'bad' ? pal.bad : rel.tone === 'wait' ? pal.way.warn : pal.way.ok;
    const barStamp = rel.tone === 'wait' ? pal.wayStamps.warn : pal.wayStamps.ok;
    const tip = drawGlowBar(
      ctx,
      WAY_RELEASE_BAR,
      curPct,
      barCol,
      barStamp,
      pal,
      rel.running,
      nowSec,
      0.3,
      alphaScale,
    );

    const rBar = localRect(WAY_RELEASE_BAR);
    const by = rBar.y + rBar.h / 2;
    const beads = rel.cargo.slice(0, 4);
    beads.forEach((who, i) => {
      const bx = rel.running ? Math.max(rBar.x + 6, tip.x - 16 - i * 11) : rBar.x + 7 + i * 11;
      const bAlpha = (rel.running ? 1 : 0.65 + 0.35 * Math.sin(nowSec * 1.8 + i * 1.1)) * alphaScale;
      drawBead(ctx, bx, by, who, pal, bAlpha);
    });
  }

  // 3. Phone app bars (Android & iPhone).
  for (const app of visuals.apps) {
    const dim = activeNodes !== null && !activeNodes.has(`app:${app.platform}`);
    const alphaScale = dim ? 0.28 : 1;
    const key = `app:${app.platform}`;
    const curPct = easeProgress(eased.get(key), app.pct, dt, 1.8);
    if (Math.abs(curPct - app.pct) > 0.15) easing = true;
    eased.set(key, curPct);

    const col = app.tone === 'bad' ? pal.bad : app.tone === 'wait' ? pal.way.warn : pal.way.ok;
    const stamp = app.tone === 'wait' ? pal.wayStamps.warn : pal.wayStamps.ok;
    drawGlowBar(
      ctx,
      wayAppBar(app.platform),
      curPct,
      col,
      stamp,
      pal,
      app.running,
      nowSec,
      app.platform === 'ios' ? 0.6 : 0.1,
      alphaScale,
    );
  }

  // 4. One-off transition moments (rings, sweeps, conduit bead drop, Beta & app landing glows).
  const railById = new Map(visuals.rails.map((r) => [r.id, r]));
  ctx.globalCompositeOperation = op;
  for (const item of liveMoments) {
    const { moment: m, age } = item;
    if (m.kind === 'part' || m.kind === 'pass' || m.kind === 'turn') {
      const rail = railById.get(m.id);
      if (!rail) continue;
      const alphaScale = activeNodes !== null && !activeNodes.has(`change:${m.id}`) ? 0.28 : 1;
      const rowRect = wayRowBox(rail.index, visuals.quiet);
      const railRect = localRect(wayRailBox(rail.index, visuals.quiet));
      const y = railRect.y + railRect.h / 2;

      if (m.kind === 'part') {
        const L = railRect.w / 3 - 5;
        const px = railRect.x + ((m.part + 1) * L) / Math.max(1, m.of);
        drawRing(ctx, px, y, pal.way.ok, age, 0.8, 2, 12, 1.5, alphaScale);
        drawStamp(ctx, pal.wayStamps.ok, px, y, 9, (1 - age / 0.8) * 0.85 * alphaScale);
        ctx.globalAlpha = 1;
      } else if (m.kind === 'pass') {
        const a2 = age - 0.2;
        if (a2 < 0) continue;
        const px = railRect.x + ((m.stop + 1) * railRect.w) / 3 - 5;
        drawRing(ctx, px, y, pal.way.ok, a2, 1.05, 3, 24, 2, alphaScale);
        drawRing(ctx, px, y, pal.way.ok, a2 - 0.16, 1.05, 3, 16, 1.25, alphaScale);
        drawStamp(ctx, pal.wayStamps.ok, px, y, 14, (1 - a2 / 0.95) * 0.95 * alphaScale);
        ctx.globalAlpha = 1;
        const u = a2 / 0.85;
        if (u >= 0 && u <= 1) {
          const ph = dashPhase(m.id) * Math.PI * 2;
          for (let i = 0; i < 8; i++) {
            const ang = ph + (i / 8) * Math.PI * 2;
            const dist = 4 + easeOut(u) * (13 + (i % 3) * 5);
            drawDot(
              ctx,
              px + Math.cos(ang) * dist,
              y + Math.sin(ang) * dist * 0.7,
              1.2,
              pal.way.ok,
              (1 - u) * 0.9 * alphaScale,
            );
          }
        }
        drawSweep(ctx, rowRect, pal.way.ok, a2, 0.9, alphaScale);
      } else {
        const blend = mixRgb(pal.way.warn, pal.way.ok, clamp(age / 0.55));
        drawRing(ctx, railRect.x + 4, y, blend, age, 1.15, 3, 20, 1.8, alphaScale);
        drawSweep(ctx, rowRect, blend, age, 1.05, alphaScale);
      }
    } else if (m.kind === 'drop') {
      // Drop cleanly down our vertical release conduit into the Release bar — never cutting across card title text.
      const alphaScale = activeNodes !== null && !activeNodes.has('release') ? 0.28 : 1;
      const rBar = localRect(WAY_RELEASE_BAR);
      const from: Point = { x: lx(WAY_RELEASE_CONDUIT_X), y: ly(UPPER_Y + WAY_CHANGES_H - 4) };
      const relCurPct = eased.get('release') ?? rel.pct ?? (rel.running ? 38 : 0);
      const landX = rel.running
        ? Math.max(rBar.x + 10, rBar.x + (rBar.w * clamp(relCurPct, 0, 100)) / 100 - 16)
        : rBar.x + 10;
      const to: Point = { x: landX, y: rBar.y + rBar.h / 2 };
      const p1: Point = { x: from.x, y: from.y + 34 };
      const p2: Point = { x: from.x - 18, y: to.y };
      const fly = clamp(age / 0.95);
      const col = beadRgb(m.who, pal);
      const stamp = beadStamp(m.who, pal);
      if (fly < 1) {
        const path = (u: number) => evalCubic(from, p1, p2, to, u);
        drawCometLine(ctx, path, easeOut(fly), 0.38, 2.4, col, stamp, pal, alphaScale, 8);
        const pos = path(easeOut(fly));
        drawBead(ctx, pos.x, pos.y, m.who, pal, alphaScale);
      } else {
        const a2 = age - 0.95;
        drawRing(ctx, to.x, to.y, col, a2, 1.1, 3, 22, 1.8, alphaScale);
        drawBorderGlow(ctx, WAY_RELEASE_BOX, col, (1 - a2 / 1.3) * 0.65 * alphaScale);
      }
    } else if (m.kind === 'beta') {
      const alphaScale = activeNodes !== null && !activeNodes.has('release') ? 0.28 : 1;
      const rBar = localRect(WAY_RELEASE_BAR);
      const from: Point = { x: rBar.x + rBar.w - 4, y: rBar.y + rBar.h / 2 };
      const to: Point = { x: lx(WAY_BETA_DOT.x), y: ly(WAY_BETA_DOT.y) };
      const p1: Point = { x: from.x + 10, y: from.y + 18 };
      const p2: Point = { x: to.x + 36, y: to.y - 26 };
      const fly = clamp(age / 1.0);
      if (fly < 1) {
        const path = (u: number) => evalCubic(from, p1, p2, to, u);
        const u = easeOut(fly);
        drawCometLine(ctx, path, u, 0.35, 2.5, pal.way.ok, pal.wayStamps.ok, pal, alphaScale, 8);
        const beads = m.beads.slice(0, 3);
        for (let i = beads.length - 1; i >= 0; i--) {
          const who = beads[i];
          if (!who) continue;
          const pos = path(clamp(u - i * 0.06));
          drawBead(ctx, pos.x, pos.y, who, pal, alphaScale);
        }
      } else {
        const a2 = age - 1.0;
        drawRing(ctx, to.x, to.y, pal.way.ok, a2, 1.15, 3, 24, 2, alphaScale);
        drawStamp(ctx, pal.wayStamps.ok, to.x, to.y, 12, (1 - a2 / 1.0) * 0.9 * alphaScale);
        ctx.globalAlpha = 1;
        drawBorderGlow(ctx, WAY_BETA_BOX, pal.way.ok, (1 - a2 / 1.5) * 0.78 * alphaScale, 8);
      }
    } else if (m.kind === 'app') {
      const alphaScale = activeNodes !== null && !activeNodes.has(`app:${m.platform}`) ? 0.28 : 1;
      const bar = localRect(wayAppBar(m.platform));
      const px = bar.x + bar.w;
      const py = bar.y + bar.h / 2;
      drawRing(ctx, px, py, pal.way.ok, age, 1.05, 3, 22, 2, alphaScale);
      drawStamp(ctx, pal.wayStamps.ok, px, py, 12, (1 - age / 0.95) * 0.9 * alphaScale);
      ctx.globalAlpha = 1;
      drawBorderGlow(ctx, wayAppBox(m.platform), pal.way.ok, (1 - age / 1.5) * 0.78 * alphaScale);
    }
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  return { easing };
}
