CREATE TABLE "project_shots" (
	"project_id" text NOT NULL,
	"milestone_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"view" text NOT NULL,
	"stage" text NOT NULL,
	"position" integer NOT NULL,
	"before_id" text,
	"after_id" text,
	"compare_id" text,
	"width" integer,
	"height" integer,
	"areas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"offered_to" text,
	"told_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "project_shots_pk" PRIMARY KEY("project_id","milestone_id","view")
);
--> statement-breakpoint
ALTER TABLE "project_shots" ADD CONSTRAINT "project_shots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shots" ADD CONSTRAINT "project_shots_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shots" ADD CONSTRAINT "project_shots_before_id_attachments_id_fk" FOREIGN KEY ("before_id") REFERENCES "public"."attachments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shots" ADD CONSTRAINT "project_shots_after_id_attachments_id_fk" FOREIGN KEY ("after_id") REFERENCES "public"."attachments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shots" ADD CONSTRAINT "project_shots_compare_id_attachments_id_fk" FOREIGN KEY ("compare_id") REFERENCES "public"."attachments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_shots_project_idx" ON "project_shots" USING btree ("project_id");