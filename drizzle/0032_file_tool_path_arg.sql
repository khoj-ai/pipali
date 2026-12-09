-- write_file and edit_file take `path`, like the other file tools, where they once took `file_path`
UPDATE "conversation_step" SET "step" = jsonb_set("step", '{tool_calls}', (
	SELECT jsonb_agg(
		CASE WHEN tool_call->>'function_name' IN ('write_file', 'edit_file') AND tool_call->'arguments'->'file_path' IS NOT NULL
			THEN jsonb_set(tool_call, '{arguments}', ((tool_call->'arguments') - 'file_path') || jsonb_build_object('path', tool_call->'arguments'->'file_path'))
			ELSE tool_call
		END ORDER BY idx)
	FROM jsonb_array_elements("step"->'tool_calls') WITH ORDINALITY AS calls(tool_call, idx)
))
WHERE jsonb_typeof("step"->'tool_calls') = 'array' AND EXISTS (
	SELECT 1 FROM jsonb_array_elements("step"->'tool_calls') AS calls(tool_call)
	WHERE tool_call->>'function_name' IN ('write_file', 'edit_file') AND tool_call->'arguments'->'file_path' IS NOT NULL
);--> statement-breakpoint
-- The model's own output replays in place of the tool calls above. Its arguments are JSON text, which may not parse.
UPDATE "conversation_step" SET "step" = jsonb_set("step", '{extra,raw_output}', (
	SELECT jsonb_agg(
		CASE WHEN jsonb_typeof(args) = 'object' AND args ? 'file_path'
			THEN jsonb_set(item, '{arguments}', to_jsonb(((args - 'file_path') || jsonb_build_object('path', args->'file_path'))::text))
			ELSE item
		END ORDER BY idx)
	FROM jsonb_array_elements("step"->'extra'->'raw_output') WITH ORDINALITY AS items(item, idx),
	LATERAL (SELECT CASE
		WHEN item->>'type' = 'function_call' AND item->>'name' IN ('write_file', 'edit_file') AND pg_input_is_valid(item->>'arguments', 'jsonb')
		THEN (item->>'arguments')::jsonb
	END AS args) AS parsed
))
WHERE jsonb_typeof("step"->'extra'->'raw_output') = 'array' AND EXISTS (
	SELECT 1 FROM jsonb_array_elements("step"->'extra'->'raw_output') AS items(item)
	WHERE item->>'type' = 'function_call' AND item->>'name' IN ('write_file', 'edit_file') AND item->>'arguments' LIKE '%"file_path"%'
);
