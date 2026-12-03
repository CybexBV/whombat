ALTER TABLE "finance_differences" ADD COLUMN "explained_ours" bigint;
--> statement-breakpoint
ALTER TABLE "finance_differences" ADD COLUMN "explained_theirs" bigint;
--> statement-breakpoint
UPDATE "finance_differences"
SET "explained_ours" = "ours", "explained_theirs" = "theirs"
WHERE "status" = 'explained' AND "explanation" IS NOT NULL AND "ours" <> "theirs";
