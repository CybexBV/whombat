-- Projects, Software development, Whombat's council and checklists are gone. This moves only data, once: it stops the
-- work they left running and keeps everything a person or the T3 Code parts still use. The release before reads and
-- writes what is left exactly as it did, so going back to it is safe, and it finds that work ended: nothing of it
-- starts again there.
--
-- A wake for T3 Code threads that only retired work watched would wake the agent for nothing. It ends first, while the
-- watches still say whose it is, and so do its Try again and the turn it carried on as after a usage limit: their
-- chain is followed back to the wake. A wake that also serves a surviving watch stays. A failed one is marked, so that
-- once its watches are gone a Try again still knows it as retired work's (`runtime/retired.ts`); the start of every
-- later run does the same for what a box rolled back to the release before made (`db/retired-work.ts`).
UPDATE "dispatches" d
SET "error" = 'retired'
WHERE d."state" = 'failed'
  AND EXISTS (SELECT 1 FROM "t3_watches" w WHERE w."dispatch_id" = d."id")
  AND NOT EXISTS (
    SELECT 1 FROM "t3_watches" w
    WHERE w."dispatch_id" = d."id"
      AND w."council_id" IS NULL
      AND w."delegation_task_id" IS NULL
      AND w."handed" = false
      AND NOT EXISTS (
        SELECT 1 FROM "conversations" c WHERE c."id" = w."conversation_id" AND c."task_key" LIKE 'code-project:%'
      )
  );
--> statement-breakpoint
UPDATE "dispatches" d
SET "state" = 'cancelled', "cancel_reason" = 'cancelled', "error" = 'retired', "finished_at" = now(), "lease_expires_at" = NULL
WHERE d."state" IN ('queued', 'claimed', 'running')
  AND EXISTS (
    WITH RECURSIVE chain ("id", "retry_of_id", "trigger", "error", "depth") AS (
      SELECT d."id", d."retry_of_id", d."trigger", d."error", 0
      UNION ALL
      SELECT p."id", p."retry_of_id", p."trigger", p."error", chain."depth" + 1
      FROM "dispatches" p JOIN chain ON p."id" = chain."retry_of_id"
      WHERE chain."depth" < 20
    )
    SELECT 1 WHERE CASE
      WHEN EXISTS (SELECT 1 FROM "t3_watches" w JOIN chain ON w."dispatch_id" = chain."id")
        THEN NOT EXISTS (
          SELECT 1 FROM "t3_watches" w JOIN chain ON w."dispatch_id" = chain."id"
          WHERE w."council_id" IS NULL
            AND w."delegation_task_id" IS NULL
            AND w."handed" = false
            AND NOT EXISTS (
              SELECT 1 FROM "conversations" c WHERE c."id" = w."conversation_id" AND c."task_key" LIKE 'code-project:%'
            )
        )
      ELSE (SELECT chain."trigger" FROM chain ORDER BY chain."depth" DESC LIMIT 1) = 't3_thread'
        AND EXISTS (SELECT 1 FROM chain WHERE chain."error" = 'retired')
    END
  );
