CREATE TABLE "server_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"actor_id" text NOT NULL,
	"actor_name" text NOT NULL,
	"action" text NOT NULL,
	"target" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "server_people" (
	"user_id" text PRIMARY KEY NOT NULL,
	"administrator" boolean DEFAULT false NOT NULL,
	"blocked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_people_one" CHECK (not ("server_people"."administrator" and "server_people"."blocked_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "machine_methods" DROP CONSTRAINT "machine_methods_template_id_machine_templates_id_fk";
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "state" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "state_reason" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "state_since" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "server_events_at_index" ON "server_events" USING btree ("at");--> statement-breakpoint
ALTER TABLE "machine_methods" ADD CONSTRAINT "machine_methods_template_id_machine_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."machine_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_state" CHECK ("organizations"."state" in ('open','suspended','closed'));