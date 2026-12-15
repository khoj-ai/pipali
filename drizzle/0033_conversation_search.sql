CREATE TABLE "conversation_search" (
	"conversation_id" uuid NOT NULL,
	"step_id" integer NOT NULL,
	"message" text NOT NULL,
	"folded" text GENERATED ALWAYS AS (lower(message)) STORED NOT NULL,
	CONSTRAINT "conversation_search_conversation_id_step_id_pk" PRIMARY KEY("conversation_id","step_id")
);
--> statement-breakpoint
ALTER TABLE "conversation_search" ADD CONSTRAINT "conversation_search_conversation_id_step_id_conversation_step_conversation_id_step_id_fk" FOREIGN KEY ("conversation_id","step_id") REFERENCES "public"."conversation_step"("conversation_id","step_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "conversation_search" ALTER COLUMN "folded" SET STORAGE EXTERNAL;
--> statement-breakpoint
-- The message search reads from a step: what a user wrote or an agent answered, never a tool call or a compaction summary
CREATE FUNCTION "conversation_step_search_text"("source" text, "step" jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
	SELECT CASE
		WHEN ("source" = 'user' OR ("source" = 'agent' AND NOT "step" ? 'tool_calls'))
			AND NOT coalesce("step"->'extra' ? 'is_compaction', false)
		THEN nullif("step"->>'message', '')
	END
$$;
--> statement-breakpoint
CREATE FUNCTION "conversation_step_index_search"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	searchable text := "conversation_step_search_text"(NEW."source", NEW."step");
BEGIN
	IF searchable IS NULL THEN
		DELETE FROM "conversation_search" WHERE "conversation_id" = NEW."conversation_id" AND "step_id" = NEW."step_id";
	ELSE
		INSERT INTO "conversation_search" ("conversation_id", "step_id", "message")
		VALUES (NEW."conversation_id", NEW."step_id", searchable)
		ON CONFLICT ("conversation_id", "step_id") DO UPDATE SET "message" = excluded."message";
	END IF;
	RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "conversation_step_index_search" AFTER INSERT OR UPDATE OF "source", "step" ON "conversation_step"
	FOR EACH ROW EXECUTE FUNCTION "conversation_step_index_search"();
--> statement-breakpoint
INSERT INTO "conversation_search" ("conversation_id", "step_id", "message")
SELECT "conversation_id", "step_id", "conversation_step_search_text"("source", "step") FROM "conversation_step"
WHERE "conversation_step_search_text"("source", "step") IS NOT NULL;
