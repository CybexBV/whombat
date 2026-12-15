CREATE TABLE "code_projects" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"t3_project_id" text NOT NULL,
	"name" text NOT NULL,
	"folder" text,
	"repo" text,
	"github_repo_id" bigint,
	"own_threads" boolean DEFAULT false NOT NULL,
	"overrides" jsonb,
	"chat_conversation_id" text,
	"hidden_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_project_threads" (
	"connection_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"code_project_id" text,
	"t3_project_id" text,
	"origin" text NOT NULL,
	"parent_thread_id" text,
	"state" text DEFAULT 'shown' NOT NULL,
	"handed_at" timestamp with time zone,
	"handed_by" text,
	"handed_how" text,
	"taken_back_at" timestamp with time zone,
	"sends" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"title" text,
	"work_kind" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"quiet_reason" text,
	"quiet_since" timestamp with time zone,
	"settle_look_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "code_project_threads_pk" PRIMARY KEY("connection_id","thread_id"),
	CONSTRAINT "code_project_threads_kind" CHECK ("code_project_threads"."origin" in ('whombat', 'person', 'other_agent') and "code_project_threads"."state" in ('shown', 'handed') and ("code_project_threads"."state" = 'shown' or "code_project_threads"."handed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "code_project_settles" (
	"connection_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"code_project_id" text,
	"title" text NOT NULL,
	"origin" text NOT NULL,
	"why" text NOT NULL,
	"source" text NOT NULL,
	"mode" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "code_project_settles_pk" PRIMARY KEY("connection_id","thread_id"),
	CONSTRAINT "code_project_settles_mode" CHECK ("code_project_settles"."mode" in ('settled', 'would'))
);
--> statement-breakpoint
CREATE TABLE "code_project_tasks" (
	"connection_id" text NOT NULL,
	"task_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "code_project_tasks_pk" PRIMARY KEY("connection_id","task_id")
);
--> statement-breakpoint
CREATE TABLE "repo_changes" (
	"burrow_id" text NOT NULL,
	"github_repo_id" bigint NOT NULL,
	"sha" text NOT NULL,
	"repo" text NOT NULL,
	"landed_at" timestamp with time zone NOT NULL,
	"title" text NOT NULL,
	"pr_number" integer,
	"pr_title" text,
	"branch" text,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"paths" jsonb,
	"paths_more" integer DEFAULT 0 NOT NULL,
	"whats_new" text,
	"kind" text,
	"kind_from" text,
	"kind_tries" integer DEFAULT 0 NOT NULL,
	"kind_dispatch_id" text,
	"kind_tried_at" timestamp with time zone,
	"runtime" boolean,
	"beta_at" timestamp with time zone,
	"beta_version" text,
	"read_at" timestamp with time zone NOT NULL,
	CONSTRAINT "repo_changes_pk" PRIMARY KEY("burrow_id","github_repo_id","sha")
);
--> statement-breakpoint
CREATE TABLE "repo_days" (
	"burrow_id" text NOT NULL,
	"github_repo_id" bigint NOT NULL,
	"day" text NOT NULL,
	"time_zone" text NOT NULL,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"complete" boolean DEFAULT false NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	CONSTRAINT "repo_days_pk" PRIMARY KEY("burrow_id","github_repo_id","day")
);
--> statement-breakpoint
ALTER TABLE "code_projects" ADD CONSTRAINT "code_projects_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_projects" ADD CONSTRAINT "code_projects_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_projects" ADD CONSTRAINT "code_projects_chat_conversation_id_conversations_id_fk" FOREIGN KEY ("chat_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_threads" ADD CONSTRAINT "code_project_threads_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_threads" ADD CONSTRAINT "code_project_threads_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_threads" ADD CONSTRAINT "code_project_threads_code_project_id_code_projects_id_fk" FOREIGN KEY ("code_project_id") REFERENCES "public"."code_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_threads" ADD CONSTRAINT "code_project_threads_handed_by_principals_id_fk" FOREIGN KEY ("handed_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_settles" ADD CONSTRAINT "code_project_settles_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_settles" ADD CONSTRAINT "code_project_settles_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_settles" ADD CONSTRAINT "code_project_settles_code_project_id_code_projects_id_fk" FOREIGN KEY ("code_project_id") REFERENCES "public"."code_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_tasks" ADD CONSTRAINT "code_project_tasks_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_project_tasks" ADD CONSTRAINT "code_project_tasks_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_changes" ADD CONSTRAINT "repo_changes_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_days" ADD CONSTRAINT "repo_days_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "code_projects_t3_idx" ON "code_projects" USING btree ("connection_id","t3_project_id");--> statement-breakpoint
CREATE INDEX "code_projects_burrow_idx" ON "code_projects" USING btree ("burrow_id");--> statement-breakpoint
CREATE INDEX "code_project_threads_project_idx" ON "code_project_threads" USING btree ("code_project_id");--> statement-breakpoint
CREATE INDEX "code_project_threads_handed_idx" ON "code_project_threads" USING btree ("burrow_id") WHERE "code_project_threads"."state" = 'handed';--> statement-breakpoint
CREATE INDEX "code_project_threads_look_idx" ON "code_project_threads" USING btree ("settle_look_at") WHERE "code_project_threads"."settled_at" is null and "code_project_threads"."origin" <> 'whombat';--> statement-breakpoint
CREATE INDEX "code_project_settles_at_idx" ON "code_project_settles" USING btree ("burrow_id","at");--> statement-breakpoint
CREATE INDEX "repo_changes_landed_idx" ON "repo_changes" USING btree ("burrow_id","github_repo_id","landed_at");--> statement-breakpoint
CREATE INDEX "repo_changes_pending_idx" ON "repo_changes" USING btree ("burrow_id") WHERE "repo_changes"."kind" is null;--> statement-breakpoint
CREATE INDEX "repo_changes_dispatch_idx" ON "repo_changes" USING btree ("kind_dispatch_id") WHERE "repo_changes"."kind_dispatch_id" is not null;--> statement-breakpoint
ALTER TABLE "t3_watches" ADD COLUMN "handed" boolean DEFAULT false NOT NULL;
