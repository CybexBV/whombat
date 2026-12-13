CREATE TABLE "thread_titles" (
	"root_id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"title" text,
	"title_by" text,
	"titled_at" timestamp with time zone,
	"turn" text,
	"state" text NOT NULL,
	"dispatch_id" text,
	"tries" integer DEFAULT 0 NOT NULL,
	"due_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "thread_titles_by" CHECK (("thread_titles"."title" is null) = ("thread_titles"."title_by" is null)),
	CONSTRAINT "thread_titles_state" CHECK ("thread_titles"."state" in ('due', 'writing', 'after_reply', 'done', 'failed') and ("thread_titles"."title_by" is null or "thread_titles"."title_by" in ('auto', 'person')) and ("thread_titles"."turn" is null or "thread_titles"."turn" in ('first', 'again', 'refresh')))
);
--> statement-breakpoint
ALTER TABLE "thread_titles" ADD CONSTRAINT "thread_titles_root_id_messages_id_fk" FOREIGN KEY ("root_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_titles" ADD CONSTRAINT "thread_titles_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "thread_titles_open_idx" ON "thread_titles" USING btree ("burrow_id","state") WHERE "thread_titles"."state" in ('due', 'writing');--> statement-breakpoint
CREATE INDEX "thread_titles_dispatch_idx" ON "thread_titles" USING btree ("dispatch_id") WHERE "thread_titles"."dispatch_id" is not null;
