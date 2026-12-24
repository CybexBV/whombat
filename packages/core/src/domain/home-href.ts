/** An app path, on its own so a message's card can link into the app: `home.ts` itself needs the messages. */
import { z } from 'zod';

/** An app path relative to the burrow: `/things/server:pve-02`, `/chat?thread=msg_x`, `/watch`, `/automations/aut_x`. */
export const HomeHref = z.string().regex(/^\/[^\s]{0,500}$/);
export type HomeHref = z.infer<typeof HomeHref>;
