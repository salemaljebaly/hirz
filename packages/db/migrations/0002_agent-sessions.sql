CREATE TABLE "agent_asks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"service_id" uuid,
	"service" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"digest" text NOT NULL,
	"sealed" "bytea" NOT NULL,
	"approvers" jsonb NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"note" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_asks_state" CHECK ("agent_asks"."state" in ('open','approved','refused','used','expired'))
);
--> statement-breakpoint
CREATE TABLE "agent_bundle_members" (
	"org_id" uuid NOT NULL,
	"bundle_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"principal_id" text NOT NULL,
	CONSTRAINT "agent_bundle_members_bundle_id_kind_principal_id_pk" PRIMARY KEY("bundle_id","kind","principal_id")
);
--> statement-breakpoint
CREATE TABLE "agent_bundle_services" (
	"org_id" uuid NOT NULL,
	"bundle_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	CONSTRAINT "agent_bundle_services_bundle_id_service_id_pk" PRIMARY KEY("bundle_id","service_id")
);
--> statement-breakpoint
CREATE TABLE "agent_bundle_skills" (
	"org_id" uuid NOT NULL,
	"bundle_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	CONSTRAINT "agent_bundle_skills_bundle_id_skill_id_pk" PRIMARY KEY("bundle_id","skill_id")
);
--> statement-breakpoint
CREATE TABLE "agent_bundles" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"elsewhere" text NOT NULL,
	"hosts" text[] NOT NULL,
	"variables" jsonb NOT NULL,
	"longest" integer NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_bundles_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "agent_bundles_orgId_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "agent_bundles_elsewhere" CHECK ("agent_bundles"."elsewhere" in ('refuse','open'))
);
--> statement-breakpoint
CREATE TABLE "agent_proxies" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"hash" text NOT NULL,
	"hint" text NOT NULL,
	"address" text,
	"version" text,
	"fingerprint" text,
	"seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_proxies_hash_unique" UNIQUE("hash"),
	CONSTRAINT "agent_proxies_orgId_name_unique" UNIQUE("org_id","name")
);
--> statement-breakpoint
CREATE TABLE "agent_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"service" text,
	"method" text NOT NULL,
	"target" text NOT NULL,
	"tool" text,
	"status" integer,
	"outcome" text NOT NULL,
	"reason" text,
	"ms" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_services" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"settings" jsonb NOT NULL,
	"variables" jsonb NOT NULL,
	"ask" jsonb,
	"hook" jsonb,
	"sealed" "bytea",
	"reads" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_services_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "agent_services_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"bundle_id" uuid,
	"bundle_name" text NOT NULL,
	"task" text NOT NULL,
	"services" uuid[],
	"key_hash" text NOT NULL,
	"held" "bytea",
	"requests" integer DEFAULT 0 NOT NULL,
	"refused" integer DEFAULT 0 NOT NULL,
	"seen_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_sessions_keyHash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "agent_skills" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"text" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_skills_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "agent_skills_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "tokens" DROP CONSTRAINT "tokens_kind";--> statement-breakpoint
ALTER TABLE "agent_asks" ADD CONSTRAINT "agent_asks_session_id_agent_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."agent_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_asks" ADD CONSTRAINT "agent_asks_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_bundle_members" ADD CONSTRAINT "agent_bundle_members_org_id_bundle_id_agent_bundles_org_id_id_fk" FOREIGN KEY ("org_id","bundle_id") REFERENCES "public"."agent_bundles"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_bundle_services" ADD CONSTRAINT "agent_bundle_services_org_id_bundle_id_agent_bundles_org_id_id_fk" FOREIGN KEY ("org_id","bundle_id") REFERENCES "public"."agent_bundles"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_bundle_services" ADD CONSTRAINT "agent_bundle_services_org_id_service_id_agent_services_org_id_id_fk" FOREIGN KEY ("org_id","service_id") REFERENCES "public"."agent_services"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_bundle_skills" ADD CONSTRAINT "agent_bundle_skills_org_id_bundle_id_agent_bundles_org_id_id_fk" FOREIGN KEY ("org_id","bundle_id") REFERENCES "public"."agent_bundles"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_bundle_skills" ADD CONSTRAINT "agent_bundle_skills_org_id_skill_id_agent_skills_org_id_id_fk" FOREIGN KEY ("org_id","skill_id") REFERENCES "public"."agent_skills"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_bundles" ADD CONSTRAINT "agent_bundles_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_proxies" ADD CONSTRAINT "agent_proxies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_session_id_agent_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."agent_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_services" ADD CONSTRAINT "agent_services_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_id_tokens_id_fk" FOREIGN KEY ("id") REFERENCES "public"."tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_bundle_id_agent_bundles_id_fk" FOREIGN KEY ("bundle_id") REFERENCES "public"."agent_bundles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD CONSTRAINT "agent_skills_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_asks_session_id_digest_index" ON "agent_asks" USING btree ("session_id","digest");--> statement-breakpoint
CREATE INDEX "agent_asks_project_id_state_index" ON "agent_asks" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "agent_bundle_members_principal_id_index" ON "agent_bundle_members" USING btree ("principal_id");--> statement-breakpoint
CREATE INDEX "agent_bundle_services_service_id_index" ON "agent_bundle_services" USING btree ("service_id");--> statement-breakpoint
CREATE INDEX "agent_bundle_skills_skill_id_index" ON "agent_bundle_skills" USING btree ("skill_id");--> statement-breakpoint
CREATE INDEX "agent_requests_session_id_id_index" ON "agent_requests" USING btree ("session_id","id");--> statement-breakpoint
CREATE INDEX "agent_requests_at_index" ON "agent_requests" USING btree ("at");--> statement-breakpoint
CREATE INDEX "agent_sessions_org_id_id_index" ON "agent_sessions" USING btree ("org_id","id");--> statement-breakpoint
CREATE INDEX "agent_sessions_project_id_id_index" ON "agent_sessions" USING btree ("project_id","id");--> statement-breakpoint
CREATE INDEX "agent_sessions_bundle_id_index" ON "agent_sessions" USING btree ("bundle_id");--> statement-breakpoint
ALTER TABLE "tokens" ADD CONSTRAINT "tokens_kind" CHECK ("tokens"."kind" in ('personal','machine','agent','oauth','refresh','session'));