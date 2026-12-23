ALTER TABLE "certificate_authorities" ADD COLUMN "service" text;--> statement-breakpoint
ALTER TABLE "certificate_authorities" ADD COLUMN "dns_connection_id" uuid;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "days" integer;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "busy_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "problem" text;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "records" jsonb;--> statement-breakpoint
ALTER TABLE "certificate_authorities" ADD CONSTRAINT "certificate_authorities_dns_connection_id_connections_id_fk" FOREIGN KEY ("dns_connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "certificate_authorities_dns_connection_id_index" ON "certificate_authorities" USING btree ("dns_connection_id");--> statement-breakpoint
CREATE INDEX "certificate_versions_try_at_index" ON "certificate_versions" USING btree ("try_at") WHERE try_at is not null;