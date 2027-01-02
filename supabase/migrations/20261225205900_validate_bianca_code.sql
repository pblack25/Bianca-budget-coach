-- Validate an access code without including it in a request URL.
-- Called only by the server with the service role.
create function public.validate_bianca_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  rec record;
begin
  select active, tier, messages_used, messages_limit, reset_date into rec
    from public.access_codes
    where code = p_code;
  if not found then
    return jsonb_build_object('status', 'invalid');
  end if;
  if not rec.active then
    return jsonb_build_object('status', 'inactive');
  end if;
  if rec.messages_used >= rec.messages_limit and current_date < rec.reset_date then
    return jsonb_build_object('status', 'limit', 'reset_date', rec.reset_date);
  end if;
  return jsonb_build_object('status', 'ok', 'tier', rec.tier);
end
$$;
revoke all on function public.validate_bianca_code(text) from public, anon, authenticated;
grant execute on function public.validate_bianca_code(text) to service_role;
