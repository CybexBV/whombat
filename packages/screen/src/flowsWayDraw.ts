/**
 * Right-column canvas drawing for the Software page (`FlowsCanvas.tsx`): the track down the “On its way” card with
 * its lit stretches, a thin progress line along each change's pill (check-part ticks, a scanning comet, a comet going
 * back while it is fixed), the release bar with maker-coloured beads for the changes it takes, the phone apps' bars,
 * and one-off moments (rings, pill sweeps, a bead dropping down the track into the release, the release landing in
 * Beta, a phone app going out).
 *
 * Every place comes from the page's layout through `WayVisuals` (zero per-frame DOM reads), with pre-baked radial
 * glow stamps (zero `shadowBlur` or per-frame radial gradients).
 */
import { dashPhase, evalCubic, type Point, type StageRect, WAY_RIVER_BOX } from './flowsLayout';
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

type BarTone = 'idle' | 'live' | 'wait' | 'done' | 'bad';

/** A change at Check or Join: its pill (for a sweep) and the thin line along its foot. */
export interface WayPillItem {
  id: string;
  box: StageRect;
  bar: StageRect;
  stop: DeskFlowChange['stop'];
  state: DeskFlowChange['state'];
  done?: number | undefined;
  of?: number | undefined;
  who: WayBeadTone;
}

export interface WayVisuals {
  pills: readonly WayPillItem[];
  /** The track: its x, the four stops' y (Check, Join, Release, Out) and which stretches between them are lit. */
  track: {
    x: number;
    stops: readonly [number, number, number, number];
    lit: readonly [boolean, boolean, boolean];
  };
  release: {
    tone: BarTone;
    pct: number | undefined;
    running: boolean;
    cargo: readonly WayBeadTone[];
    bar: StageRect;
    box: StageRect;
  };
  apps: readonly {
    platform: 'android' | 'ios';
    tone: BarTone;
    pct: number;
    running: boolean;
    bar: StageRect;
    box: StageRect;
  }[];
  beta: { dot: Point; box: StageRect };
}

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

/** Whether the right-side visuals (pill lines, cargo beads, bars, moments) need ongoing animation frames. */
export function wayVisualsNeedFrames(
  visuals: WayVisuals | null,
  liveMomentsCount: number,
  easingActive: boolean,
): boolean {
  if (liveMomentsCount > 0 || easingActive) return true;
  if (!visuals) return false;
  if (visuals.pills.some((p) => p.state === 'running' || p.state === 'fixing' || p.state === 'waiting'))
    return true;
  if (visuals.release.running || visuals.release.cargo.length > 0) return true;
  if (visuals.apps.some((a) => a.running)) return true;
  return false;
}

/** The thin line along a pill's foot: parts done, the part being checked, a comet back while it is fixed. */
function drawPillLine(
  ctx: CanvasRenderingContext2D,
  pill: WayPillItem,
  pal: WayDrawPalette,
  op: GlobalCompositeOperation,
  nowSec: number,
  alphaScale: number,
) {
  const r = localRect(pill.bar);
  const y = r.y + r.h / 2;
  const a = r.x;
  const b = r.x + r.w;
  const L = b - a;
  const ph = dashPhase(pill.id);
  const fixing = pill.state === 'fixing';
  const waiting = pill.state === 'waiting';
  const toneCol = fixing || waiting ? pal.way.warn : pal.way.ok;
  const parts = pill.of && pill.of >= 2 && pill.of <= 8 ? pill.of : 0;

  ctx.globalCompositeOperation = 'source-over';
  drawLine(ctx, a, y, b, y, pal.ink, (pal.light ? 0.16 : 0.12) * alphaScale, 1.1);
  if (parts > 1) {
    for (let k = 1; k < parts; k++) {
      const tx = a + (k * L) / parts;
      drawLine(ctx, tx, y - 2.5, tx, y + 2.5, pal.ink, (pal.light ? 0.34 : 0.3) * alphaScale, 1);
    }
  }
  ctx.globalCompositeOperation = op;

  if (pill.state === 'passed') {
    drawLine(ctx, a, y, b, y, pal.way.ok, 0.55 * alphaScale, 2);
    return;
  }
  const doneFrac = parts ? clamp((pill.done ?? 0) / parts) : 0;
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
    return;
  }
  // The part being checked now, or the whole line where the feed doesn't count parts.
  const pa = parts ? a + doneFrac * L : a;
  const pb = parts ? Math.min(b, pa + L / parts) : b;
  const breathe = 0.5 + 0.5 * Math.sin(nowSec * 2.4 + ph * 6);
  drawLine(ctx, pa, y, pb, y, toneCol, (0.24 + 0.22 * breathe) * alphaScale, 2);
  if (fixing) {
    const u = (nowSec / 1.8 + ph) % 1;
    drawCometLine(
      ctx,
      (v) => ({ x: pb - v * (pb - a), y }),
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
    const u = (nowSec / (parts ? 1.3 : 1.8) + ph) % 1;
    drawCometLine(
      ctx,
      (v) => ({ x: pa + v * (pb - pa), y }),
      u,
      0.5,
      2.2,
      pal.way.ok,
      pal.wayStamps.ok,
      pal,
      alphaScale,
      6,
    );
  }
}

