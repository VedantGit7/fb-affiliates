-- Takes out what scripts/load/fill.sql made (every id starting "ld"), on a TEST database only.
--   psql "$DATABASE_URL" -f scripts/load/empty.sql
-- Daily totals are then rebuilt by staff (Reports › Rebuild) or the worker's nightly refresh.
\set ON_ERROR_STOP on
\timing on
delete from commissions where id like 'ldk\_%';
delete from events where id like 'lde%';
delete from traders where id like 'ldt\_%';
delete from clicks where id like 'ldc\_%';
delete from campaigns where id like 'ldcp\_%';
delete from affiliates where id like 'lda\_%';
delete from users where id like 'ldu\_%';
