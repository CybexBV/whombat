/**
 * Single adapter for switching which engine new private Chat threads start on (`diggerNewChats`).
 *
 * Keeping this step isolated in one small module means any tweak to the setting's exact session op name
 * or column name once the server branch merges is a one-line update here.
 */
import type { ApplianceSession } from '@whombat/client/session';
import type { AgentEngine } from '@whombat/core/domain';
import type { Sql } from 'postgres';

/** Developer burrow setting name agreed across the Digger build packages. */
export const DIGGER_NEW_CHATS_SETTING = 'diggerNewChats';
/** Expected database column name on `burrows` when falling back to direct Postgres access in dev. */
export const DIGGER_NEW_CHATS_COLUMN = 'digger_new_chats';
/** Candidate session ops tried in order when toggling `diggerNewChats` through the encrypted session. */
export const DIGGER_NEW_CHATS_SESSION_OPS = ['burrows.setDiggerNewChats', 'burrows.update'] as const;

export interface EngineSwitchAdapter {
  /** Sets whether new private Chat threads start on Digger (`true`) or Hermes (`false`). */
  setEngineForNewChats(engine: AgentEngine): Promise<void>;
  /** Reads the current engine for new private Chat threads. */
  getEngineForNewChats(): Promise<AgentEngine>;
}

export interface CreateDiggerSettingAdapterOptions {
  session?: ApplianceSession | null;
  sql?: Sql | null;
  burrowSlug: string;
  burrowId: string;
}

/**
 * Toggles `diggerNewChats` on a development box: tries the running server's session operation first
 * (so the change travels through the commit pipeline and broadcasts `burrow.updated`), then falls
 * back to the `burrows.digger_new_chats` column in development Postgres when the op isn't wired yet.
 */
function isOk(res: { status: number }): boolean {
  return res.status >= 200 && res.status < 300;
}

export function createDiggerSettingAdapter(options: CreateDiggerSettingAdapterOptions): EngineSwitchAdapter {
  const { session, sql, burrowSlug, burrowId } = options;

  async function trySessionSet(enabled: boolean): Promise<boolean> {
    if (!session) return false;
    for (const op of DIGGER_NEW_CHATS_SESSION_OPS) {
      try {
        const res = await session.invoke(
          op,
          {
            params: { burrow: burrowSlug },
            query: {},
            body: { [DIGGER_NEW_CHATS_SETTING]: enabled },
          },
          { mutating: true },
        );
        if (isOk(res)) {
          // Verify the server actually persisted the flag rather than stripping an unknown field.
          const body = res.body as { burrow?: Record<string, unknown> } | null;
          if (body?.burrow && DIGGER_NEW_CHATS_SETTING in body.burrow) {
            return body.burrow[DIGGER_NEW_CHATS_SETTING] === enabled;
          }
          if (op === 'burrows.setDiggerNewChats') return true;
        }
      } catch {
        // Try the next op or Postgres fallback.
      }
    }
    return false;
  }

  async function hasColumn(): Promise<boolean> {
    if (!sql) return false;
    const rows = await sql<{ exists: boolean }[]>`
      select exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and table_name = 'burrows'
          and column_name = ${DIGGER_NEW_CHATS_COLUMN}
      ) as exists
    `;
    return rows[0]?.exists === true;
  }

  return {
    async setEngineForNewChats(engine: AgentEngine): Promise<void> {
      const enabled = engine === 'digger';
      if (await trySessionSet(enabled)) return;

      if (sql && (await hasColumn())) {
        await sql`
          update burrows
          set ${sql(DIGGER_NEW_CHATS_COLUMN)} = ${enabled}
          where id = ${burrowId}
        `;
        return;
      }

      if (!enabled) {
        // Hermes is the default when the Digger setting column does not exist yet.
        return;
      }

      throw new Error(
        `Cannot switch new private chats to Digger: neither session op (${DIGGER_NEW_CHATS_SESSION_OPS.join(', ')}) ` +
          `nor burrows.${DIGGER_NEW_CHATS_COLUMN} is available on this box yet.`,
      );
    },

    async getEngineForNewChats(): Promise<AgentEngine> {
      if (session) {
        try {
          const res = await session.invoke('burrows.get', {
            params: { burrow: burrowSlug },
            query: {},
            body: undefined,
          });
          if (isOk(res)) {
            const body = res.body as { burrow?: Record<string, unknown> } | null;
            if (body?.burrow && typeof body.burrow[DIGGER_NEW_CHATS_SETTING] === 'boolean') {
              return body.burrow[DIGGER_NEW_CHATS_SETTING] ? 'digger' : 'hermes';
            }
          }
        } catch {
          // Fall through to Postgres.
        }
      }

      if (sql && (await hasColumn())) {
        const rows = await sql<Record<string, unknown>[]>`
          select ${sql(DIGGER_NEW_CHATS_COLUMN)}
          from burrows
          where id = ${burrowId}
          limit 1
        `;
        return rows[0]?.[DIGGER_NEW_CHATS_COLUMN] === true ? 'digger' : 'hermes';
      }

      return 'hermes';
    },
  };
}
