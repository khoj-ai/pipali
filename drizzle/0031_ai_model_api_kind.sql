CREATE TYPE "public"."ai_model_api_kind" AS ENUM('platform', 'open_responses');--> statement-breakpoint
ALTER TABLE "ai_model_api" ADD COLUMN "kind" "ai_model_api_kind" DEFAULT 'open_responses' NOT NULL;--> statement-breakpoint
UPDATE "ai_model_api" SET "kind" = 'platform' WHERE "name" = 'Pipali';