/**
 * Draws the track's lit stretches, each pill's line, the release bar with its cargo beads, the phone apps' bars and
 * the one-off moments into the shared `WAY_RIVER_BOX` canvas. Returns whether any bar is still easing.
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
  const op: GlobalCompositeOperation = pal.light ? 'source-over' : 'lighter';

  // 1. The track between its stops: faint where nothing passed, green where changes went on.
  const tr = visuals.track;
  const tx = lx(tr.x);
  const trackAlpha = activeNodes !== null ? 0.4 : 1;
  for (let i = 0; i < 3; i++) {
    const y0 = ly((tr.stops[i] ?? 0) + 10);
    const y1 = ly((tr.stops[i + 1] ?? 0) - 10);
    if (y1 <= y0) continue;
    ctx.globalCompositeOperation = 'source-over';
    drawLine(ctx, tx, y0, tx, y1, pal.ink, (pal.light ? 0.16 : 0.13) * trackAlpha, 1.2);
    if (tr.lit[i]) {
      ctx.globalCompositeOperation = op;
      drawLine(ctx, tx, y0, tx, y1, pal.way.ok, 0.42 * trackAlpha, 2);
    }
  }

  // 2. Each change's line along its pill.
  for (const pill of visuals.pills) {
    const dim = activeNodes !== null && !activeNodes.has(`change:${pill.id}`);
    drawPillLine(ctx, pill, pal, op, nowSec, dim ? 0.28 : 1);
  }

  // 3. The release bar and the beads of the changes it takes.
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
      rel.bar,
      curPct,
      barCol,
      barStamp,
      pal,
      rel.running,
      nowSec,
      0.3,
      alphaScale,
    );

    const rBar = localRect(rel.bar);
    const by = rBar.y + rBar.h / 2;
    rel.cargo.slice(0, 4).forEach((who, i) => {
      const bx = rel.running ? Math.max(rBar.x + 6, tip.x - 16 - i * 11) : rBar.x + 7 + i * 11;
      const bAlpha = (rel.running ? 1 : 0.65 + 0.35 * Math.sin(nowSec * 1.8 + i * 1.1)) * alphaScale;
      drawBead(ctx, bx, by, who, pal, bAlpha);
    });
  }

  // 4. The phone apps' bars.
  for (const app of visuals.apps) {
    const dim = activeNodes !== null && !activeNodes.has(`app:${app.platform}`);
    const key = `app:${app.platform}`;
    const curPct = easeProgress(eased.get(key), app.pct, dt, 1.8);
    if (Math.abs(curPct - app.pct) > 0.15) easing = true;
    eased.set(key, curPct);
    const col = app.tone === 'bad' ? pal.bad : app.tone === 'wait' ? pal.way.warn : pal.way.ok;
    const stamp = app.tone === 'wait' ? pal.wayStamps.warn : pal.wayStamps.ok;
    const phase = app.platform === 'ios' ? 0.6 : 0.1;
    drawGlowBar(ctx, app.bar, curPct, col, stamp, pal, app.running, nowSec, phase, dim ? 0.28 : 1);
  }

  // 5. One-off moments.
  const pillById = new Map(visuals.pills.map((p) => [p.id, p]));
  ctx.globalCompositeOperation = op;
  for (const item of liveMoments) {
    const { moment: m, age } = item;
    if (m.kind === 'part' || m.kind === 'pass' || m.kind === 'turn') {
      const pill = pillById.get(m.id);
      const alphaScale = activeNodes !== null && !activeNodes.has(`change:${m.id}`) ? 0.28 : 1;
      if (m.kind === 'pass') {
        // The ring lights the stop the change reached; its pill sweeps where it now sits.
        const a2 = age - 0.2;
        if (a2 < 0) continue;
        const sy = ly(tr.stops[Math.min(3, m.stop + 1)] ?? 0);
        drawRing(ctx, tx, sy, pal.way.ok, a2, 1.05, 3, 24, 2, alphaScale);
        drawRing(ctx, tx, sy, pal.way.ok, a2 - 0.16, 1.05, 3, 16, 1.25, alphaScale);
        drawStamp(ctx, pal.wayStamps.ok, tx, sy, 14, (1 - a2 / 0.95) * 0.95 * alphaScale);
        ctx.globalAlpha = 1;
        const u = a2 / 0.85;
        if (u >= 0 && u <= 1) {
          const ph = dashPhase(m.id) * Math.PI * 2;
          for (let i = 0; i < 8; i++) {
            const ang = ph + (i / 8) * Math.PI * 2;
            const dist = 4 + easeOut(u) * (13 + (i % 3) * 5);
            drawDot(
              ctx,
              tx + Math.cos(ang) * dist,
              sy + Math.sin(ang) * dist * 0.7,
              1.2,
              pal.way.ok,
              (1 - u) * 0.9 * alphaScale,
            );
          }
        }
        if (pill) drawSweep(ctx, pill.box, pal.way.ok, a2, 0.9, alphaScale);
        continue;
      }
      if (!pill) continue;
      const bar = localRect(pill.bar);
      const y = bar.y + bar.h / 2;
      if (m.kind === 'part') {
        const px = bar.x + ((m.part + 1) * bar.w) / Math.max(1, m.of);
        drawRing(ctx, px, y, pal.way.ok, age, 0.8, 2, 12, 1.5, alphaScale);
        drawStamp(ctx, pal.wayStamps.ok, px, y, 9, (1 - age / 0.8) * 0.85 * alphaScale);
        ctx.globalAlpha = 1;
      } else {
        const blend = mixRgb(pal.way.warn, pal.way.ok, clamp(age / 0.55));
        drawRing(ctx, bar.x + 4, y, blend, age, 1.15, 3, 20, 1.8, alphaScale);
        drawSweep(ctx, pill.box, blend, age, 1.05, alphaScale);
      }
    } else if (m.kind === 'drop') {
      // A joined change drops down the track from Join into the release bar.
      const alphaScale = activeNodes !== null && !activeNodes.has('release') ? 0.28 : 1;
      const rBar = localRect(rel.bar);
      const from: Point = { x: tx, y: ly(tr.stops[1]) };
      const relCurPct = eased.get('release') ?? rel.pct ?? (rel.running ? 38 : 0);
      const landX = rel.running
        ? Math.max(rBar.x + 10, rBar.x + (rBar.w * clamp(relCurPct, 0, 100)) / 100 - 16)
        : rBar.x + 10;
      const to: Point = { x: landX, y: rBar.y + rBar.h / 2 };
      const p1: Point = { x: tx, y: to.y };
      const p2: Point = { x: tx + 8, y: to.y };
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
        drawBorderGlow(ctx, rel.box, col, (1 - a2 / 1.3) * 0.65 * alphaScale);
      }
    } else if (m.kind === 'beta') {
      // The release lands in Beta: its beads ride from the bar's end down to Beta's dot.
      const alphaScale = activeNodes !== null && !activeNodes.has('release') ? 0.28 : 1;
      const rBar = localRect(rel.bar);
      const from: Point = { x: rBar.x + rBar.w - 4, y: rBar.y + rBar.h / 2 };
      const to: Point = { x: lx(visuals.beta.dot.x), y: ly(visuals.beta.dot.y) };
      const p1: Point = { x: from.x, y: from.y + 26 };
      const p2: Point = { x: to.x + 90, y: to.y };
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
        drawBorderGlow(ctx, visuals.beta.box, pal.way.ok, (1 - a2 / 1.5) * 0.78 * alphaScale, 8);
      }
    } else if (m.kind === 'app') {
      const app = visuals.apps.find((x) => x.platform === m.platform);
      if (!app) continue;
      const alphaScale = activeNodes !== null && !activeNodes.has(`app:${m.platform}`) ? 0.28 : 1;
      const bar = localRect(app.bar);
      const px = bar.x + bar.w;
      const py = bar.y + bar.h / 2;
      drawRing(ctx, px, py, pal.way.ok, age, 1.05, 3, 22, 2, alphaScale);
      drawStamp(ctx, pal.wayStamps.ok, px, py, 12, (1 - age / 0.95) * 0.9 * alphaScale);
      ctx.globalAlpha = 1;
      drawBorderGlow(ctx, app.box, pal.way.ok, (1 - age / 1.5) * 0.78 * alphaScale, 6);
    }
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  return { easing };
}
