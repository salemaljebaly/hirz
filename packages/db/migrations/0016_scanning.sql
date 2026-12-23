CREATE TABLE "leaks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"rule" text NOT NULL,
	"title" text NOT NULL,
	"name" text,
	"path" text NOT NULL,
	"line" integer NOT NULL,
	"commit" text NOT NULL,
	"author" text NOT NULL,
	"committed_at" timestamp with time zone NOT NULL,
	"shown" text NOT NULL,
	"mark" "bytea" NOT NULL,
	"mark_of_file" "bytea" NOT NULL,
	"fingerprint" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"note" text,
	"closed_by" text,
	"closed_at" timestamp with time zone,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leaks_repositoryId_path_mark_unique" UNIQUE("repository_id","path","mark"),
	CONSTRAINT "leaks_state" CHECK ("leaks"."state" in ('open', 'changed', 'fine')),
	CONSTRAINT "leaks_closed" CHECK (("leaks"."state" = 'open') = ("leaks"."closed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "repositories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"heads" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"allowed" text[] DEFAULT '{}'::text[] NOT NULL,
	"commits" integer DEFAULT 0 NOT NULL,
	"partial" boolean DEFAULT false NOT NULL,
	"hook_id" text,
	"hook_hash" text,
	"hook_heard_at" timestamp with time zone,
	"told" boolean DEFAULT false NOT NULL,
	"next_look_at" timestamp with time zone,
	"busy_until" timestamp with time zone,
	"last_look_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"problem" text,
	"reported_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repositories_hookHash_unique" UNIQUE("hook_hash"),
	CONSTRAINT "repositories_projectId_connectionId_externalId_unique" UNIQUE("project_id","connection_id","external_id"),
	CONSTRAINT "repositories_orgId_projectId_id_unique" UNIQUE("org_id","project_id","id")
);
--> statement-breakpoint
ALTER TABLE "leaks" ADD CONSTRAINT "leaks_org_id_project_id_repository_id_repositories_org_id_project_id_id_fk" FOREIGN KEY ("org_id","project_id","repository_id") REFERENCES "public"."repositories"("org_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leaks_project_id_mark_index" ON "leaks" USING btree ("project_id","mark");--> statement-breakpoint
CREATE INDEX "leaks_project_id_state_id_index" ON "leaks" USING btree ("project_id","state","id");--> statement-breakpoint
CREATE INDEX "repositories_connection_id_index" ON "repositories" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "repositories_next_look_at_index" ON "repositories" USING btree ("next_look_at");