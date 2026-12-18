-- GEMINI_API_KEY and ANTHROPIC_API_KEY once seeded these providers. Off the platform
-- the app speaks only the Responses API, which neither vendor's API serves.
UPDATE "conversation" SET "chat_model_id" = NULL WHERE "chat_model_id" IN (
	SELECT "chat_model"."id" FROM "chat_model"
	JOIN "ai_model_api" ON "chat_model"."ai_model_api_id" = "ai_model_api"."id"
	WHERE "ai_model_api"."name" IN ('Google Gemini', 'Anthropic') AND "ai_model_api"."api_base_url" IS NULL
);--> statement-breakpoint
DELETE FROM "ai_model_api" WHERE "name" IN ('Google Gemini', 'Anthropic') AND "api_base_url" IS NULL;
