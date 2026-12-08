ALTER TABLE "project_shots" DROP CONSTRAINT "project_shots_pk";
--> statement-breakpoint
ALTER TABLE "project_shots" ADD CONSTRAINT "project_shots_pk" PRIMARY KEY("project_id","milestone_id","stage","view");