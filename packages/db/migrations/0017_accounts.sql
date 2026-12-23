CREATE TABLE "account_searches" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"name" text NOT NULL,
	"days" integer NOT NULL,
	"next_look_at" timestamp with time zone DEFAULT now(),
	"busy_until" timestamp with time zone,
	"last_look_at" timestamp with time zone,
	"problem" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_searches_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "account_searches_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "account_session_parts" (
	"org_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"sealed" "bytea" NOT NULL,
	CONSTRAINT "account_session_parts_session_id_number_pk" PRIMARY KEY("session_id","number")
);
--> statement-breakpoint
CREATE TABLE "account_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"account_id" uuid,
	"account_name" text NOT NULL,
	"kind" text NOT NULL,
	"environment" text NOT NULL,
	"path" text NOT NULL,
	"principal_kind" text NOT NULL,
	"principal_id" text NOT NULL,
	"holder_kind" text NOT NULL,
	"holder_id" text NOT NULL,
	"holder_name" text NOT NULL,
	"token_id" text,
	"reason" text,
	"token_hash" text NOT NULL,
	"rules" jsonb NOT NULL,
	"held" "bytea",
	"shown" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"streams" integer DEFAULT 0 NOT NULL,
	"parts" integer DEFAULT 0 NOT NULL,
	"bytes" bigint DEFAULT 0 NOT NULL,
	"commands" integer DEFAULT 0 NOT NULL,
	"refused" integer DEFAULT 0 NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_why" text,
	"ended_by" text,
	"owes" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"credential" text DEFAULT 'none' NOT NULL,
	"keep_until" timestamp with time zone,
	"recorded" boolean DEFAULT true NOT NULL,
	CONSTRAINT "account_sessions_tokenHash_unique" UNIQUE("token_hash"),
	CONSTRAINT "account_sessions_state" CHECK ("account_sessions"."state" in ('active', 'ended')),
	CONSTRAINT "account_sessions_ended" CHECK (("account_sessions"."state" = 'ended') = ("account_sessions"."ended_at" is not null) and ("account_sessions"."state" = 'ended') = ("account_sessions"."ended_why" is not null)),
	CONSTRAINT "account_sessions_credential" CHECK ("account_sessions"."credential" in ('none', 'changing', 'changed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "account_templates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rules" jsonb NOT NULL,
	"usual" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_templates_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "account_templates_orgId_projectId_id_unique" UNIQUE("org_id","project_id","id")
);
--> statement-breakpoint
CREATE TABLE "found_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"search_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"about" text NOT NULL,
	"strong" boolean NOT NULL,
	"enabled" boolean NOT NULL,
	"service" boolean NOT NULL,
	"changed_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"gone_at" timestamp with time zone,
	CONSTRAINT "found_accounts_searchId_externalId_unique" UNIQUE("search_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "logins" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"path" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"kind" text NOT NULL,
	"settings" jsonb NOT NULL,
	"reads" text[] NOT NULL,
	"gateway_id" uuid,
	"template_id" uuid NOT NULL,
	"works" boolean,
	"problem" text,
	"checked_at" timestamp with time zone,
	"next_check_at" timestamp with time zone DEFAULT now(),
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "logins_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "logins_orgId_projectId_id_unique" UNIQUE("org_id","project_id","id")
);
--> statement-breakpoint
ALTER TABLE "account_searches" ADD CONSTRAINT "account_searches_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_searches" ADD CONSTRAINT "account_searches_org_id_connection_id_connections_org_id_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."connections"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_session_parts" ADD CONSTRAINT "account_session_parts_session_id_account_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."account_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_sessions" ADD CONSTRAINT "account_sessions_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_sessions" ADD CONSTRAINT "account_sessions_account_id_logins_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."logins"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_templates" ADD CONSTRAINT "account_templates_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "found_accounts" ADD CONSTRAINT "found_accounts_org_id_search_id_account_searches_org_id_id_fk" FOREIGN KEY ("org_id","search_id") REFERENCES "public"."account_searches"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "logins" ADD CONSTRAINT "logins_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "logins" ADD CONSTRAINT "logins_org_id_project_id_environment_id_environments_org_id_project_id_id_fk" FOREIGN KEY ("org_id","project_id","environment_id") REFERENCES "public"."environments"("org_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "logins" ADD CONSTRAINT "logins_org_id_gateway_id_gateways_org_id_id_fk" FOREIGN KEY ("org_id","gateway_id") REFERENCES "public"."gateways"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "logins" ADD CONSTRAINT "logins_org_id_project_id_template_id_account_templates_org_id_project_id_id_fk" FOREIGN KEY ("org_id","project_id","template_id") REFERENCES "public"."account_templates"("org_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_searches_connection_id_index" ON "account_searches" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "account_searches_next_look_at_index" ON "account_searches" USING btree ("next_look_at");--> statement-breakpoint
CREATE INDEX "account_sessions_org_id_id_index" ON "account_sessions" USING btree ("org_id","id");--> statement-breakpoint
CREATE INDEX "account_sessions_project_id_id_index" ON "account_sessions" USING btree ("project_id","id");--> statement-breakpoint
CREATE INDEX "account_sessions_account_id_index" ON "account_sessions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "account_sessions_ends_at_index" ON "account_sessions" USING btree ("ends_at") WHERE state = 'active';--> statement-breakpoint
CREATE INDEX "account_sessions_ended_at_index" ON "account_sessions" USING btree ("ended_at") WHERE credential = 'changing';--> statement-breakpoint
CREATE INDEX "account_sessions_keep_until_index" ON "account_sessions" USING btree ("keep_until") WHERE recorded;--> statement-breakpoint
CREATE UNIQUE INDEX "account_templates_project_id_index" ON "account_templates" USING btree ("project_id") WHERE usual;--> statement-breakpoint
CREATE INDEX "found_accounts_search_id_id_index" ON "found_accounts" USING btree ("search_id","id");--> statement-breakpoint
CREATE INDEX "logins_gateway_id_index" ON "logins" USING btree ("gateway_id");--> statement-breakpoint
CREATE INDEX "logins_template_id_index" ON "logins" USING btree ("template_id");--> statement-breakpoint
CREATE INDEX "logins_environment_id_index" ON "logins" USING btree ("environment_id");--> statement-breakpoint
CREATE INDEX "logins_next_check_at_index" ON "logins" USING btree ("next_check_at");