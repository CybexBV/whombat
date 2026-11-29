/**
 * Dusty tells the person what an update brought (Whombat docs/decisions/update-notes.md): after the box installs an
 * update, a quiet turn of the person's agent (trigger `update_note`) gets what the box ran before and after and the
 * changelog's points in between, and writes one short note with `update_note`, which Whombat puts in the Inbox.
 */
import { z } from 'zod';
import { Timestamp } from './common.js';

/** The longest note: what an Inbox item's body holds. */
export const UPDATE_NOTE_MAX = 600;
/** The longest version string the turn is told. */
export const UPDATE_NOTE_VERSION_MAX = 80;
/** At most this many changelog days, and points a day, reach the turn. */
export const UPDATE_NOTE_DAYS_MAX = 14;
export const UPDATE_NOTE_POINTS_MAX = 40;
/** The longest changelog point the turn is told. */
export const UPDATE_NOTE_POINT_MAX = 800;

/**
 * A part of the box an update can change: `whombat` (Whombat's own software), `assistant` (the Hermes Agent the
 * assistant runs on), `system` (the operating system, NixOS on a box) and `kernel` (Linux).
 */
export const UPDATE_NOTE_PARTS = ['whombat', 'assistant', 'system', 'kernel'] as const;
export const UpdateNotePart = z.enum(UPDATE_NOTE_PARTS);
export type UpdateNotePart = z.infer<typeof UpdateNotePart>;

/** One part the update changed: what it was and what it is now. */
export const UpdateNoteChange = z.object({
  part: UpdateNotePart,
  before: z.string().min(1).max(UPDATE_NOTE_VERSION_MAX),
  after: z.string().min(1).max(UPDATE_NOTE_VERSION_MAX),
  /** The system's version stayed and only its packages moved: its regular updates, security fixes among them. */
  sameVersion: z.literal(true).optional(),
});
export type UpdateNoteChange = z.infer<typeof UpdateNoteChange>;

/** A changelog day between the two releases: its heading and its points as the changelog says them (English). */
export const UpdateNoteDay = z.object({
  day: z.string().min(1).max(40),
  points: z.array(z.string().min(1).max(UPDATE_NOTE_POINT_MAX)).max(UPDATE_NOTE_POINTS_MAX),
});
export type UpdateNoteDay = z.infer<typeof UpdateNoteDay>;

/** What the update brought, as Whombat knows it: kept with the note and told to the turn that writes it. */
export const UpdateNoteFacts = z.object({
  /** When the update installed. */
  at: Timestamp,
  changes: z.array(UpdateNoteChange).max(UPDATE_NOTE_PARTS.length),
  /** The changelog's days after the earlier release's day up to this one's, newest first. */
  changelog: z.array(UpdateNoteDay).max(UPDATE_NOTE_DAYS_MAX),
  /** More updates than one since the person was last told (the box was off, or the earlier note wasn't read yet). */
  several: z.literal(true).optional(),
});
export type UpdateNoteFacts = z.infer<typeof UpdateNoteFacts>;

/** `update_note`'s input: the note, in the person's language. */
export const UpdateNoteInput = z.object({
  note: z.string().trim().min(1).max(UPDATE_NOTE_MAX),
});
export type UpdateNoteInput = z.infer<typeof UpdateNoteInput>;

/** The one tool an update note's turn is served. */
export const UPDATE_NOTE_TOOL_NAMES = ['update_note'] as const;
