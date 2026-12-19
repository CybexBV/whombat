/** Shared role marker and message types between the image pool and its worker thread. */

/** Role marker in `workerData.role`: the worker only listens for jobs when started with it. */
export const IMAGE_WORKER_ROLE = 'whombat-feedback-images' as const;

export type ScreenshotType = 'image/png' | 'image/jpeg';

export interface ImageHeader {
  contentType: ScreenshotType;
  width: number;
  height: number;
}

/** The bounds of a picture a model is given: its longer side, its pixels and its bytes as a JPEG. */
export interface ModelFit {
  maxSide: number;
  maxPixels: number;
  maxBytes: number;
}

/** A job as posted to the worker. */
export interface ImageJobMessage extends ImageHeader {
  id: number;
  bytes: Uint8Array;
  /** Maximum pixel count allowed (the header check already refused anything larger). */
  maxPixels: number;
  /** An attachment preview: scale down to fit this many pixels a side. */
  thumbnailMaxEdge?: number;
  /** A copy for an AI model instead: a JPEG on white within these bounds. */
  fit?: ModelFit;
  /** Composite onto an opaque pure-white padded square PNG (product cutouts like Picnic). */
  squareOnWhite?: boolean;
  /** What a JPEG decode may allocate, for a job allowed more pixels than a screenshot. */
  maxMemoryMb?: number;
}

/** The worker's answers: `ready` once it listens, then one per job. */
export type ImageWorkerReply =
  | { ready: true }
  | { id: number; ok: true; bytes: Uint8Array; width: number; height: number }
  | { id: number; ok: false; error: string };
