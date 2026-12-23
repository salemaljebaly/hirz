CREATE TABLE "certificate_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"certificate_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"settings" jsonb NOT NULL,
	"sealed" "bytea",
	"place" text NOT NULL,
	"address" text,
	"state" text DEFAULT 'waiting' NOT NULL,
	"problem" text,
	"placed" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"replaces" boolean DEFAULT false NOT NULL,
	"busy_until" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"reported_at" timestamp with time zone,
	"next_try_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_deliveries_orgId_place_unique" UNIQUE("org_id","place")
);
--> statement-breakpoint
ALTER TABLE "certificate_deliveries" ADD CONSTRAINT "certificate_deliveries_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_deliveries" ADD CONSTRAINT "certificate_deliveries_org_id_certificate_id_certificates_org_id_id_fk" FOREIGN KEY ("org_id","certificate_id") REFERENCES "public"."certificates"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_deliveries" ADD CONSTRAINT "certificate_deliveries_org_id_connection_id_connections_org_id_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."connections"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "certificate_deliveries_project_id_index" ON "certificate_deliveries" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "certificate_deliveries_certificate_id_index" ON "certificate_deliveries" USING btree ("certificate_id");--> statement-breakpoint
CREATE INDEX "certificate_deliveries_connection_id_index" ON "certificate_deliveries" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "certificate_deliveries_next_try_at_index" ON "certificate_deliveries" USING btree ("next_try_at") WHERE next_try_at is not null;