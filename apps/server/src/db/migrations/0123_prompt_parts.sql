CREATE TABLE "prompt_parts" (
	"burrow_id" text NOT NULL,
	"project_id" text NOT NULL,
	"parts" jsonb,
	"looked_at" timestamp with time zone,
	"looking_since" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "prompt_parts_burrow_id_project_id_pk" PRIMARY KEY("burrow_id","project_id")
);
--> statement-breakpoint
ALTER TABLE "prompt_parts" ADD CONSTRAINT "prompt_parts_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;