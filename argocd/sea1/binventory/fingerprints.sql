WITH relations AS (
    SELECT schemaname, tablename,
           CASE WHEN schemaname = 'public' THEN
               CASE tablename
                   WHEN 'households' THEN 'id = ' || :home
                   WHEN 'members' THEN 'household_id = ' || :home
                   WHEN 'codes' THEN 'household_id = ' || :home
                   ELSE 'false'
               END
               ELSE (schemaname = :'schema' AND tablename NOT IN ('factory_logins', 'saved_requests'))::text
           END AS restored
    FROM pg_tables WHERE schemaname IN ('public', 'binventory') OR schemaname ~ '^household_[0-9]+$'
)
SELECT format($sql$
    SELECT %L, count(*), encode(sha256(coalesce(string_agg(d, ''::bytea ORDER BY d), ''::bytea)), 'hex')
    FROM (SELECT sha256(convert_to((%s)::text, 'UTF8')) AS d FROM %s r WHERE %s) rows
    $sql$, schemaname || '.' || tablename,
    CASE WHEN tablename = 'households' AND :'group' = 'preserved' THEN
             format('CASE WHEN id = %s THEN to_jsonb(r) - ''name'' - ''country'' ELSE to_jsonb(r) END', :home)
         WHEN tablename = 'households' THEN 'jsonb_build_array(id, name, country)'
         WHEN :'group' = 'donor' AND tablename = 'print_computers' THEN 'to_jsonb(r) || ''{"connection":null}''::jsonb'
         WHEN :'group' = 'donor' AND tablename = 'print_jobs' THEN
             'CASE WHEN state IN (''waiting'',''printing'') THEN to_jsonb(r) || ''{"state":"cancelled"}''::jsonb ELSE to_jsonb(r) END'
         ELSE 'to_jsonb(r)' END,
    CASE WHEN :'group' = 'donor' AND tablename = 'codes' THEN 'pg_temp.reserved'
         ELSE format('%I.%I', schemaname, tablename) END,
    CASE WHEN :'group' = 'preserved' AND tablename = 'households' THEN 'true'
         WHEN :'group' = 'donor' AND tablename IN ('pending_files', 'assistant_uploads') THEN 'false'
         WHEN :'group' = 'preserved' THEN 'NOT (' || restored || ')'
         ELSE restored END)
FROM relations
WHERE CASE WHEN :'group' = 'preserved' THEN restored <> 'true' ELSE restored <> 'false' END
ORDER BY schemaname, tablename \gexec
