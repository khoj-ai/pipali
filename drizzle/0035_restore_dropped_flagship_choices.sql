-- An app before 0.14 clears a choice when the platform stops listing its model, as it does for the
-- individual Flagship models. Those choices move to Auto, else Flagship, rather than follow the
-- user's default. This runs only if no individual Flagship model is left, so the app dropped them.
-- Otherwise model sync moves the choices itself.

-- Older apps aren't listed Flagship itself, so without Auto it is added here. Model sync fills it in.
INSERT INTO "chat_model" ("name", "friendly_name", "model_type", "tier", "ai_model_api_id")
SELECT 'pipali:flagship', 'Flagship', 'openai', 'flagship', "a"."id" FROM "ai_model_api" "a"
WHERE "a"."kind" = 'platform' AND NOT EXISTS (
	SELECT 1 FROM "chat_model" "m" WHERE "m"."ai_model_api_id" = "a"."id" AND "m"."tier" = 'flagship'
);--> statement-breakpoint
WITH "successor" AS (
	SELECT "m"."id", "m"."ai_model_api_id" || '/' AS "platform" FROM "chat_model" "m"
	JOIN "ai_model_api" "a" ON "a"."id" = "m"."ai_model_api_id" AND "a"."kind" = 'platform'
	WHERE "m"."name" IN ('pipali:auto', 'pipali:flagship') AND NOT EXISTS (
		SELECT 1 FROM "chat_model" "other"
		WHERE "other"."ai_model_api_id" = "a"."id" AND "other"."tier" = 'flagship' AND "other"."name" NOT LIKE 'pipali:%'
	)
	ORDER BY "m"."name" LIMIT 1
), "restored" AS (
	UPDATE "conversation" "c" SET "chat_model_id" = "s"."id" FROM "successor" "s"
	WHERE "c"."chat_model_id" IS NULL AND CASE
		-- Every chat has a model, so one without lost it. Replies name their model since 0.13. Before,
		-- it could have been a local model, unless there are none. Those chats stay off the platform.
		WHEN "c"."automation_id" IS NULL THEN coalesce(
			(SELECT "step"->'extra'->>'raw_output_model' FROM "conversation_step" WHERE "conversation_id" = "c"."id"
				AND "step"->'extra'->>'raw_output_model' IS NOT NULL ORDER BY "step_id" DESC LIMIT 1) LIKE "s"."platform" || '%',
			NOT EXISTS (SELECT 1 FROM "ai_model_api" WHERE "kind" <> 'platform')
		)
		-- A routine without a model can also follow the default. It had its own if it ran on a model that is
		-- gone after the user last set their default. It moves if that default is not Flagship.
		ELSE EXISTS (
			SELECT 1 FROM "user_chat_model" "d" JOIN "chat_model" "m" ON "m"."id" = "d"."model_id"
			JOIN "conversation_step" "run" ON "run"."conversation_id" = "c"."id" AND "run"."timestamp" > "d"."updated_at"
			WHERE "d"."user_id" = "c"."user_id" AND "m"."tier" IS DISTINCT FROM 'flagship'
				AND "run"."step"->'extra'->>'raw_output_model' LIKE "s"."platform" || '%'
				AND NOT EXISTS (
					SELECT 1 FROM "chat_model" "listed" WHERE "s"."platform" || "listed"."name" = "run"."step"->'extra'->>'raw_output_model'
				)
		)
	END
	RETURNING "c"."automation_id", "c"."chat_model_id"
)
UPDATE "automation" SET "chat_model_id" = "restored"."chat_model_id" FROM "restored"
WHERE "automation"."id" = "restored"."automation_id" AND "automation"."chat_model_id" IS NULL;
