ALTER TABLE "certificate_authorities" DROP CONSTRAINT "certificate_authorities_connection_id_connections_id_fk";
--> statement-breakpoint
ALTER TABLE "certificate_authorities" DROP CONSTRAINT "certificate_authorities_org_id_parent_id_certificate_authorities_org_id_id_fk";
--> statement-breakpoint
ALTER TABLE "certificate_profiles" DROP CONSTRAINT "certificate_profiles_org_id_authority_id_certificate_authorities_org_id_id_fk";
--> statement-breakpoint
ALTER TABLE "certificate_searches" DROP CONSTRAINT "certificate_searches_gateway_id_gateways_id_fk";
--> statement-breakpoint
ALTER TABLE "certificate_searches" DROP CONSTRAINT "certificate_searches_connection_id_connections_id_fk";
--> statement-breakpoint
ALTER TABLE "certificate_authorities" ADD CONSTRAINT "certificate_authorities_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_authorities" ADD CONSTRAINT "certificate_authorities_org_id_parent_id_certificate_authorities_org_id_id_fk" FOREIGN KEY ("org_id","parent_id") REFERENCES "public"."certificate_authorities"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_profiles" ADD CONSTRAINT "certificate_profiles_org_id_authority_id_certificate_authorities_org_id_id_fk" FOREIGN KEY ("org_id","authority_id") REFERENCES "public"."certificate_authorities"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_searches" ADD CONSTRAINT "certificate_searches_gateway_id_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_searches" ADD CONSTRAINT "certificate_searches_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;