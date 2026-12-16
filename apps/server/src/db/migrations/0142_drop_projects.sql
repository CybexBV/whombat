-- What Projects, Software development, Whombat's council and checklists left in the database goes: their tables, the
-- columns that marked their work on tables that stay, and the project chats (John, 2026-12-16). Every release since
-- 0141 reads and writes none of it, so a box rolled back to one keeps working; a release from before 0141 reads these
-- tables, so the floors are 0141 and such a release is refused instead of starting and failing (compat.json).
--
-- First the work a box rolled back from 0141 to the release before may have made meanwhile ends, as 0141 ended it:
-- while the marks it is told by are still here. A wake whose watches are all retired work's is marked when it failed,
-- so that a Try again still knows it as retired work's (`runtime/retired.ts`), and ends when it waits or runs, with the
-- Try agains and carried-on turns that go back to it. A wake that also serves a kept watch stays.
UPDATE "dispatches" d
SET "error" = 'retired'
WHERE d."state" = 'failed'
  AND d."error" IS DISTINCT FROM 'retired'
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
-- The watches of councils, checklists, threads handed over in the Projects place and project chats.
DELETE FROM "t3_watches" w
WHERE w."council_id" IS NOT NULL
  OR w."delegation_task_id" IS NOT NULL
  OR w."handed" = true
  OR EXISTS (
    SELECT 1 FROM "conversations" c WHERE c."id" = w."conversation_id" AND c."task_key" LIKE 'code-project:%'
  );
--> statement-breakpoint
-- A project's roadmap, and any plan in a project chat, shows as a closed plan: its open steps are cancelled.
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
WHERE (
    p."id" IN (SELECT "plan_id" FROM "projects" WHERE "plan_id" IS NOT NULL)
    OR p."conversation_id" IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%')
  )
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p."steps") s WHERE s ->> 'state' NOT IN ('done', 'cancelled')
  );
--> statement-breakpoint
-- The project chats go, with what was said in them: their messages with their reactions, files, inbox rows and search
-- entries, and everyone's read markers there; the rows that hang off a chat or its threads (watches, launches, thread
-- markers and titles, followed tasks) go with it by their foreign keys. What the rest of Whombat keeps of work done
-- from there stays, ended: turns (what they used counts in Spend), asks with their numbers, plans and runs. Every list
-- reads only the Whombat's conversations, so none of it shows anywhere, as it didn't while the chats were hidden.
UPDATE "dispatches"
SET "state" = 'cancelled', "cancel_reason" = 'cancelled', "error" = 'retired', "finished_at" = now(), "lease_expires_at" = NULL
WHERE "state" IN ('queued', 'claimed', 'running')
  AND "conversation_id" IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%');
--> statement-breakpoint
UPDATE "approvals" a
SET "state" = 'declined', "decided_by_id" = a."requester_id", "decided_at" = now(), "updated_at" = now()
WHERE a."state" = 'pending'
  AND a."conversation_id" IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%');
--> statement-breakpoint
UPDATE "agent_schedules"
SET "status" = 'ended', "ended_reason" = 'cancelled', "next_at" = NULL, "updated_at" = now()
WHERE "status" <> 'ended'
  AND "conversation_id" IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%');
--> statement-breakpoint
DELETE FROM "reactions"
WHERE "message_id" IN (
  SELECT m."id" FROM "messages" m JOIN "conversations" c ON c."id" = m."conversation_id"
  WHERE c."task_key" LIKE 'code-project:%'
);
--> statement-breakpoint
DELETE FROM "notifications" n
WHERE n."message_id" IN (
    SELECT m."id" FROM "messages" m JOIN "conversations" c ON c."id" = m."conversation_id"
    WHERE c."task_key" LIKE 'code-project:%'
  )
  OR (n."link" ->> 'messageId') IN (
    SELECT m."id" FROM "messages" m JOIN "conversations" c ON c."id" = m."conversation_id"
    WHERE c."task_key" LIKE 'code-project:%'
  )
  OR (n."link" ->> 'conversationId') IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%');
--> statement-breakpoint
DELETE FROM "search_documents"
WHERE "conversation_id" IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%');
--> statement-breakpoint
-- The files' rows; the hourly sweep removes every stored file no row names any more (`files/service.ts`).
DELETE FROM "attachments"
WHERE "conversation_id" IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%')
  OR "message_id" IN (
    SELECT m."id" FROM "messages" m JOIN "conversations" c ON c."id" = m."conversation_id"
    WHERE c."task_key" LIKE 'code-project:%'
  );
