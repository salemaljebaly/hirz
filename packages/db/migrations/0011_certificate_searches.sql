CREATE TABLE "certificate_places" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"search_id" uuid NOT NULL,
	"certificate_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"place" text NOT NULL,
	"server_name" text DEFAULT '' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_places_searchId_place_serverName_certificateId_version_unique" UNIQUE("search_id","place","server_name","certificate_id","version")
);
--> statement-breakpoint
CREATE TABLE "certificate_searches" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"settings" jsonb NOT NULL,
	"gateway_id" uuid,
	"connection_id" uuid,
	"every_hours" integer,
	"next_run_at" timestamp with time zone,
	"busy_until" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"looked" integer DEFAULT 0 NOT NULL,
	"problem" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_searches_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "certificate_searches_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "certificate_places" ADD CONSTRAINT "certificate_places_org_id_search_id_certificate_searches_org_id_id_fk" FOREIGN KEY ("org_id","search_id") REFERENCES "public"."certificate_searches"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_places" ADD CONSTRAINT "certificate_places_certificate_id_version_certificate_versions_certificate_id_version_fk" FOREIGN KEY ("certificate_id","version") REFERENCES "public"."certificate_versions"("certificate_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_searches" ADD CONSTRAINT "certificate_searches_gateway_id_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_searches" ADD CONSTRAINT "certificate_searches_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_searches" ADD CONSTRAINT "certificate_searches_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "certificate_places_certificate_id_version_index" ON "certificate_places" USING btree ("certificate_id","version");--> statement-breakpoint
CREATE INDEX "certificate_searches_gateway_id_index" ON "certificate_searches" USING btree ("gateway_id");--> statement-breakpoint
CREATE INDEX "certificate_searches_connection_id_index" ON "certificate_searches" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "certificate_searches_next_run_at_index" ON "certificate_searches" USING btree ("next_run_at") WHERE next_run_at is not null;