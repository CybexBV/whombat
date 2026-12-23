CREATE TABLE "security_findings" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"severity" text NOT NULL,
	"exploited" boolean NOT NULL,
	"fixed" text,
	"advisories" jsonb NOT NULL,
	"targets" jsonb NOT NULL,
	"state" text NOT NULL,
	"verdict" text,
	"urgent" boolean DEFAULT false NOT NULL,
	"why" text,
	"judged" jsonb,
	"dispatch_id" text,
	"ref" text,
	"tries" integer DEFAULT 0 NOT NULL,
	"told_at" timestamp with time zone,
	"research_id" text,
	"conversation_id" text,
	"thread_root_id" text,
	"ignored_at" timestamp with time zone,
	"ignored" jsonb,
	"found_at" timestamp with time zone NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"gone_at" timestamp with time zone,
	CONSTRAINT "security_findings_state" CHECK ("security_findings"."state" IN ('open', 'checking', 'judged'))
);
--> statement-breakpoint
CREATE TABLE "security_passes" (
	"burrow_id" text PRIMARY KEY NOT NULL,
	"read_at" timestamp with time zone,
	"failed_since" timestamp with time zone,
	"places" jsonb NOT NULL,
	"passed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "security_findings" ADD CONSTRAINT "security_findings_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_passes" ADD CONSTRAINT "security_passes_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "security_findings_live_key" ON "security_findings" USING btree ("burrow_id","key") WHERE "security_findings"."gone_at" is null;--> statement-breakpoint
CREATE INDEX "security_findings_dispatch_idx" ON "security_findings" USING btree ("dispatch_id");
