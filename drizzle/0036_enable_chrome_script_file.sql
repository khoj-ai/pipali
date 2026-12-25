-- evaluate_script_file joins the default Chrome tools. Only a list still equal to the old defaults
-- gets it, in any order: an edited list is the user's own choice, and an empty one already allows every tool.
UPDATE "mcp_server" SET "enabled_tools" = "enabled_tools" || '["evaluate_script_file"]'::jsonb
FROM (SELECT '["click","close_page","drag","evaluate_script","fill","fill_form","handle_dialog","hover","list_pages","navigate_page","new_page","press_key","select_page","take_screenshot","take_snapshot","upload_file","wait_for"]'::jsonb AS "tools") AS "old_defaults"
WHERE "name" = 'chrome-browser' AND "enabled_tools" @> "tools" AND "enabled_tools" <@ "tools";
