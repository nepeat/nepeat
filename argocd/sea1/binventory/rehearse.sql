BEGIN;
INSERT INTO public.households (name, created_at, country)
VALUES ('Newer workshop', (extract(epoch FROM now()) * 1000)::bigint, 'Canada')
RETURNING id AS other, 'household_' || id AS other_schema \gset
INSERT INTO public.members (household_id, user_id, role, joined_at)
SELECT :other, user_id, 'owner', (extract(epoch FROM now()) * 1000)::bigint
FROM public.members WHERE household_id = :home AND role = 'owner' ORDER BY user_id LIMIT 1;
CREATE SCHEMA :"other_schema";
SELECT format('CREATE TABLE %I.%I (LIKE %I.%I INCLUDING ALL)', :'other_schema', tablename, :'schema', tablename)
FROM pg_tables WHERE schemaname = :'schema' ORDER BY tablename \gexec
INSERT INTO :"other_schema".migrations SELECT * FROM :"schema".migrations;
CREATE TRIGGER keep_code AFTER INSERT ON :"other_schema".things FOR EACH ROW EXECUTE FUNCTION public.keep_code(:'other');
INSERT INTO :"other_schema".things (id, code, type, name, portable, created_at, last_seen_at)
VALUES ('m7z2qkabcdefghijklmnopqrst', 'ITM-0001', 'asset', 'Blue mallet', 1, 1, 1);
INSERT INTO :"other_schema".files (id, thing_id, thing, kind, name, content_type, size, created_at)
SELECT '00000000-0000-4000-8000-000000000001', id, code, 'photo', 'Mallet', 'image/png', 6, 1 FROM :"other_schema".things;
UPDATE public.logins SET last_used_at = last_used_at + 1
WHERE user_id IN (SELECT user_id FROM public.members WHERE household_id = :other);
UPDATE :"schema".things SET description = 'Overwritten on the candidate';
DELETE FROM :"schema".files;
CREATE TEMP TABLE point_codes (LIKE public.codes) ON COMMIT DROP;
COPY point_codes FROM '/work/point-codes';
DELETE FROM public.codes WHERE household_id = :home AND short_id IN (SELECT short_id FROM point_codes);
DELETE FROM public.members WHERE household_id = :home;
UPDATE public.households SET name = 'Changed by mistake', country = 'France' WHERE id = :home;
COMMIT;
SELECT :other;
