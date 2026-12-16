-- Projects, Software development, Whombat's council and checklists are gone. This moves only data, once: it stops the
-- work they left running and keeps everything a person or the T3 Code parts still use. The release before reads and
-- writes what is left exactly as it did, so going back to it is safe.
--
-- A wake for T3 Code threads that only retired work watched would wake the agent for nothing: cancel it first, while
-- the watches still say whose it is. A wake that also serves a surviving watch stays.
UPDATE "dispatches" d
SET "state" = 'cancelled', "cancel_reason" = 'cancelled', "error" = 'retired', "finished_at" = now(), "lease_expires_at" = NULL
WHERE d."state" IN ('queued', 'claimed', 'running')
  AND d."trigger" = 't3_thread'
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
-- Turns that came only from retired work: their own kinds of turn, turns in a project's chat, and `/code` prompts sent
-- as a project (their brief asks for project tools that no longer exist).
UPDATE "dispatches" d
SET "state" = 'cancelled', "cancel_reason" = 'cancelled', "error" = 'retired', "finished_at" = now(), "lease_expires_at" = NULL
WHERE d."state" IN ('queued', 'claimed', 'running')
  AND (
    d."trigger" IN ('council', 'delegation', 'project', 'code_kinds')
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
          AND (
            strpos(e."payload" ->> 'brief', 'project_start') > 0
            OR strpos(e."payload" ->> 'brief', 'project_roadmap') > 0
          )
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
