create function public.reserve_bianca_message(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  rec public.access_codes%rowtype;
begin
  select * into rec from public.access_codes where code = p_code for update;
  if not found then return jsonb_build_object('status', 'invalid'); end if;
  if not rec.active then return jsonb_build_object('status', 'inactive'); end if;
  if current_date >= rec.reset_date then
    update public.access_codes
      set messages_used = 0,
          reset_date = (date_trunc('month', current_date) + interval '1 month')::date
      where code = p_code
      returning * into rec;
  end if;
  if rec.messages_used >= rec.messages_limit then
    return jsonb_build_object('status', 'limit', 'used', rec.messages_used,
      'limit', rec.messages_limit, 'reset_date', rec.reset_date);
  end if;
  update public.access_codes set messages_used = messages_used + 1
    where code = p_code returning * into rec;
  return jsonb_build_object('status', 'ok', 'used', rec.messages_used,
    'limit', rec.messages_limit, 'reset_date', rec.reset_date, 'tier', rec.tier);
end
$$;
revoke all on function public.reserve_bianca_message(text) from public, anon, authenticated;
grant execute on function public.reserve_bianca_message(text) to service_role;

create function public.release_bianca_message(p_code text, p_reset_date date)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.access_codes set messages_used = messages_used - 1
    where code = p_code and reset_date = p_reset_date and messages_used > 0;
  return found;
end
$$;
revoke all on function public.release_bianca_message(text, date) from public, anon, authenticated;
grant execute on function public.release_bianca_message(text, date) to service_role;
