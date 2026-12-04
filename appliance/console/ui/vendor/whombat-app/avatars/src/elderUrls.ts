/**
 * The council's files for the web: each elder in each pose, each elder's face and the burrow's wall. Vite turns each
 * `new URL('../art/council/…', import.meta.url)` into a hashed asset served immutable, so a new picture gets a new URL.
 * The paths must stay literal for Vite to see them.
 */
import type { ElderName, ElderPose } from './elders';

export interface ElderFiles {
  /** 300 × 300: an elder up to 150 px wide on a 2× screen. */
  x2: string;
  /** 450 × 450, for 3× screens. */
  x3: string;
}

export const ELDER_URLS: Record<ElderName, Record<ElderPose, ElderFiles>> = {
  scholar: {
    waiting: {
      x2: new URL('../art/council/scholar-waiting@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/scholar-waiting@3x.webp', import.meta.url).href,
    },
    thinking: {
      x2: new URL('../art/council/scholar-thinking@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/scholar-thinking@3x.webp', import.meta.url).href,
    },
    answered: {
      x2: new URL('../art/council/scholar-answered@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/scholar-answered@3x.webp', import.meta.url).href,
    },
    agrees: {
      x2: new URL('../art/council/scholar-agrees@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/scholar-agrees@3x.webp', import.meta.url).href,
    },
    doubts: {
      x2: new URL('../art/council/scholar-doubts@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/scholar-doubts@3x.webp', import.meta.url).href,
    },
    resting: {
      x2: new URL('../art/council/scholar-resting@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/scholar-resting@3x.webp', import.meta.url).href,
    },
  },
  tinker: {
    waiting: {
      x2: new URL('../art/council/tinker-waiting@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/tinker-waiting@3x.webp', import.meta.url).href,
    },
    thinking: {
      x2: new URL('../art/council/tinker-thinking@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/tinker-thinking@3x.webp', import.meta.url).href,
    },
    answered: {
      x2: new URL('../art/council/tinker-answered@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/tinker-answered@3x.webp', import.meta.url).href,
    },
    agrees: {
      x2: new URL('../art/council/tinker-agrees@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/tinker-agrees@3x.webp', import.meta.url).href,
    },
    doubts: {
      x2: new URL('../art/council/tinker-doubts@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/tinker-doubts@3x.webp', import.meta.url).href,
    },
    resting: {
      x2: new URL('../art/council/tinker-resting@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/tinker-resting@3x.webp', import.meta.url).href,
    },
  },
  weaver: {
    waiting: {
      x2: new URL('../art/council/weaver-waiting@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/weaver-waiting@3x.webp', import.meta.url).href,
    },
    thinking: {
      x2: new URL('../art/council/weaver-thinking@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/weaver-thinking@3x.webp', import.meta.url).href,
    },
    answered: {
      x2: new URL('../art/council/weaver-answered@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/weaver-answered@3x.webp', import.meta.url).href,
    },
    agrees: {
      x2: new URL('../art/council/weaver-agrees@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/weaver-agrees@3x.webp', import.meta.url).href,
    },
    doubts: {
      x2: new URL('../art/council/weaver-doubts@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/weaver-doubts@3x.webp', import.meta.url).href,
    },
    resting: {
      x2: new URL('../art/council/weaver-resting@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/weaver-resting@3x.webp', import.meta.url).href,
    },
  },
  wanderer: {
    waiting: {
      x2: new URL('../art/council/wanderer-waiting@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/wanderer-waiting@3x.webp', import.meta.url).href,
    },
    thinking: {
      x2: new URL('../art/council/wanderer-thinking@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/wanderer-thinking@3x.webp', import.meta.url).href,
    },
    answered: {
      x2: new URL('../art/council/wanderer-answered@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/wanderer-answered@3x.webp', import.meta.url).href,
    },
    agrees: {
      x2: new URL('../art/council/wanderer-agrees@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/wanderer-agrees@3x.webp', import.meta.url).href,
    },
    doubts: {
      x2: new URL('../art/council/wanderer-doubts@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/wanderer-doubts@3x.webp', import.meta.url).href,
    },
    resting: {
      x2: new URL('../art/council/wanderer-resting@2x.webp', import.meta.url).href,
      x3: new URL('../art/council/wanderer-resting@3x.webp', import.meta.url).href,
    },
  },
};

/** Each elder's head, smiling, 96 × 96 on transparency: the council's small round faces up to 32 px on a 3× screen. */
export const ELDER_FACE_URLS: Record<ElderName, string> = {
  scholar: new URL('../art/council/scholar-face.webp', import.meta.url).href,
  tinker: new URL('../art/council/tinker-face.webp', import.meta.url).href,
  weaver: new URL('../art/council/weaver-face.webp', import.meta.url).href,
  wanderer: new URL('../art/council/wanderer-face.webp', import.meta.url).href,
};

/** The burrow's wall behind the elders, 1536 × 512 (3:1), opaque; the room shows its top, as wide as the room. */
export const COUNCIL_ROOM_URL = new URL('../art/council/room.webp', import.meta.url).href;

/** An elder's `srcset`: its 2× and 3× files. */
export function elderSrcSet(files: ElderFiles): string {
  return `${files.x2} 2x, ${files.x3} 3x`;
}
