/**
 * The drawing of a gate, garage door or lock on its page, for the web's SVG and the phone's: a few rectangles in a box
 * of 200 by 90. How far it stands open is Home's own figure. While Home can't tell, the door is only an outline, so the
 * picture never says closed.
 */
import type { AccessKind } from './accessView';

export const ACCESS_SCENE = { width: 200, height: 90 } as const;

export interface AccessShape {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  /** `frame`: the posts, the wall and the ground. `door`: what moves. `beyond`: what shows once it is open. */
  part: 'frame' | 'door' | 'beyond';
  /** Outlined and empty: Home doesn't know where it is. */
  unknown?: true;
}

const box = (
  key: string,
  part: AccessShape['part'],
  x: number,
  y: number,
  width: number,
  height: number,
  radius = 2,
): AccessShape => ({ key, part, x, y, width, height, radius });

export function accessSceneShapes(kind: AccessKind, open: number | null): AccessShape[] {
  const far = open === null ? 0 : Math.min(100, Math.max(0, open)) / 100;
  const ghost = (shapes: AccessShape[]) =>
    open === null ? shapes.map((s) => ({ ...s, unknown: true as const })) : shapes;
  const ground = box('ground', 'frame', 12, 80, 176, 3, 1.5);
  if (kind === 'garage') {
    const height = 60 * (1 - far);
    const slats = 4;
    // The door rolls up: what is left of it hangs from the top.
    return [
      box('wall', 'frame', 36, 10, 128, 70, 6),
      box('inside', 'beyond', 46, 20, 108, 60, 1),
      ...ghost(
        height < 1
          ? []
          : open === null
            ? [box('door', 'door', 46, 20, 108, 60, 1)]
            : Array.from({ length: slats }, (_, i) =>
                box(
                  `slat-${i}`,
                  'door',
                  46,
                  20 + (height / slats) * i,
                  108,
                  Math.max(0.5, height / slats - 1.5),
                  1,
                ),
              ),
      ),
      ground,
    ];
  }
  if (kind === 'gate') {
    const slide = 104 * far;
    const bars = 9;
    const door = ghost(
      open === null
        ? [box('leaf', 'door', 38, 30, 124, 46, 3)]
        : [
            box('rail-top', 'door', 38 + slide, 34, 124 - slide, 5),
            box('rail-low', 'door', 38 + slide, 68, 124 - slide, 5),
            ...Array.from({ length: bars }, (_, i) =>
              box(`bar-${i}`, 'door', 42 + slide + i * 14, 34, 4, 39, 1),
            ).filter((b) => b.x < 160),
          ],
    );
    return [
      ...door,
      box('post-left', 'frame', 26, 22, 12, 58),
      box('post-right', 'frame', 162, 22, 12, 58),
      ground,
    ];
  }
  const bolt = 26 * (1 - far);
  return [
    box('leaf', 'frame', 40, 10, 66, 70, 4),
    box('jamb', 'frame', 124, 10, 30, 70, 4),
    box('case', 'beyond', 78, 34, 22, 24, 4),
    ...ghost([
      open === null ? box('bolt', 'door', 100, 41, 38, 10) : box('bolt', 'door', 100, 41, 12 + bolt, 10),
    ]),
    ground,
  ];
}
