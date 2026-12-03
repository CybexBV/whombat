CREATE TABLE "finance_milestones" (
	"key" text PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_bank_lines" ADD COLUMN "waiting_since" timestamp with time zone;
--> statement-breakpoint
INSERT INTO "finance_milestones" ("key", "at") VALUES ('c1_answers', now()) ON CONFLICT ("key") DO NOTHING;
