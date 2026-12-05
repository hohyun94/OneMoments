CREATE TABLE "location_point_keys" (
	"point_id" uuid NOT NULL,
	"recipient_device_id" uuid NOT NULL,
	"ephemeral_public_key" text,
	"ratchet_public_key" text,
	"previous_chain_length" integer,
	"message_number" integer,
	"sender_identity_public_key" text,
	"signed_pre_key_id" text,
	"one_time_pre_key_id" text,
	"wrapped_key" text,
	"wrap_nonce" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "location_point_keys_point_id_recipient_device_id_pk" PRIMARY KEY("point_id","recipient_device_id")
);
--> statement-breakpoint
CREATE TABLE "location_points" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"share_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"author_device_id" uuid NOT NULL,
	"author_signing_public_key" text NOT NULL,
	"client_point_id" uuid NOT NULL,
	"ciphertext" text NOT NULL,
	"nonce" text NOT NULL,
	"signature" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "location_share_viewers" (
	"share_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "location_share_viewers_share_id_user_id_pk" PRIMARY KEY("share_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "location_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"label" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "location_point_keys" ADD CONSTRAINT "location_point_keys_point_id_location_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."location_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_point_keys" ADD CONSTRAINT "location_point_keys_recipient_device_id_devices_id_fk" FOREIGN KEY ("recipient_device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_points" ADD CONSTRAINT "location_points_share_id_location_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."location_shares"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_points" ADD CONSTRAINT "location_points_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_points" ADD CONSTRAINT "location_points_author_device_id_devices_id_fk" FOREIGN KEY ("author_device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_share_viewers" ADD CONSTRAINT "location_share_viewers_share_id_location_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."location_shares"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_share_viewers" ADD CONSTRAINT "location_share_viewers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_shares" ADD CONSTRAINT "location_shares_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "location_points_client_uq" ON "location_points" USING btree ("author_user_id","client_point_id");--> statement-breakpoint
CREATE INDEX "location_points_share_created_idx" ON "location_points" USING btree ("share_id","created_at");--> statement-breakpoint
CREATE INDEX "location_share_viewers_user_idx" ON "location_share_viewers" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "location_shares_owner_idx" ON "location_shares" USING btree ("owner_user_id");