--> statement-breakpoint
-- Turns that came only from retired work: their own kinds of turn and every Try again of one (a retry's own kind is
-- `retry`, so its chain is followed back), turns in a project's chat, and `/code` prompts sent as a project. Those are
-- told by the instruction the release before wrote into their brief, word for word (`OLD_PROJECT_BRIEF` in
-- `runtime/retired.ts`): a prompt of the person's own that only names a project tool runs.
UPDATE "dispatches" d
SET "state" = 'cancelled', "cancel_reason" = 'cancelled', "error" = 'retired', "finished_at" = now(), "lease_expires_at" = NULL
WHERE d."state" IN ('queued', 'claimed', 'running')
  AND (
    EXISTS (
      WITH RECURSIVE chain ("id", "retry_of_id", "trigger", "depth") AS (
        SELECT d."id", d."retry_of_id", d."trigger", 0
        UNION ALL
        SELECT p."id", p."retry_of_id", p."trigger", chain."depth" + 1
        FROM "dispatches" p JOIN chain ON p."id" = chain."retry_of_id"
        WHERE chain."depth" < 20
      )
      SELECT 1 FROM chain WHERE chain."trigger" IN ('council', 'delegation', 'project', 'code_kinds')
    )
    OR EXISTS (
      SELECT 1 FROM "conversations" c WHERE c."id" = d."conversation_id" AND c."task_key" LIKE 'code-project:%'
    )
    OR (
      d."message_id" IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "events" e
        WHERE e."burrow_id" = d."burrow_id"
          AND e."type" = 'message.agent_brief'
          AND (e."payload" ->> 'messageId') = d."message_id"
          AND e."about_id" = d."agent_id"
          AND strpos(
            e."payload" ->> 'brief',
            'First project_start with a short title (pass success when the prompt says how to know it worked): Whombat takes the brief from the prompt'
          ) > 0
      )
    )
  );
--> statement-breakpoint
-- The watches of councils, checklists, threads handed over in the Projects place and project chats. The ownership
-- records in code_project_threads stay: they say which threads Whombat started.
DELETE FROM "t3_watches" w
WHERE w."council_id" IS NOT NULL
  OR w."delegation_task_id" IS NOT NULL
  OR w."handed" = true
  OR EXISTS (
    SELECT 1 FROM "conversations" c WHERE c."id" = w."conversation_id" AND c."task_key" LIKE 'code-project:%'
  );
--> statement-breakpoint
-- A thread the person handed to the assistant is theirs again.
UPDATE "code_project_threads" SET "state" = 'shown' WHERE "state" = 'handed';
--> statement-breakpoint
-- Open projects are withdrawn, as the person withdrawing one would: nothing waits for their Go ahead any more.
UPDATE "projects"
SET "state" = 'withdrawn', "ask" = NULL, "ended_at" = now(), "updated_at" = now()
WHERE "state" NOT IN ('finished', 'withdrawn');
--> statement-breakpoint
-- Councils at work stop, as Stop on their card did.
UPDATE "councils"
SET "state" = 'stopped', "stage" = 'stopped', "outcome" = 'stopped', "upload_hash" = NULL, "upload_until" = NULL,
  "ended_at" = now(), "updated_at" = now()
WHERE "state" = 'active';
--> statement-breakpoint
-- Checklists waiting or at work end, as Stop on their card did.
UPDATE "delegations"
SET "stage" = 'stopped', "outcome" = 'stopped', "ended_at" = now(), "updated_at" = now()
WHERE "stage" IN ('offer', 'working');
--> statement-breakpoint
-- What the assistant asked in a project's chat waits nowhere the person can see: it is withdrawn, declined by whoever
-- asked.
UPDATE "approvals" a
SET "state" = 'declined', "decided_by_id" = a."requester_id", "decided_at" = now(), "updated_at" = now()
WHERE a."state" = 'pending'
  AND EXISTS (
    SELECT 1 FROM "conversations" c WHERE c."id" = a."conversation_id" AND c."task_key" LIKE 'code-project:%'
  );
--> statement-breakpoint
-- A project's roadmap shows as a closed plan: its steps that were still open are cancelled, done ones stay.
UPDATE "plans" p
SET
  "steps" = (
    SELECT coalesce(
      jsonb_agg(
        CASE
          WHEN s ->> 'state' IN ('done', 'cancelled') THEN s
          ELSE jsonb_set(jsonb_set(s, '{state}', '"cancelled"'), '{stateLabel}', '"Cancelled"')
        END
        ORDER BY i
      ),
      '[]'::jsonb
    )
    FROM jsonb_array_elements(p."steps") WITH ORDINALITY AS t(s, i)
  ),
  "updated_at" = now()
WHERE p."id" IN (SELECT "plan_id" FROM "projects" WHERE "plan_id" IS NOT NULL)
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p."steps") s WHERE s ->> 'state' NOT IN ('done', 'cancelled')
  );
