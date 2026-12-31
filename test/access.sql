-- Disposable PostgreSQL cluster only. No Supabase connection or credentials.
\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role;
\ir ../supabase/migrations/20261222214111_create_bianca_access_codes.sql
\ir ../supabase/migrations/20261222220421_atomic_bianca_message_quota.sql
\ir ../supabase/migrations/20261225205900_validate_bianca_code.sql

insert into public.access_codes(code,tier,active,messages_limit,reset_date) values
 ('SYNTHETIC-ACTIVE','basic',true,1,current_date+7),
 ('SYNTHETIC-PAUSED','pro',false,5,current_date+7);

do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    if has_function_privilege(role_name,'public.validate_bianca_code(text)','execute')
       or has_function_privilege(role_name,'public.reserve_bianca_message(text)','execute')
       or has_function_privilege(role_name,'public.release_bianca_message(text,date)','execute')
       or has_table_privilege(role_name,'public.access_codes','select,insert,update,delete') then
      raise exception 'Unexpected client privileges for %', role_name;
    end if;
  end loop;
end $$;

set local role service_role;
do $$
declare
  k constant text := 'SYNTHETIC-ACTIVE';
  receipt jsonb;
begin
  if public.validate_bianca_code(k) is distinct from '{"status":"ok","tier":"basic"}'::jsonb
     or public.validate_bianca_code('SYNTHETIC-PAUSED') is distinct from '{"status":"inactive"}'::jsonb
     or public.validate_bianca_code('SYNTHETIC-ABSENT') is distinct from '{"status":"invalid"}'::jsonb then
    raise exception 'Unexpected validation response';
  end if;
  receipt := public.reserve_bianca_message(k);
  if receipt->>'status' is distinct from 'ok' or receipt->>'used' is distinct from '1'
     or receipt->>'reset_date' is distinct from (current_date+7)::text then
    raise exception 'Validation consumed quota or first reservation failed';
  end if;
  if public.release_bianca_message(k,current_date+1) is distinct from false then
    raise exception 'Wrong period refunded';
  end if;
  if public.reserve_bianca_message(k)->>'status' is distinct from 'limit' then
    raise exception 'Limit not enforced';
  end if;
  if public.validate_bianca_code(k) is distinct from
     jsonb_build_object('status','limit','reset_date',current_date+7) then
    raise exception 'Exhausted code permitted during intake';
  end if;
  if public.release_bianca_message(k,current_date+7) is distinct from true then
    raise exception 'Refund failed';
  end if;
  if public.reserve_bianca_message(k)->>'status' is distinct from 'ok' then
    raise exception 'Refund did not restore quota';
  end if;
end $$;
rollback;
