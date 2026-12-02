ALTER TABLE "attachments" ADD COLUMN "finance" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Hand-written (docs/decisions/finance.md): the files already on an assistant's Finance answer or Finance card carry
-- the mark of their own, so they stay the owner's when that message goes.
UPDATE "attachments" a SET "finance" = true
  FROM "messages" m
 WHERE m."id" = a."message_id" AND NOT a."finance"
   AND (m."finance"
        OR (m."card" ->> 'kind' = 'approval' AND EXISTS (
              SELECT 1 FROM "approvals" ap
               WHERE ap."id" = m."card" ->> 'approvalId'
                 AND ap."action" ->> 'type' = 'custom'
                 AND jsonb_typeof(ap."action" -> 'params' -> 'data' -> 'finance') = 'string')));
