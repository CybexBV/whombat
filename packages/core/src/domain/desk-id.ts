import { z } from 'zod';

/** Server identifier accepted by desk screens and runner dispatches. */
export const DESK_SERVER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const DeskServerId = z.string().regex(DESK_SERVER_ID_RE);
