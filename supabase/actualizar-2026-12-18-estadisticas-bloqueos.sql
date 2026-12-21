-- Reporte agregado sin cambiar ventas, bloqueos existentes ni caja.
-- Aplicar después de la migración de operación de boletería.
begin;

create index if not exists bol_seat_blocks_blocked_at_idx
  on public.bol_seat_blocks (blocked_at);

create or replace function public.bol_block_stats(p_from date, p_to date)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'SESION:Tu sesión venció.'; end if;
  if not coalesce(public.has_perm('boleteria.ventas'), false) then
    raise exception 'PERMISO:No podés consultar las estadísticas de bloqueos.';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'DATOS:Elegí un período válido.';
  end if;

  return coalesce((
    with limpio as (
      select nullif(btrim(regexp_replace(b.reason, '[[:space:]]+', ' ', 'g')), '') as motivo, b.released_at
      from public.bol_seat_blocks b
      where b.blocked_at >= (p_from::timestamp at time zone 'America/Argentina/Jujuy')
        and b.blocked_at < ((p_to + 1)::timestamp at time zone 'America/Argentina/Jujuy')
    ), grupos as (
      select upper(motivo) as clave, min(motivo) as texto, count(*) as blocked, count(released_at) as released
      from limpio
      group by upper(motivo)
    )
    select jsonb_agg(jsonb_build_object(
      'reason', case when clave in ('ABONO DOCENTE', 'BEGUP', 'DISCAPACIDAD') then clave else texto end,
      'blocked', blocked, 'released', released
    ) order by blocked desc, clave nulls last)
    from grupos
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.bol_block_stats(date, date) from public, anon, authenticated;
grant execute on function public.bol_block_stats(date, date) to authenticated;

commit;
