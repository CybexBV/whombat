CREATE TABLE "finance_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"rgs_code" text,
	"default_vat_code" text,
	"role" text,
	"active_from" date,
	"active_until" date,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_admin_changes" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"version" integer NOT NULL,
	"effective_from" date,
	"changed" jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"by" text
);
--> statement-breakpoint
CREATE TABLE "finance_administrations" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"name" text NOT NULL,
	"legal_name" text NOT NULL,
	"legal_form" text,
	"country" text NOT NULL,
	"registration_id" text,
	"vat_id" text,
	"vat_tax_number" text,
	"trade_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"addresses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"former_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"base_currency" text DEFAULT 'EUR' NOT NULL,
	"fiscal_year_start_month" integer DEFAULT 1 NOT NULL,
	"start_date" date NOT NULL,
	"vat_period" text NOT NULL,
	"ledger_of_record" jsonb DEFAULT '{"kind":"whombat"}'::jsonb NOT NULL,
	"official_filer" text NOT NULL,
	"official_filer_note" text,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_administrations_fiscal_month" CHECK ("finance_administrations"."fiscal_year_start_month" between 1 and 12)
);
--> statement-breakpoint
CREATE TABLE "finance_bank_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"iban" text NOT NULL,
	"name" text NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"account_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_bank_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"statement_id" text NOT NULL,
	"bank_account_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"booking_date" date NOT NULL,
	"value_date" date,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"counterparty_name" text,
	"counterparty_iban" text,
	"description" text DEFAULT '' NOT NULL,
	"end_to_end_id" text,
	"bank_ref" text,
	"line_hash" text NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"proposal_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_bank_statements" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"bank_account_id" text NOT NULL,
	"document_id" text NOT NULL,
	"statement_ref" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"opening_balance" bigint NOT NULL,
	"closing_balance" bigint NOT NULL,
	"currency" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_counterparties" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"name" text NOT NULL,
	"name_norm" text NOT NULL,
	"vat_id" text,
	"registration_id" text,
	"ibans" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"country" text,
	"default_account_code" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"default_vat_code" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_differences" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"period_key" text NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"ours" bigint NOT NULL,
	"theirs" bigint NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"explanation" text,
	"explained_at" timestamp with time zone,
	"explained_by" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_document_pages" (
	"burrow_id" text NOT NULL,
	"document_id" text NOT NULL,
	"page" integer NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_document_pages_pk" PRIMARY KEY("document_id","page")
);
--> statement-breakpoint
CREATE TABLE "finance_document_sources" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"document_id" text NOT NULL,
	"source" text NOT NULL,
	"source_ref" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"sha256" text NOT NULL,
	"size" bigint NOT NULL,
	"media_type" text NOT NULL,
	"original_name" text NOT NULL,
	"path" text NOT NULL,
	"first_source" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"text_extracted" boolean DEFAULT false NOT NULL,
	"page_count" integer,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_dossier_documents" (
	"burrow_id" text NOT NULL,
	"dossier_id" text NOT NULL,
	"document_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_dossier_documents_pk" PRIMARY KEY("dossier_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "finance_dossiers" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"fields" jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"counterparty_id" text,
	"invoice_number_norm" text,
	"routing" jsonb,
	"related_dossier_id" text,
	"duplicate_of" text,
	"extractor_version" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"posting_id" text,
	"number" integer NOT NULL,
	"entry_date" date NOT NULL,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"reverses_entry_id" text,
	"import_id" text,
	"at" timestamp with time zone NOT NULL,
	"by" text
);
--> statement-breakpoint
CREATE TABLE "finance_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"kind" text NOT NULL,
	"document_id" text NOT NULL,
	"target" text NOT NULL,
	"status" text NOT NULL,
	"preview" jsonb,
	"progress" jsonb DEFAULT '{"done":0,"total":0}'::jsonb NOT NULL,
	"summary" jsonb,
	"error" jsonb,
	"created_by" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "finance_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"line_no" integer NOT NULL,
	"account_id" text NOT NULL,
	"debit" bigint DEFAULT 0 NOT NULL,
	"credit" bigint DEFAULT 0 NOT NULL,
	"description" text NOT NULL,
	"vat_code" text,
	"vat_rate" text,
	"vat_base" bigint,
	"source_currency" text,
	"source_amount" bigint,
	"fx_rate" text,
	"fx_source" text,
	"counterparty_id" text,
	"item_ref" text,
	"document_id" text,
	"bank_line_id" text,
	CONSTRAINT "finance_lines_one_side" CHECK ("finance_lines"."debit" >= 0 and "finance_lines"."credit" >= 0 and ("finance_lines"."debit" = 0 or "finance_lines"."credit" = 0))
);
--> statement-breakpoint
CREATE TABLE "finance_mail_items" (
	"burrow_id" text NOT NULL,
	"source_id" text NOT NULL,
	"message_id" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"document_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_mail_items_pk" PRIMARY KEY("source_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "finance_mail_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"provider" text NOT NULL,
	"folder_id" text NOT NULL,
	"folder_name" text NOT NULL,
	"admin_ids" jsonb NOT NULL,
	"active_from" date NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"cursor" jsonb,
	"last_attempt_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"error" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_module" (
	"burrow_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"changed_by" text
);
--> statement-breakpoint
CREATE TABLE "finance_payroll_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"provider" text NOT NULL,
	"run_ref" text NOT NULL,
	"period_key" text NOT NULL,
	"import_id" text NOT NULL,
	"proposal_id" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_periods" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"status" text NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"closed_by" text,
	"reopened_at" timestamp with time zone,
	"reopened_by" text,
	"reason" text,
	CONSTRAINT "finance_periods_pk" PRIMARY KEY("admin_id","starts_on"),
	CONSTRAINT "finance_periods_range" CHECK ("finance_periods"."ends_on" >= "finance_periods"."starts_on")
);
--> statement-breakpoint
CREATE TABLE "finance_postings" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"proposal_id" text,
	"proposal_version" integer,
	"ledger_kind" text NOT NULL,
	"ledger_ref" text,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"receipt" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"dossier_id" text,
	"bank_line_id" text,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"entry_date" date NOT NULL,
	"description" text NOT NULL,
	"counterparty_id" text,
	"invoice_number" text,
	"lines" jsonb NOT NULL,
	"made_by" text NOT NULL,
	"approved_snapshot" jsonb,
	"approved_at" timestamp with time zone,
	"approved_by" text,
	"decision_ref" text,
	"entry_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_questions" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"dossier_id" text,
	"admin_id" text,
	"reason" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"dossier_version" integer,
	"answer" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"answered_by" text
);
--> statement-breakpoint
CREATE TABLE "finance_reference_balances" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"import_id" text,
	"period_end" date NOT NULL,
	"account_code" text NOT NULL,
	"account_name" text,
	"rgs_code" text,
	"balance" bigint NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_reference_balances_pk" PRIMARY KEY("admin_id","period_end","account_code")
);
--> statement-breakpoint
CREATE TABLE "finance_reference_vat" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"period_key" text NOT NULL,
	"rubric" text NOT NULL,
	"base" bigint,
	"vat" bigint,
	"source" text NOT NULL,
	"import_id" text,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" text,
	CONSTRAINT "finance_reference_vat_pk" PRIMARY KEY("admin_id","period_key","rubric")
);
--> statement-breakpoint
CREATE TABLE "finance_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"person_id" text NOT NULL,
	"name" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text,
	"admin_id" text,
	"purpose" text NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"document_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"stored_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_admin_changes" ADD CONSTRAINT "finance_admin_changes_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_admin_changes" ADD CONSTRAINT "finance_admin_changes_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_admin_changes" ADD CONSTRAINT "finance_admin_changes_by_principals_id_fk" FOREIGN KEY ("by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD CONSTRAINT "finance_administrations_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_accounts" ADD CONSTRAINT "finance_bank_accounts_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_accounts" ADD CONSTRAINT "finance_bank_accounts_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_accounts" ADD CONSTRAINT "finance_bank_accounts_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_lines" ADD CONSTRAINT "finance_bank_lines_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_lines" ADD CONSTRAINT "finance_bank_lines_statement_id_finance_bank_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."finance_bank_statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_lines" ADD CONSTRAINT "finance_bank_lines_bank_account_id_finance_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."finance_bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_lines" ADD CONSTRAINT "finance_bank_lines_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD CONSTRAINT "finance_bank_statements_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD CONSTRAINT "finance_bank_statements_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD CONSTRAINT "finance_bank_statements_bank_account_id_finance_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."finance_bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD CONSTRAINT "finance_bank_statements_document_id_finance_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."finance_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_counterparties" ADD CONSTRAINT "finance_counterparties_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_differences" ADD CONSTRAINT "finance_differences_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_differences" ADD CONSTRAINT "finance_differences_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_differences" ADD CONSTRAINT "finance_differences_explained_by_principals_id_fk" FOREIGN KEY ("explained_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_document_pages" ADD CONSTRAINT "finance_document_pages_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_document_pages" ADD CONSTRAINT "finance_document_pages_document_id_finance_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."finance_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_document_sources" ADD CONSTRAINT "finance_document_sources_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_document_sources" ADD CONSTRAINT "finance_document_sources_document_id_finance_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."finance_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_documents" ADD CONSTRAINT "finance_documents_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_dossier_documents" ADD CONSTRAINT "finance_dossier_documents_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_dossier_documents" ADD CONSTRAINT "finance_dossier_documents_dossier_id_finance_dossiers_id_fk" FOREIGN KEY ("dossier_id") REFERENCES "public"."finance_dossiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_dossier_documents" ADD CONSTRAINT "finance_dossier_documents_document_id_finance_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."finance_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_dossiers" ADD CONSTRAINT "finance_dossiers_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_dossiers" ADD CONSTRAINT "finance_dossiers_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_dossiers" ADD CONSTRAINT "finance_dossiers_counterparty_id_finance_counterparties_id_fk" FOREIGN KEY ("counterparty_id") REFERENCES "public"."finance_counterparties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_posting_id_finance_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."finance_postings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_imports" ADD CONSTRAINT "finance_imports_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_imports" ADD CONSTRAINT "finance_imports_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_imports" ADD CONSTRAINT "finance_imports_document_id_finance_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."finance_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_imports" ADD CONSTRAINT "finance_imports_created_by_principals_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_lines" ADD CONSTRAINT "finance_lines_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_lines" ADD CONSTRAINT "finance_lines_entry_id_finance_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."finance_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_lines" ADD CONSTRAINT "finance_lines_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_lines" ADD CONSTRAINT "finance_lines_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_mail_items" ADD CONSTRAINT "finance_mail_items_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_mail_items" ADD CONSTRAINT "finance_mail_items_source_id_finance_mail_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."finance_mail_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_mail_sources" ADD CONSTRAINT "finance_mail_sources_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_module" ADD CONSTRAINT "finance_module_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_module" ADD CONSTRAINT "finance_module_changed_by_principals_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_payroll_runs" ADD CONSTRAINT "finance_payroll_runs_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_payroll_runs" ADD CONSTRAINT "finance_payroll_runs_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_payroll_runs" ADD CONSTRAINT "finance_payroll_runs_import_id_finance_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."finance_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_payroll_runs" ADD CONSTRAINT "finance_payroll_runs_proposal_id_finance_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."finance_proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_periods" ADD CONSTRAINT "finance_periods_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_periods" ADD CONSTRAINT "finance_periods_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_periods" ADD CONSTRAINT "finance_periods_closed_by_principals_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_periods" ADD CONSTRAINT "finance_periods_reopened_by_principals_id_fk" FOREIGN KEY ("reopened_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_postings" ADD CONSTRAINT "finance_postings_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_postings" ADD CONSTRAINT "finance_postings_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_postings" ADD CONSTRAINT "finance_postings_proposal_id_finance_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."finance_proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD CONSTRAINT "finance_proposals_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD CONSTRAINT "finance_proposals_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD CONSTRAINT "finance_proposals_dossier_id_finance_dossiers_id_fk" FOREIGN KEY ("dossier_id") REFERENCES "public"."finance_dossiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD CONSTRAINT "finance_proposals_counterparty_id_finance_counterparties_id_fk" FOREIGN KEY ("counterparty_id") REFERENCES "public"."finance_counterparties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD CONSTRAINT "finance_proposals_approved_by_principals_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_questions" ADD CONSTRAINT "finance_questions_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_questions" ADD CONSTRAINT "finance_questions_dossier_id_finance_dossiers_id_fk" FOREIGN KEY ("dossier_id") REFERENCES "public"."finance_dossiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_questions" ADD CONSTRAINT "finance_questions_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_questions" ADD CONSTRAINT "finance_questions_answered_by_principals_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_reference_balances" ADD CONSTRAINT "finance_reference_balances_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_reference_balances" ADD CONSTRAINT "finance_reference_balances_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_reference_balances" ADD CONSTRAINT "finance_reference_balances_import_id_finance_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."finance_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_reference_vat" ADD CONSTRAINT "finance_reference_vat_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_reference_vat" ADD CONSTRAINT "finance_reference_vat_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_reference_vat" ADD CONSTRAINT "finance_reference_vat_import_id_finance_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."finance_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_reference_vat" ADD CONSTRAINT "finance_reference_vat_updated_by_principals_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_uploads" ADD CONSTRAINT "finance_uploads_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_uploads" ADD CONSTRAINT "finance_uploads_person_id_principals_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_uploads" ADD CONSTRAINT "finance_uploads_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_uploads" ADD CONSTRAINT "finance_uploads_document_id_finance_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."finance_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_accounts_code_idx" ON "finance_accounts" USING btree ("admin_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_accounts_role_idx" ON "finance_accounts" USING btree ("admin_id","role") WHERE "finance_accounts"."role" is not null and "finance_accounts"."role" <> 'bank';--> statement-breakpoint
CREATE INDEX "finance_admin_changes_admin_idx" ON "finance_admin_changes" USING btree ("admin_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_administrations_name_idx" ON "finance_administrations" USING btree ("burrow_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_bank_accounts_iban_idx" ON "finance_bank_accounts" USING btree ("burrow_id","iban");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_bank_lines_hash_idx" ON "finance_bank_lines" USING btree ("bank_account_id","line_hash");--> statement-breakpoint
CREATE INDEX "finance_bank_lines_list_idx" ON "finance_bank_lines" USING btree ("admin_id","status","booking_date");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_bank_statements_ref_idx" ON "finance_bank_statements" USING btree ("bank_account_id","statement_ref");--> statement-breakpoint
CREATE INDEX "finance_counterparties_vat_idx" ON "finance_counterparties" USING btree ("burrow_id","vat_id") WHERE "finance_counterparties"."vat_id" is not null;--> statement-breakpoint
CREATE INDEX "finance_counterparties_registration_idx" ON "finance_counterparties" USING btree ("burrow_id","registration_id") WHERE "finance_counterparties"."registration_id" is not null;--> statement-breakpoint
CREATE INDEX "finance_counterparties_name_idx" ON "finance_counterparties" USING btree ("burrow_id","name_norm");--> statement-breakpoint
CREATE INDEX "finance_counterparties_ibans_idx" ON "finance_counterparties" USING gin ("ibans" jsonb_path_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "finance_differences_key_idx" ON "finance_differences" USING btree ("admin_id","period_key","scope","key");--> statement-breakpoint
CREATE INDEX "finance_document_sources_document_idx" ON "finance_document_sources" USING btree ("document_id","seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_documents_sha_idx" ON "finance_documents" USING btree ("burrow_id","sha256");--> statement-breakpoint
CREATE INDEX "finance_documents_received_idx" ON "finance_documents" USING btree ("burrow_id","received_at");--> statement-breakpoint
CREATE INDEX "finance_dossier_documents_document_idx" ON "finance_dossier_documents" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "finance_dossiers_list_idx" ON "finance_dossiers" USING btree ("burrow_id","status","created_at");--> statement-breakpoint
CREATE INDEX "finance_dossiers_admin_idx" ON "finance_dossiers" USING btree ("admin_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_dossiers_invoice_idx" ON "finance_dossiers" USING btree ("admin_id","counterparty_id","kind","invoice_number_norm") WHERE "finance_dossiers"."status" not in ('duplicate', 'not_invoice');--> statement-breakpoint
CREATE UNIQUE INDEX "finance_entries_number_idx" ON "finance_entries" USING btree ("admin_id","number");--> statement-breakpoint
CREATE INDEX "finance_entries_date_idx" ON "finance_entries" USING btree ("admin_id","entry_date","number");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_entries_reverses_idx" ON "finance_entries" USING btree ("reverses_entry_id") WHERE "finance_entries"."reverses_entry_id" is not null;--> statement-breakpoint
CREATE INDEX "finance_entries_import_idx" ON "finance_entries" USING btree ("import_id") WHERE "finance_entries"."import_id" is not null;--> statement-breakpoint
CREATE INDEX "finance_imports_admin_idx" ON "finance_imports" USING btree ("admin_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_lines_entry_idx" ON "finance_lines" USING btree ("entry_id","line_no");--> statement-breakpoint
CREATE INDEX "finance_lines_account_idx" ON "finance_lines" USING btree ("admin_id","account_id");--> statement-breakpoint
CREATE INDEX "finance_lines_item_idx" ON "finance_lines" USING btree ("admin_id","item_ref") WHERE "finance_lines"."item_ref" is not null;--> statement-breakpoint
CREATE INDEX "finance_mail_items_retry_idx" ON "finance_mail_items" USING btree ("next_attempt_at") WHERE "finance_mail_items"."status" = 'retry';--> statement-breakpoint
CREATE UNIQUE INDEX "finance_mail_sources_folder_idx" ON "finance_mail_sources" USING btree ("burrow_id","connection_id","folder_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_payroll_runs_ref_idx" ON "finance_payroll_runs" USING btree ("admin_id","provider","run_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_postings_key_idx" ON "finance_postings" USING btree ("burrow_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "finance_postings_proposal_idx" ON "finance_postings" USING btree ("proposal_id");--> statement-breakpoint
CREATE INDEX "finance_proposals_list_idx" ON "finance_proposals" USING btree ("admin_id","status","entry_date");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_proposals_dossier_draft_idx" ON "finance_proposals" USING btree ("dossier_id") WHERE "finance_proposals"."status" = 'draft' and "finance_proposals"."dossier_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_proposals_bank_line_draft_idx" ON "finance_proposals" USING btree ("bank_line_id") WHERE "finance_proposals"."status" = 'draft' and "finance_proposals"."bank_line_id" is not null;--> statement-breakpoint
CREATE INDEX "finance_questions_open_idx" ON "finance_questions" USING btree ("burrow_id","admin_id") WHERE "finance_questions"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "finance_questions_one_open_idx" ON "finance_questions" USING btree ("dossier_id","reason") WHERE "finance_questions"."status" = 'open';--> statement-breakpoint
CREATE INDEX "finance_uploads_burrow_idx" ON "finance_uploads" USING btree ("burrow_id","created_at");--> statement-breakpoint
-- Hand-written (docs/decisions/finance.md): the journal's guards. The ledger checks the same before it writes, so a
-- person sees a reason; these are for any path that forgets. A restore (pg_restore) creates triggers after the data,
-- so restored rows don't pass through them.
--
-- The journal is append-only: a posted entry is corrected by a reversal, never changed or removed.
CREATE FUNCTION public.finance_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege', HINT = 'A posted entry is corrected by a reversal, never changed or removed.';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER finance_entries_no_update_or_delete BEFORE UPDATE OR DELETE ON public.finance_entries FOR EACH ROW EXECUTE FUNCTION public.finance_append_only();
--> statement-breakpoint
CREATE TRIGGER finance_entries_no_truncate BEFORE TRUNCATE ON public.finance_entries FOR EACH STATEMENT EXECUTE FUNCTION public.finance_append_only();
--> statement-breakpoint
CREATE TRIGGER finance_lines_no_update_or_delete BEFORE UPDATE OR DELETE ON public.finance_lines FOR EACH ROW EXECUTE FUNCTION public.finance_append_only();
--> statement-breakpoint
CREATE TRIGGER finance_lines_no_truncate BEFORE TRUNCATE ON public.finance_lines FOR EACH STATEMENT EXECUTE FUNCTION public.finance_append_only();
--> statement-breakpoint
-- At commit, every entry written in the transaction has at least two lines, its debits equal its credits, and its
-- lines and their accounts belong to its administration. Deferred, so an entry and its lines can be written in turn.
CREATE FUNCTION public.finance_entry_balanced() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target text;
  line_count bigint;
  debits numeric;
  credits numeric;
  strangers bigint;
BEGIN
  IF TG_TABLE_NAME = 'finance_entries' THEN
    target := NEW.id;
  ELSE
    target := NEW.entry_id;
  END IF;
  SELECT count(l.id), coalesce(sum(l.debit), 0), coalesce(sum(l.credit), 0),
         count(l.id) FILTER (WHERE l.admin_id <> e.admin_id OR a.admin_id <> e.admin_id)
    INTO line_count, debits, credits, strangers
    FROM public.finance_entries e
    LEFT JOIN public.finance_lines l ON l.entry_id = e.id
    LEFT JOIN public.finance_accounts a ON a.id = l.account_id
   WHERE e.id = target;
  IF line_count < 2 THEN
    RAISE EXCEPTION 'finance entry % has % line(s): an entry needs at least two', target, line_count
      USING ERRCODE = 'check_violation';
  END IF;
  IF debits <> credits THEN
    RAISE EXCEPTION 'finance entry % does not balance: its debits and credits differ', target
      USING ERRCODE = 'check_violation';
  END IF;
  IF strangers > 0 THEN
    RAISE EXCEPTION 'finance entry % has lines or accounts of another administration', target
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER finance_entries_balanced AFTER INSERT ON public.finance_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.finance_entry_balanced();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER finance_lines_balanced AFTER INSERT ON public.finance_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.finance_entry_balanced();
--> statement-breakpoint
-- Nothing is booked in a closed month: an entry dated in one, or a line added to an entry dated in one, is refused.
CREATE FUNCTION public.finance_closed_period() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  entry_admin text;
  entry_day date;
BEGIN
  IF TG_TABLE_NAME = 'finance_entries' THEN
    entry_admin := NEW.admin_id;
    entry_day := NEW.entry_date;
  ELSE
    SELECT e.admin_id, e.entry_date INTO entry_admin, entry_day FROM public.finance_entries e WHERE e.id = NEW.entry_id;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.finance_periods p
     WHERE p.admin_id = entry_admin AND p.status = 'closed' AND entry_day BETWEEN p.starts_on AND p.ends_on
  ) THEN
    RAISE EXCEPTION 'finance entry dated % falls in a closed period', entry_day
      USING ERRCODE = 'check_violation', HINT = 'Reopen the month first.';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER finance_entries_closed_period BEFORE INSERT ON public.finance_entries FOR EACH ROW EXECUTE FUNCTION public.finance_closed_period();
--> statement-breakpoint
CREATE TRIGGER finance_lines_closed_period BEFORE INSERT ON public.finance_lines FOR EACH ROW EXECUTE FUNCTION public.finance_closed_period();