--> statement-breakpoint
DELETE FROM "read_states"
WHERE "conversation_id" IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%');
--> statement-breakpoint
DELETE FROM "messages"
WHERE "conversation_id" IN (SELECT "id" FROM "conversations" WHERE "task_key" LIKE 'code-project:%');
--> statement-breakpoint
DELETE FROM "conversations" WHERE "task_key" LIKE 'code-project:%';
--> statement-breakpoint
-- The schema: the foreign keys into the tables that go first (a table dropped with CASCADE would take them along, and
-- their own drop would then fail), then the tables, then the columns.
ALTER TABLE "t3_watches" DROP CONSTRAINT "t3_watches_council_id_councils_id_fk";
--> statement-breakpoint
ALTER TABLE "t3_watches" DROP CONSTRAINT "t3_watches_delegation_task_id_delegation_tasks_id_fk";
--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP CONSTRAINT "code_project_threads_code_project_id_code_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP CONSTRAINT "code_project_threads_handed_by_principals_id_fk";
--> statement-breakpoint
ALTER TABLE "code_project_settles" DROP CONSTRAINT "code_project_settles_code_project_id_code_projects_id_fk";
--> statement-breakpoint
DROP TABLE "projects" CASCADE;--> statement-breakpoint
DROP TABLE "project_launches" CASCADE;--> statement-breakpoint
DROP TABLE "project_shots" CASCADE;--> statement-breakpoint
DROP TABLE "council_members" CASCADE;--> statement-breakpoint
DROP TABLE "council_shots" CASCADE;--> statement-breakpoint
DROP TABLE "council_setups" CASCADE;--> statement-breakpoint
DROP TABLE "delegation_shots" CASCADE;--> statement-breakpoint
DROP TABLE "delegation_tasks" CASCADE;--> statement-breakpoint
DROP TABLE "delegations" CASCADE;--> statement-breakpoint
DROP TABLE "councils" CASCADE;--> statement-breakpoint
DROP TABLE "code_projects" CASCADE;--> statement-breakpoint
DROP TABLE "repo_changes" CASCADE;--> statement-breakpoint
DROP TABLE "repo_days" CASCADE;--> statement-breakpoint
DROP TABLE "project_visits" CASCADE;--> statement-breakpoint
DROP TABLE "project_morning" CASCADE;--> statement-breakpoint
-- Who started a thread stays; what the Projects place kept on it goes, and its check keeps only the origin.
ALTER TABLE "code_project_threads" DROP CONSTRAINT "code_project_threads_kind";--> statement-breakpoint
DROP INDEX "code_project_threads_project_idx";--> statement-breakpoint
DROP INDEX "code_project_threads_handed_idx";--> statement-breakpoint
DROP INDEX "code_project_threads_look_idx";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "code_project_id";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "state";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "handed_at";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "handed_by";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "handed_how";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "taken_back_at";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "sends";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "work_kind";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "quiet_reason";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "quiet_since";--> statement-breakpoint
ALTER TABLE "code_project_threads" DROP COLUMN "settle_look_at";--> statement-breakpoint
ALTER TABLE "code_project_threads" ADD CONSTRAINT "code_project_threads_origin" CHECK ("code_project_threads"."origin" in ('whombat', 'person', 'other_agent'));--> statement-breakpoint
ALTER TABLE "code_project_settles" DROP COLUMN "code_project_id";--> statement-breakpoint
ALTER TABLE "t3_watches" DROP COLUMN "council_id";--> statement-breakpoint
ALTER TABLE "t3_watches" DROP COLUMN "delegation_task_id";--> statement-breakpoint
ALTER TABLE "t3_watches" DROP COLUMN "handed";--> statement-breakpoint
ALTER TABLE "messages" DROP COLUMN "moved_card";--> statement-breakpoint
ALTER TABLE "messages" DROP COLUMN "earlier_card";--> statement-breakpoint
ALTER TABLE "burrows" DROP COLUMN "projects";--> statement-breakpoint
ALTER TABLE "burrows" DROP COLUMN "software";--> statement-breakpoint
ALTER TABLE "burrows" DROP COLUMN "software_setup";
