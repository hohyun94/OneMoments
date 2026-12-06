ALTER TABLE "devices" DROP CONSTRAINT "devices_idle_timeout_chk";--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_idle_timeout_chk";--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_idle_timeout_chk" CHECK ("devices"."idle_timeout_seconds" between 60 and 14400);--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_idle_timeout_chk" CHECK ("sessions"."idle_timeout_seconds" is null or ("sessions"."idle_timeout_seconds" between 60 and 14400));