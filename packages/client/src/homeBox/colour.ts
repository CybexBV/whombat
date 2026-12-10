/**
 * A light's colour on screen (Home API 2.8): the Home box speaks hue (0–360°) and saturation (0–100 %) and colour
 * temperature in kelvin; the apps draw them as sRGB. Pure, so the web and the phone pick and paint colours alike.
 */

/** Hue and saturation as the Home box takes them. */
export interface HueSaturation {
  hue: number;
  saturation: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Hue (wrapped into 0–360) and saturation (0–100) as whole numbers, the way the picker sends them. */
export function roundColour(c: HueSaturation): HueSaturation {
  const hue = ((Math.round(c.hue) % 360) + 360) % 360;
  return { hue, saturation: clamp(Math.round(c.saturation), 0, 100) };
}

/** `#rrggbb` for a hue and saturation at full brightness (HSV with V = 1), as a lamp shows that colour. */
export function colourHex(c: HueSaturation): string {
  const h = (((c.hue % 360) + 360) % 360) / 60;
  const s = clamp(c.saturation, 0, 100) / 100;
  const chroma = s;
  const x = chroma * (1 - Math.abs((h % 2) - 1));
  const [r, g, b] =
    h < 1
      ? [chroma, x, 0]
      : h < 2
        ? [x, chroma, 0]
        : h < 3
          ? [0, chroma, x]
          : h < 4
            ? [0, x, chroma]
            : h < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const m = 1 - chroma;
  return hex([r + m, g + m, b + m]);
}

function hex(rgb: readonly number[]): string {
  return `#${rgb
    .map((v) =>
      Math.round(clamp(v, 0, 1) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/**
 * The picker's disc: a point at `x`, `y` (0–1 from the top left of a square) as hue round the centre and saturation
 * out from it, red at the right and hue going anticlockwise as on most colour wheels. Outside the disc it takes the
 * edge.
 */
export function colourAtPoint(x: number, y: number): HueSaturation {
  const dx = x - 0.5;
  const dy = 0.5 - y;
  const distance = Math.min(1, Math.hypot(dx, dy) / 0.5);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  return roundColour({ hue: angle < 0 ? angle + 360 : angle, saturation: distance * 100 });
}

/** Where a colour sits on the disc (0–1 from the top left), for its knob. */
export function pointOfColour(c: HueSaturation): { x: number; y: number } {
  const r = (clamp(c.saturation, 0, 100) / 100) * 0.5;
  const a = (c.hue * Math.PI) / 180;
  return { x: 0.5 + r * Math.cos(a), y: 0.5 - r * Math.sin(a) };
}

/**
 * The colour a white light of `kelvin` looks (Tanner Helland's fit of the black-body curve, good from 1000 to 40000 K),
 * for the colour temperature slider's track and swatch.
 */
export function kelvinHex(kelvin: number): string {
  const t = clamp(kelvin, 1000, 40000) / 100;
  const red = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const green =
    t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const blue = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return hex([red / 255, green / 255, blue / 255]);
}

/** A colour temperature slider's track, warm at `min` to cool at `max`: a CSS gradient's stops. */
export function kelvinTrackStops(min: number, max: number, count = 5): string[] {
  const n = Math.max(2, count);
  return Array.from({ length: n }, (_, i) => kelvinHex(min + ((max - min) * i) / (n - 1)));
}
