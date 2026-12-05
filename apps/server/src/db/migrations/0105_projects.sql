CREATE TABLE "project_launches" (
	"request_id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"project_id" text NOT NULL,
	"milestone_id" text NOT NULL,
	"stage" text NOT NULL,
	"attempt" integer NOT NULL,
	"kind" text NOT NULL,
	"connection_id" text NOT NULL,
	"credential_version" integer NOT NULL,
	"state" text DEFAULT 'sent' NOT NULL,
	"call" jsonb NOT NULL,
	"thread_id" text,
	"sent_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"title" text NOT NULL,
	"plan_id" text,
	"conversation_id" text NOT NULL,
	"thread_root_id" text,
	"agent_id" text NOT NULL,
	"person_id" text NOT NULL,
	"connection_id" text,
	"t3_project_id" text,
	"repo" text,
	"state" text DEFAULT 'interview' NOT NULL,
	"paused_why" text,
	"paused_from" text,
	"brief" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fingerprint" text,
	"approval" jsonb,
	"sensitive" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"milestones" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"nudges" integer DEFAULT 0 NOT NULL,
	"day" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "project_launches" ADD CONSTRAINT "project_launches_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_launches" ADD CONSTRAINT "project_launches_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_launches" ADD CONSTRAINT "project_launches_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_agent_id_principals_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_person_id_principals_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_launches_project_idx" ON "project_launches" USING btree ("project_id","sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "project_launches_thread_idx" ON "project_launches" USING btree ("connection_id","thread_id") WHERE "project_launches"."thread_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "projects_plan_idx" ON "projects" USING btree ("plan_id") WHERE "projects"."plan_id" is not null;--> statement-breakpoint
CREATE INDEX "projects_open_idx" ON "projects" USING btree ("burrow_id") WHERE "projects"."ended_at" is null;