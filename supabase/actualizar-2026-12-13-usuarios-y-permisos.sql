-- =====================================================================================
--  PANAMERICANO · ACTUALIZACIÓN 2026-12-13: usuarios, perfiles y permisos para todas las aplicaciones
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--
--  Va DESPUÉS de los archivos que ya están en la base (actualizar-base.sql y los actualizar-2026-12-0x).
--  Se puede volver a ejecutar sin problema: no borra usuarios, perfiles, reservas, cobros ni contenido.
--
--  Qué trae:
--    · Un catálogo de permisos (qué se puede ver o hacer en cada aplicación y sección).
--    · Perfiles (roles) editables desde el ERP: cada perfil es un conjunto de permisos.
--    · Usuarios con uno o más perfiles, más permisos sueltos que se dan o se quitan a una persona.
--    · Las reglas de la base (RLS y funciones) pasan de "solo administradores" a "quien tenga el permiso".
--    · Un registro de cada cambio de usuarios y permisos (quién, cuándo, qué).
--
--  Lo que NO cambia:
--    · Los administradores que ya existen (tabla admins) siguen pudiendo TODO: pasan a llamarse
--      "administradores generales". Nada deja de funcionar para ellos.
--    · Los vendedores de boletería y los guardas siguen entrando igual a /boleteria y /guarda.
--
--  Documentación completa: docs/USUARIOS-Y-PERMISOS.md
-- =====================================================================================

-- 1) TABLAS ----------------------------------------------------------------------------------------

-- Catálogo de permisos. Cada permiso es algo que la base y las pantallas controlan.
-- requires: permisos que este necesita para tener sentido (se agregan solos al darlo).
create table if not exists public.acc_permissions (
  key      text primary key check (key ~ '^[a-z]+(\.[a-z_]+)+$'),
  app      text not null check (app in ('erp', 'web')),
  area     text not null,
  label    text not null,
  help     text not null default '',
  requires text[] not null default '{}',
  sort     int not null default 0
);

-- Perfiles: conjuntos de permisos con nombre. Se crean, cambian y borran desde el ERP.
create table if not exists public.acc_roles (
  id          text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name        text not null check (length(btrim(name)) between 2 and 60),
  description text not null default '' check (length(description) <= 300),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users(id) on delete set null
);
create table if not exists public.acc_role_permissions (
  role_id text not null references public.acc_roles(id) on delete cascade on update cascade,
  perm    text not null references public.acc_permissions(key) on delete cascade,
  primary key (role_id, perm)
);

-- Usuarios del sistema (los de gestión). login: el usuario con el que entra (o su email).
create table if not exists public.acc_users (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  login      text not null unique,
  name       text not null check (length(btrim(name)) between 2 and 80),
  active     boolean not null default true,
  note       text not null default '' check (length(note) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
create table if not exists public.acc_user_roles (
  user_id uuid not null references public.acc_users(user_id) on delete cascade,
  role_id text not null references public.acc_roles(id) on delete cascade on update cascade,
  primary key (user_id, role_id)
);
-- Permisos sueltos de una persona: allow = true lo da aunque su perfil no lo tenga; false se lo quita aunque su perfil lo tenga.
create table if not exists public.acc_user_overrides (
  user_id uuid not null references public.acc_users(user_id) on delete cascade,
  perm    text not null references public.acc_permissions(key) on delete cascade,
  allow   boolean not null,
  primary key (user_id, perm)
);
-- Registro de cambios (no se edita ni se borra desde la aplicación).
create table if not exists public.acc_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor       uuid,
  actor_name  text not null default '',
  target_user uuid,
  target_name text not null default '',
  target_role text,
  action      text not null,
  detail      jsonb not null default '{}'::jsonb
);
create index if not exists acc_log_at_idx on public.acc_log (at desc);

alter table public.acc_permissions enable row level security;
alter table public.acc_roles enable row level security;
alter table public.acc_role_permissions enable row level security;
alter table public.acc_users enable row level security;
alter table public.acc_user_roles enable row level security;
alter table public.acc_user_overrides enable row level security;
alter table public.acc_log enable row level security;
-- Nadie escribe estas tablas directo: todo pasa por las funciones de abajo, que controlan quién puede qué.
revoke all on public.acc_permissions, public.acc_roles, public.acc_role_permissions, public.acc_users,
  public.acc_user_roles, public.acc_user_overrides, public.acc_log from anon, authenticated;

-- 2) CATÁLOGO DE PERMISOS ----------------------------------------------------------------------------
-- Se actualiza cada vez que se corre este archivo (los textos y el orden). Los perfiles y usuarios no se tocan.
insert into public.acc_permissions (key, app, area, label, help, requires, sort) values
  ('reservas.ver',         'erp', 'Operación', 'Ver reservas, salidas y pasajeros', 'Entra a Reservas, Salidas y Pasajeros y ve los datos de cada pasajero.', '{}', 10),
  ('reservas.editar',      'erp', 'Operación', 'Crear y cambiar reservas', 'Crea reservas, las confirma, las cancela, las reabre y escribe notas.', '{reservas.ver}', 11),
  ('reservas.borrar',      'erp', 'Operación', 'Borrar reservas', 'Borra reservas de la base. Es definitivo: lo normal es cancelarlas.', '{reservas.ver,reservas.editar}', 12),
  ('salidas.cerrar',       'erp', 'Operación', 'Cerrar y reabrir salidas', 'Cierra la planilla de una salida y la reabre.', '{reservas.ver}', 13),
  ('avisos.ver',           'erp', 'Operación', 'Ver avisos a pasajeros', 'Ve los avisos de demoras, cortes y desvíos, vigentes y resueltos, con quién los publicó.', '{}', 14),
  ('avisos.publicar',      'erp', 'Operación', 'Publicar y resolver avisos', 'Publica avisos que ven los pasajeros en /envivo y los da por resueltos.', '{avisos.ver}', 15),
  ('cobros.ver',           'erp', 'Dinero', 'Ver cobros y pagos online', 'Ve señas, saldos, devoluciones, pagos de Mercado Pago y los que no pudieron pagar.', '{}', 20),
  ('cobros.editar',        'erp', 'Dinero', 'Registrar y borrar cobros', 'Registra señas, saldos y devoluciones, y borra cobros cargados por error.', '{cobros.ver,reservas.ver}', 21),
  ('gastos.ver',           'erp', 'Dinero', 'Ver gastos', 'Ve los gastos con proveedor, categoría y coche.', '{}', 22),
  ('gastos.editar',        'erp', 'Dinero', 'Cargar, cambiar y borrar gastos', 'Carga gastos nuevos y corrige o borra los existentes.', '{gastos.ver}', 23),
  ('finanzas.ver',         'erp', 'Dinero', 'Ver finanzas y libro de caja', 'Ve los totales por mes, el libro de caja y exporta. Incluye ver cobros y gastos (solo mirar).', '{}', 24),
  ('boleteria.ventas',     'erp', 'Boletería', 'Ver ventas de boletería', 'Ve el registro de boletos vendidos en mostradores y a bordo: quién, cuándo, importe y anulaciones.', '{}', 30),
  ('boleteria.cupos',      'erp', 'Boletería', 'Asignar y devolver cupos externos', 'Aparta asientos para plataformas que venden afuera y los devuelve.', '{reservas.ver}', 31),
  ('boleteria.supervisar', 'erp', 'Boletería', 'Supervisar boletería', 'Vende desde cualquier boletería y anula cualquier boleto (sin los límites del vendedor).', '{boleteria.ventas}', 32),
  ('flota.ver',            'erp', 'Flota', 'Ver la flota', 'Ve el mapa en vivo, viajes, alertas, geocercas, vehículos y reportes.', '{}', 40),
  ('flota.alertas',        'erp', 'Flota', 'Atender alertas de la flota', 'Marca las alertas como atendidas.', '{flota.ver}', 41),
  ('flota.editar',         'erp', 'Flota', 'Configurar la flota', 'Cambia geocercas, recorridos, vehículos, equipos GPS, documentos y límites.', '{flota.ver}', 42),
  ('usuarios.ver',         'erp', 'Administración', 'Ver usuarios y permisos', 'Ve quién tiene acceso, con qué perfil y permisos, y el registro de cambios.', '{}', 50),
  ('usuarios.administrar', 'erp', 'Administración', 'Administrar usuarios y permisos', 'Crea usuarios, cambia contraseñas, da y quita perfiles y permisos, y arma perfiles. Solo puede dar permisos que él mismo tiene.', '{usuarios.ver}', 51),
  ('web.editar',           'web', 'Web', 'Editar la web', 'Entra al panel /admin: textos, horarios, fotos, tarifas, coches y reglas de reservas.', '{}', 60)
on conflict (key) do update set app = excluded.app, area = excluded.area, label = excluded.label, help = excluded.help, requires = excluded.requires, sort = excluded.sort;

-- 3) PERFILES DE ARRANQUE ----------------------------------------------------------------------------
-- Solo se crean si no existen: después se editan desde el ERP y correr de nuevo este archivo no los pisa.
insert into public.acc_roles (id, name, description) values
  ('administracion',   'Administración completa', 'Todo el ERP y la web, incluido administrar usuarios.'),
  ('cobros-finanzas',  'Cobros y finanzas', 'Cobros, gastos y finanzas; ve reservas y ventas de boletería.'),
  ('operaciones',      'Operaciones', 'Reservas, salidas, avisos, cupos y la flota en vivo.'),
  ('reservas',         'Reservas', 'Atiende reservas y ve los avisos.'),
  ('flota',            'Flota', 'Mapa, viajes, alertas y configuración de la flota.'),
  ('supervisor-boleteria', 'Supervisor de boletería', 'Ventas de todas las boleterías, vende desde cualquiera y anula boletos.'),
  ('web',              'Editor de la web', 'Solo el panel de la web.'),
  ('solo-lectura',     'Solo lectura', 'Mira todo el ERP sin cambiar nada (no ve usuarios).')
on conflict (id) do nothing;
insert into public.acc_role_permissions (role_id, perm)
select r, p from (values
  ('administracion', array['reservas.ver','reservas.editar','reservas.borrar','salidas.cerrar','avisos.ver','avisos.publicar','cobros.ver','cobros.editar','gastos.ver','gastos.editar','finanzas.ver','boleteria.ventas','boleteria.cupos','boleteria.supervisar','flota.ver','flota.alertas','flota.editar','usuarios.ver','usuarios.administrar','web.editar']),
  ('cobros-finanzas', array['reservas.ver','cobros.ver','cobros.editar','gastos.ver','gastos.editar','finanzas.ver','boleteria.ventas']),
  ('operaciones', array['reservas.ver','reservas.editar','salidas.cerrar','avisos.ver','avisos.publicar','boleteria.cupos','flota.ver','flota.alertas']),
  ('reservas', array['reservas.ver','reservas.editar','avisos.ver']),
  ('flota', array['flota.ver','flota.alertas','flota.editar']),
  ('supervisor-boleteria', array['reservas.ver','boleteria.ventas','boleteria.supervisar','avisos.ver','avisos.publicar']),
  ('web', array['web.editar']),
  ('solo-lectura', array['reservas.ver','avisos.ver','cobros.ver','gastos.ver','finanzas.ver','boleteria.ventas','flota.ver'])
) s(r, ps), unnest(ps) p
where not exists (select 1 from public.acc_role_permissions x where x.role_id = s.r)  -- solo perfiles recién creados
  and exists (select 1 from public.acc_roles y where y.id = s.r)
on conflict do nothing;

-- 4) QUIÉN PUEDE QUÉ -----------------------------------------------------------------------------------
-- Agrega a una lista de permisos los que esos permisos necesitan (reservas.editar trae reservas.ver, etc.).
create or replace function public.acc_with_requires(p_perms text[]) returns text[] language sql stable security definer set search_path = public as
$$
  with recursive r(k) as (
    select unnest(coalesce(p_perms, '{}'))
    union
    select unnest(p.requires) from r join acc_permissions p on p.key = r.k
  )
  select coalesce(array_agg(distinct k order by k) filter (where k in (select key from acc_permissions)), '{}') from r;
$$;

-- Permisos efectivos de un usuario:
--   administrador general (tabla admins) → todos;
--   usuario inactivo o sin ficha → ninguno;
--   si no: (permisos de sus perfiles + permisos dados) − permisos quitados.
create or replace function public.acc_effective(p_uid uuid) returns text[] language sql stable security definer set search_path = public as
$$
  select case
    when p_uid is null then '{}'::text[]
    when exists (select 1 from admins where user_id = p_uid) then (select coalesce(array_agg(key order by key), '{}') from acc_permissions)
    when not exists (select 1 from acc_users where user_id = p_uid and active) then '{}'::text[]
    else (select coalesce(array_agg(distinct perm order by perm), '{}') from (
            select rp.perm from acc_user_roles ur join acc_role_permissions rp on rp.role_id = ur.role_id where ur.user_id = p_uid
            union
            select o.perm from acc_user_overrides o where o.user_id = p_uid and o.allow) x
          where not exists (select 1 from acc_user_overrides d where d.user_id = p_uid and d.perm = x.perm and not d.allow))
  end;
$$;

-- ¿Lo bloquearon desde Usuarios y permisos? (vale también para vendedores y guardas: no venden aunque tengan la sesión abierta)
create or replace function public.acc_blocked(p_uid uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from acc_users where user_id = p_uid and not active); $$;

-- La que usan las reglas de la base: ¿el usuario que está conectado tiene este permiso?
create or replace function public.has_perm(p_perm text) returns boolean language sql stable security definer set search_path = public as
$$ select p_perm = any (public.acc_effective(auth.uid())); $$;
-- ¿Tiene al menos uno de estos?
create or replace function public.has_any_perm(p_perms text[]) returns boolean language sql stable security definer set search_path = public as
$$ select public.acc_effective(auth.uid()) && p_perms; $$;

-- Para el servidor (api/users.js y api/staff.js, que usan la clave de servicio y no tienen auth.uid()).
create or replace function public.acc_user_has_perm(p_uid uuid, p_perm text) returns boolean language sql stable security definer set search_path = public as
$$ select p_perm = any (public.acc_effective(p_uid)); $$;

-- ¿Puede p_actor manejar a p_target? Nunca a sí mismo; a un administrador general solo otro administrador general;
-- y solo si todo lo que el otro puede hacer, también lo puede hacer él (así nadie se da más poder del que tiene).
create or replace function public.acc_can_manage(p_actor uuid, p_target uuid) returns boolean language sql stable security definer set search_path = public as
$$
  select p_actor is not null and p_target is not null and p_actor <> p_target
     and 'usuarios.administrar' = any (public.acc_effective(p_actor))
     and (not exists (select 1 from admins where user_id = p_target) or exists (select 1 from admins where user_id = p_actor))
     and public.acc_effective(p_target) <@ public.acc_effective(p_actor);
$$;

revoke all on function public.acc_with_requires(text[]), public.acc_effective(uuid), public.acc_blocked(uuid), public.has_perm(text), public.has_any_perm(text[]),
  public.acc_user_has_perm(uuid, text), public.acc_can_manage(uuid, uuid) from public, anon, authenticated;
grant execute on function public.has_perm(text), public.has_any_perm(text[]) to authenticated;
grant execute on function public.acc_user_has_perm(uuid, text), public.acc_can_manage(uuid, uuid), public.acc_effective(uuid) to service_role;

-- 5) LO QUE VE CADA UNO AL ENTRAR (login único) ------------------------------------------------------
-- Devuelve quién es, qué permisos tiene y a qué aplicaciones puede entrar.
create or replace function public.acc_me() returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare
  v_uid uuid := auth.uid(); v_perms text[] := public.acc_effective(auth.uid());
  v_admin boolean := exists (select 1 from admins where user_id = auth.uid());
  u acc_users; s staff; v_email text;
begin
  if v_uid is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  select * into u from acc_users where user_id = v_uid;
  select * into s from staff where user_id = v_uid;
  select email into v_email from auth.users where id = v_uid;
  return jsonb_build_object(
    'user_id', v_uid,
    'name', coalesce(u.name, s.name, case when v_admin then 'Administración' end, v_email),
    'login', coalesce(u.login, s.username, v_email),
    'superadmin', v_admin,
    'active', v_admin or coalesce(u.active, true),
    'perms', to_jsonb(v_perms),
    'apps', jsonb_build_object(
      'erp', exists (select 1 from acc_permissions p where p.app = 'erp' and p.key = any (v_perms)),
      'web', 'web.editar' = any (v_perms),
      'boleteria', v_admin or 'boleteria.supervisar' = any (v_perms) or coalesce(s.active and s.role = 'boleteria' and coalesce(u.active, true), false),
      'guarda', v_admin or coalesce(s.active and s.role = 'guarda' and coalesce(u.active, true), false)),
    'staff', case when s.user_id is null then null else jsonb_build_object('role', s.role, 'boleteria', s.boleteria, 'active', s.active) end);
end;
$$;
revoke all on function public.acc_me() from public, anon;
grant execute on function public.acc_me() to authenticated;

-- 6) ADMINISTRAR USUARIOS Y PERFILES (desde el ERP > Usuarios y permisos) ----------------------------
-- Reglas que valen para todo lo de esta sección:
--   · hace falta el permiso usuarios.administrar (para mirar, usuarios.ver);
--   · nadie cambia sus propios permisos;
--   · nadie da un permiso que no tiene, ni toca a alguien que puede más que él;
--   · a los administradores generales solo los maneja otro administrador general;
--   · cada cambio queda en el registro (acc_log).

-- quita de una lista los permisos que dependen de alguno quitado (si te quitan "ver reservas", tampoco podés editarlas)
create or replace function public.acc_with_dependents(p_perms text[]) returns text[] language sql stable security definer set search_path = public as
$$
  with recursive d(k) as (
    select unnest(coalesce(p_perms, '{}'))
    union
    select p.key from acc_permissions p join d on d.k = any (p.requires)
  )
  select coalesce(array_agg(distinct k order by k) filter (where k in (select key from acc_permissions)), '{}') from d;
$$;

create or replace function public.acc_actor_name(p_uid uuid) returns text language sql stable security definer set search_path = public as
$$ select coalesce((select name from acc_users where user_id = p_uid), (select name from staff where user_id = p_uid), (select email from auth.users where id = p_uid), ''); $$;

create or replace function public.acc_require(p_perm text) returns uuid language plpgsql stable security definer set search_path = public as
$$
begin
  if auth.uid() is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  if not public.has_perm(p_perm) then
    raise exception 'PERMISO:Tu usuario no tiene permiso para %.', coalesce((select lower(label) from acc_permissions where key = p_perm), p_perm);
  end if;
  return auth.uid();
end;
$$;

-- nombres legibles de una lista de permisos (para los mensajes)
create or replace function public.acc_labels(p_perms text[]) returns text language sql stable security definer set search_path = public as
$$ select coalesce(string_agg('«' || label || '»', ', ' order by sort), '') from acc_permissions where key = any (p_perms); $$;

-- Todo lo que muestra la pantalla de usuarios: catálogo, perfiles, usuarios y últimos cambios.
create or replace function public.acc_overview() returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('usuarios.ver'); v_mine text[] := public.acc_effective(auth.uid());
begin
  return jsonb_build_object(
    'me', jsonb_build_object('user_id', v_me, 'perms', to_jsonb(v_mine), 'superadmin', exists (select 1 from admins where user_id = v_me),
                             'can_manage', 'usuarios.administrar' = any (v_mine)),
    'permissions', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'app', app, 'area', area, 'label', label, 'help', help, 'requires', to_jsonb(requires)) order by sort) from acc_permissions), '[]'::jsonb),
    'roles', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'description', r.description, 'updated_at', r.updated_at,
        'perms', coalesce((select to_jsonb(array_agg(rp.perm order by rp.perm)) from acc_role_permissions rp where rp.role_id = r.id), '[]'::jsonb),
        'users', (select count(*) from acc_user_roles ur where ur.role_id = r.id)) order by r.name) from acc_roles r), '[]'::jsonb),
    'users', coalesce((select jsonb_agg(x order by x ->> 'name') from (
        select jsonb_build_object(
          'user_id', ids.id,
          'login', coalesce(u.login, s.username, au.email),
          'email', au.email,
          'name', coalesce(u.name, s.name, au.email),
          'active', coalesce(u.active, true),
          'banned', au.banned_until is not null and au.banned_until > now(),
          'note', coalesce(u.note, ''),
          'superadmin', a.user_id is not null,
          'roles', coalesce((select to_jsonb(array_agg(ur.role_id order by ur.role_id)) from acc_user_roles ur where ur.user_id = ids.id), '[]'::jsonb),
          'allow', coalesce((select to_jsonb(array_agg(o.perm order by o.perm)) from acc_user_overrides o where o.user_id = ids.id and o.allow), '[]'::jsonb),
          'deny', coalesce((select to_jsonb(array_agg(o.perm order by o.perm)) from acc_user_overrides o where o.user_id = ids.id and not o.allow), '[]'::jsonb),
          'effective', to_jsonb(public.acc_effective(ids.id)),
          'staff', case when s.user_id is null then null else jsonb_build_object('role', s.role, 'boleteria', s.boleteria, 'active', s.active, 'username', s.username) end,
          'manageable', public.acc_can_manage(v_me, ids.id),
          'created_at', coalesce(u.created_at, s.created_at, a.created_at, au.created_at),
          'last_sign_in_at', au.last_sign_in_at) as x
        from (select user_id as id from acc_users union select user_id from staff union select user_id from admins) ids
        join auth.users au on au.id = ids.id
        left join acc_users u on u.user_id = ids.id
        left join staff s on s.user_id = ids.id
        left join admins a on a.user_id = ids.id) q), '[]'::jsonb),
    'log', coalesce((select jsonb_agg(jsonb_build_object('at', l.at, 'actor', l.actor_name, 'target', coalesce(nullif(l.target_name, ''), l.target_role), 'action', l.action, 'detail', l.detail) order by l.at desc)
        from (select * from acc_log order by at desc limit 200) l), '[]'::jsonb));
end;
$$;

-- Ficha de un usuario: nombre, nota, perfiles y permisos sueltos (dados y quitados). La crea si no existía.
create or replace function public.acc_user_save(p_user uuid, p_name text, p_roles text[] default '{}', p_allow text[] default '{}', p_deny text[] default '{}', p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_me uuid := public.acc_require('usuarios.administrar'); v_mine text[] := public.acc_effective(auth.uid());
  v_email text; v_login text; v_name text := btrim(coalesce(p_name, '')); v_before jsonb; v_after jsonb;
  v_roles text[] := coalesce(p_roles, '{}'); v_allow text[]; v_deny text[]; v_new text[]; v_extra text[]; v_bad text[];
begin
  if p_user = v_me then raise exception 'PERMISO:No podés cambiar tus propios permisos. Pedíselo a otra persona que administre usuarios.'; end if;
  select email into v_email from auth.users where id = p_user;
  if not found then raise exception 'DATOS:Ese usuario no existe.'; end if;
  if not public.acc_can_manage(v_me, p_user) then
    raise exception 'PERMISO:Esa persona puede hacer cosas que vos no podés (o es administrador general): solo la puede cambiar alguien con más permisos.';
  end if;
  if length(v_name) < 2 or length(v_name) > 80 then raise exception 'DATOS:Escribí el nombre (2 a 80 letras).'; end if;
  select coalesce(array_agg(r), '{}') into v_bad from unnest(v_roles) r where not exists (select 1 from acc_roles where id = r);
  if cardinality(v_bad) > 0 then raise exception 'DATOS:No existe el perfil %.', array_to_string(v_bad, ', '); end if;
  select coalesce(array_agg(p), '{}') into v_bad from unnest(coalesce(p_allow, '{}') || coalesce(p_deny, '{}')) p where not exists (select 1 from acc_permissions where key = p);
  if cardinality(v_bad) > 0 then raise exception 'DATOS:No existe el permiso %.', array_to_string(v_bad, ', '); end if;
  v_deny := public.acc_with_dependents(p_deny);
  v_allow := array(select unnest(public.acc_with_requires(p_allow)) except select unnest(v_deny));
  if coalesce(p_allow, '{}') && v_deny then raise exception 'DATOS:Un mismo permiso no puede estar dado y quitado a la vez.'; end if;
  -- lo que va a poder hacer después del cambio
  select coalesce(array_agg(distinct x order by x), '{}') into v_new from (
    select rp.perm as x from acc_role_permissions rp where rp.role_id = any (v_roles) union select unnest(v_allow)) z
   where not (x = any (v_deny));
  -- administrador general: ya tiene todo, los perfiles se guardan igual (por si deja de serlo)
  v_extra := array(select unnest(v_new) except select unnest(v_mine));
  if cardinality(v_extra) > 0 then raise exception 'PERMISO:No podés dar permisos que vos no tenés: %.', public.acc_labels(v_extra); end if;

  select to_jsonb(q) into v_before from (select u.name, u.note, (select array_agg(role_id order by role_id) from acc_user_roles where user_id = p_user) roles,
    (select array_agg(perm order by perm) from acc_user_overrides where user_id = p_user and allow) allow,
    (select array_agg(perm order by perm) from acc_user_overrides where user_id = p_user and not allow) deny from acc_users u where u.user_id = p_user) q;

  v_login := coalesce((select login from acc_users where user_id = p_user), (select username from staff where user_id = p_user),
                      case when v_email ilike '%@boleteria.panamericano.app' then split_part(v_email, '@', 1) else v_email end);
  insert into acc_users (user_id, login, name, note, updated_by) values (p_user, v_login, v_name, left(coalesce(p_note, ''), 300), v_me)
  on conflict (user_id) do update set name = excluded.name, note = excluded.note, updated_at = now(), updated_by = v_me;
  delete from acc_user_roles where user_id = p_user;
  insert into acc_user_roles (user_id, role_id) select p_user, r from unnest(v_roles) r on conflict do nothing;
  delete from acc_user_overrides where user_id = p_user;
  insert into acc_user_overrides (user_id, perm, allow) select p_user, p, true from unnest(v_allow) p on conflict do nothing;
  insert into acc_user_overrides (user_id, perm, allow) select p_user, p, false from unnest(v_deny) p on conflict do nothing;

  v_after := jsonb_build_object('name', v_name, 'note', left(coalesce(p_note, ''), 300), 'roles', to_jsonb(v_roles), 'allow', to_jsonb(v_allow), 'deny', to_jsonb(v_deny), 'effective', to_jsonb(public.acc_effective(p_user)));
  insert into acc_log (actor, actor_name, target_user, target_name, action, detail)
  values (v_me, public.acc_actor_name(v_me), p_user, v_name, case when v_before is null then 'usuario_alta' else 'usuario_cambio' end, jsonb_build_object('antes', v_before, 'despues', v_after));
  return v_after;
end;
$$;

-- Crear o cambiar un perfil. p_create = true para uno nuevo (falla si el id ya existe).
create or replace function public.acc_role_save(p_id text, p_name text, p_description text, p_perms text[], p_create boolean default false)
returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_me uuid := public.acc_require('usuarios.administrar'); v_mine text[] := public.acc_effective(auth.uid());
  v_id text := lower(btrim(coalesce(p_id, ''))); v_perms text[]; v_old text[]; v_extra text[]; v_bad text[]; v_exists boolean;
begin
  if v_id !~ '^[a-z0-9][a-z0-9-]{1,39}$' then raise exception 'DATOS:El código del perfil va en minúsculas, números o guion (2 a 40).'; end if;
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'DATOS:Escribí el nombre del perfil.'; end if;
  select coalesce(array_agg(p), '{}') into v_bad from unnest(coalesce(p_perms, '{}')) p where not exists (select 1 from acc_permissions where key = p);
  if cardinality(v_bad) > 0 then raise exception 'DATOS:No existe el permiso %.', array_to_string(v_bad, ', '); end if;
  v_exists := exists (select 1 from acc_roles where id = v_id);
  if p_create and v_exists then raise exception 'DATOS:Ya hay un perfil con el código %. Elegí otro.', v_id; end if;
  if not p_create and not v_exists then raise exception 'DATOS:Ese perfil ya no existe.'; end if;
  v_perms := public.acc_with_requires(p_perms);
  v_extra := array(select unnest(v_perms) except select unnest(v_mine));
  if cardinality(v_extra) > 0 then raise exception 'PERMISO:No podés armar un perfil con permisos que vos no tenés: %.', public.acc_labels(v_extra); end if;
  select coalesce(array_agg(perm order by perm), '{}') into v_old from acc_role_permissions where role_id = v_id;
  v_extra := array(select unnest(v_old) except select unnest(v_mine));
  if cardinality(v_extra) > 0 then raise exception 'PERMISO:Este perfil tiene permisos que vos no tenés (%): solo lo puede cambiar alguien con más permisos.', public.acc_labels(v_extra); end if;
  insert into acc_roles (id, name, description, updated_by) values (v_id, btrim(p_name), left(coalesce(p_description, ''), 300), v_me)
  on conflict (id) do update set name = excluded.name, description = excluded.description, updated_at = now(), updated_by = v_me;
  delete from acc_role_permissions where role_id = v_id;
  insert into acc_role_permissions (role_id, perm) select v_id, p from unnest(v_perms) p;
  insert into acc_log (actor, actor_name, target_role, action, detail)
  values (v_me, public.acc_actor_name(v_me), v_id, case when p_create then 'perfil_alta' else 'perfil_cambio' end,
          jsonb_build_object('nombre', btrim(p_name), 'antes', to_jsonb(v_old), 'despues', to_jsonb(v_perms),
                             'usuarios', (select count(*) from acc_user_roles where role_id = v_id)));
  return jsonb_build_object('id', v_id, 'perms', to_jsonb(v_perms));
end;
$$;

create or replace function public.acc_role_delete(p_id text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('usuarios.administrar'); v_mine text[] := public.acc_effective(auth.uid()); v_old text[]; v_extra text[]; v_n int; v_name text;
begin
  select name into v_name from acc_roles where id = p_id;
  if not found then raise exception 'DATOS:Ese perfil ya no existe.'; end if;
  select coalesce(array_agg(perm), '{}') into v_old from acc_role_permissions where role_id = p_id;
  v_extra := array(select unnest(v_old) except select unnest(v_mine));
  if cardinality(v_extra) > 0 then raise exception 'PERMISO:Este perfil tiene permisos que vos no tenés: solo lo puede borrar alguien con más permisos.'; end if;
  select count(*) into v_n from acc_user_roles where role_id = p_id;
  delete from acc_roles where id = p_id;
  insert into acc_log (actor, actor_name, target_role, action, detail)
  values (v_me, public.acc_actor_name(v_me), p_id, 'perfil_baja', jsonb_build_object('nombre', v_name, 'permisos', to_jsonb(v_old), 'usuarios', v_n));
  return jsonb_build_object('deleted', p_id, 'users', v_n);
end;
$$;

-- Administrador general (tabla admins): puede todo. Solo otro administrador general lo da o lo quita.
create or replace function public.acc_superadmin_set(p_user uuid, p_on boolean) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := auth.uid(); v_email text; v_name text;
begin
  if v_me is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  if not exists (select 1 from admins where user_id = v_me) then raise exception 'PERMISO:Solo un administrador general nombra o saca administradores generales.'; end if;
  if p_user = v_me and not p_on then raise exception 'PERMISO:No te podés sacar a vos mismo: pedíselo a otro administrador general.'; end if;
  select email into v_email from auth.users where id = p_user;
  if not found then raise exception 'DATOS:Ese usuario no existe.'; end if;
  v_name := public.acc_actor_name(p_user);
  if p_on then insert into admins (user_id, email) values (p_user, v_email) on conflict (user_id) do nothing;
  else delete from admins where user_id = p_user; end if;
  insert into acc_log (actor, actor_name, target_user, target_name, action, detail)
  values (v_me, public.acc_actor_name(v_me), p_user, v_name, case when p_on then 'general_alta' else 'general_baja' end, '{}'::jsonb);
  return jsonb_build_object('user_id', p_user, 'superadmin', p_on);
end;
$$;

-- Venta en boletería o a bordo (tabla staff): p_mode = 'ninguna' | 'boleteria' | 'guarda'.
-- 'ninguna' no borra la fila (los boletos vendidos siguen mostrando quién los vendió): la deja sin acceso.
create or replace function public.acc_staff_set(p_user uuid, p_mode text, p_boleteria text default null) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('usuarios.administrar'); v_login text; v_name text; v_bol text; s staff;
begin
  if p_user = v_me then raise exception 'PERMISO:No podés cambiar tus propios permisos. Pedíselo a otra persona que administre usuarios.'; end if;
  if not public.acc_can_manage(v_me, p_user) then
    raise exception 'PERMISO:Esa persona puede hacer cosas que vos no podés (o es administrador general): solo la puede cambiar alguien con más permisos.';
  end if;
  if p_mode not in ('ninguna', 'boleteria', 'guarda') then raise exception 'DATOS:Elegí si vende en una boletería, a bordo o no vende.'; end if;
  select * into s from staff where user_id = p_user;
  v_name := public.acc_actor_name(p_user);
  if p_mode = 'ninguna' then
    update staff set active = false where user_id = p_user;
  else
    v_bol := case when p_mode = 'guarda' then 'A bordo' else left(btrim(coalesce(p_boleteria, '')), 60) end;
    if v_bol = '' then raise exception 'DATOS:Elegí la boletería.'; end if;
    v_login := coalesce(s.username, (select login from acc_users where user_id = p_user));
    if v_login is null or v_login !~ '^[a-z0-9._-]{3,30}$' then
      raise exception 'DATOS:Para vender, la persona tiene que entrar con un usuario (no un email). Creale un usuario nuevo para la venta.';
    end if;
    insert into staff (user_id, username, name, boleteria, role, active) values (p_user, v_login, v_name, v_bol, p_mode, true)
    on conflict (user_id) do update set boleteria = excluded.boleteria, role = excluded.role, active = true;
  end if;
  insert into acc_log (actor, actor_name, target_user, target_name, action, detail)
  values (v_me, public.acc_actor_name(v_me), p_user, v_name, 'venta', jsonb_build_object('antes', case when s.user_id is null then null else jsonb_build_object('role', s.role, 'boleteria', s.boleteria, 'active', s.active) end,
          'despues', jsonb_build_object('modo', p_mode, 'boleteria', v_bol)));
  return jsonb_build_object('user_id', p_user, 'mode', p_mode, 'boleteria', v_bol);
end;
$$;

-- las de uso interno no las llama nadie desde afuera (Supabase las habilita por defecto: se cierran a mano)
revoke all on function public.acc_with_dependents(text[]), public.acc_actor_name(uuid), public.acc_require(text), public.acc_labels(text[]) from public, anon, authenticated;
grant execute on function public.acc_actor_name(uuid) to service_role;
revoke all on function
  public.acc_overview(), public.acc_user_save(uuid, text, text[], text[], text[], text), public.acc_role_save(text, text, text, text[], boolean),
  public.acc_role_delete(text), public.acc_superadmin_set(uuid, boolean), public.acc_staff_set(uuid, text, text) from public, anon;
grant execute on function public.acc_overview(), public.acc_user_save(uuid, text, text[], text[], text[], text), public.acc_role_save(text, text, text, text[], boolean),
  public.acc_role_delete(text), public.acc_superadmin_set(uuid, boolean), public.acc_staff_set(uuid, text, text) to authenticated;
-- el servidor (api/users.js) escribe el registro cuando crea usuarios, cambia contraseñas o bloquea el acceso
grant select, insert, update on public.acc_users, public.acc_log to service_role;
grant select on public.acc_permissions, public.acc_roles, public.acc_role_permissions, public.acc_user_roles, public.acc_user_overrides to service_role;

-- 7) REGLAS DE LA BASE: de "solo administradores" a "quien tenga el permiso" ---------------------------
-- Los administradores generales tienen todos los permisos, así que para ellos no cambia nada.
-- Se borran las reglas viejas "admin ..." y se crean las nuevas "permiso: ...".
-- (select public.has_perm(...)) entre paréntesis: la base lo calcula una vez por consulta, no por fila.

-- Web: contenido, historial y archivos del panel /admin
drop policy if exists "admin crea contenido" on public.site_content;
drop policy if exists "admin actualiza contenido" on public.site_content;
drop policy if exists "permiso: crear contenido" on public.site_content;
create policy "permiso: crear contenido" on public.site_content for insert to authenticated with check ((select public.has_perm('web.editar')));
drop policy if exists "permiso: cambiar contenido" on public.site_content;
create policy "permiso: cambiar contenido" on public.site_content for update to authenticated using ((select public.has_perm('web.editar'))) with check ((select public.has_perm('web.editar')));
drop policy if exists "admin ve el historial" on public.site_content_history;
drop policy if exists "permiso: ver historial" on public.site_content_history;
create policy "permiso: ver historial" on public.site_content_history for select to authenticated using ((select public.has_perm('web.editar')));
do $storage$
begin
  if to_regclass('storage.objects') is null then return; end if;  -- sin el almacenamiento de archivos de Supabase
  drop policy if exists "admin sube archivos" on storage.objects;
  drop policy if exists "admin reemplaza archivos" on storage.objects;
  drop policy if exists "admin borra archivos" on storage.objects;
  drop policy if exists "permiso: subir archivos de la web" on storage.objects;
  create policy "permiso: subir archivos de la web" on storage.objects for insert to authenticated
    with check (bucket_id in ('site-media', 'hero-frames') and (select public.has_perm('web.editar')));
  drop policy if exists "permiso: reemplazar archivos de la web" on storage.objects;
  create policy "permiso: reemplazar archivos de la web" on storage.objects for update to authenticated
    using (bucket_id in ('site-media', 'hero-frames') and (select public.has_perm('web.editar')))
    with check (bucket_id in ('site-media', 'hero-frames') and (select public.has_perm('web.editar')));
  drop policy if exists "permiso: borrar archivos de la web" on storage.objects;
  create policy "permiso: borrar archivos de la web" on storage.objects for delete to authenticated
    using (bucket_id in ('site-media', 'hero-frames') and (select public.has_perm('web.editar')));
end $storage$;

-- Reservas: las ven también quienes llevan cobros, finanzas, ventas o cupos (cada cobro va atado a una reserva)
drop policy if exists "admin ve reservas" on public.reservations;
drop policy if exists "admin crea reservas" on public.reservations;
drop policy if exists "admin cambia reservas" on public.reservations;
drop policy if exists "admin borra reservas" on public.reservations;
drop policy if exists "permiso: ver reservas" on public.reservations;
create policy "permiso: ver reservas" on public.reservations for select to authenticated
  using ((select public.has_any_perm(array['reservas.ver', 'cobros.ver', 'finanzas.ver', 'boleteria.ventas', 'boleteria.cupos'])));
drop policy if exists "permiso: crear reservas" on public.reservations;
create policy "permiso: crear reservas" on public.reservations for insert to authenticated with check ((select public.has_perm('reservas.editar')));
drop policy if exists "permiso: cambiar reservas" on public.reservations;
create policy "permiso: cambiar reservas" on public.reservations for update to authenticated using ((select public.has_perm('reservas.editar'))) with check ((select public.has_perm('reservas.editar')));
drop policy if exists "permiso: borrar reservas" on public.reservations;
create policy "permiso: borrar reservas" on public.reservations for delete to authenticated using ((select public.has_perm('reservas.borrar')));

drop policy if exists "admin maneja salidas cerradas" on public.closed_trips;
drop policy if exists "permiso: ver salidas cerradas" on public.closed_trips;
create policy "permiso: ver salidas cerradas" on public.closed_trips for select to authenticated using ((select public.has_perm('reservas.ver')));
drop policy if exists "permiso: cerrar salidas" on public.closed_trips;
create policy "permiso: cerrar salidas" on public.closed_trips for all to authenticated using ((select public.has_perm('salidas.cerrar'))) with check ((select public.has_perm('salidas.cerrar')));

-- Dinero
drop policy if exists "admin maneja cobros" on public.payments;
drop policy if exists "permiso: ver cobros" on public.payments;
create policy "permiso: ver cobros" on public.payments for select to authenticated using ((select public.has_any_perm(array['cobros.ver', 'finanzas.ver'])));
drop policy if exists "permiso: cargar cobros" on public.payments;
create policy "permiso: cargar cobros" on public.payments for insert to authenticated with check ((select public.has_perm('cobros.editar')));
drop policy if exists "permiso: cambiar cobros" on public.payments;
create policy "permiso: cambiar cobros" on public.payments for update to authenticated using ((select public.has_perm('cobros.editar'))) with check ((select public.has_perm('cobros.editar')));
drop policy if exists "permiso: borrar cobros" on public.payments;
create policy "permiso: borrar cobros" on public.payments for delete to authenticated using ((select public.has_perm('cobros.editar')));

drop policy if exists "admin maneja gastos" on public.expenses;
drop policy if exists "permiso: ver gastos" on public.expenses;
create policy "permiso: ver gastos" on public.expenses for select to authenticated using ((select public.has_any_perm(array['gastos.ver', 'finanzas.ver'])));
drop policy if exists "permiso: cargar gastos" on public.expenses;
create policy "permiso: cargar gastos" on public.expenses for insert to authenticated with check ((select public.has_perm('gastos.editar')));
drop policy if exists "permiso: cambiar gastos" on public.expenses;
create policy "permiso: cambiar gastos" on public.expenses for update to authenticated using ((select public.has_perm('gastos.editar'))) with check ((select public.has_perm('gastos.editar')));
drop policy if exists "permiso: borrar gastos" on public.expenses;
create policy "permiso: borrar gastos" on public.expenses for delete to authenticated using ((select public.has_perm('gastos.editar')));

drop policy if exists "admin ve ordenes de pago" on public.payment_orders;
drop policy if exists "permiso: ver ordenes de pago" on public.payment_orders;
create policy "permiso: ver ordenes de pago" on public.payment_orders for select to authenticated using ((select public.has_perm('cobros.ver')));
drop policy if exists "admin ve avisos de pago" on public.payment_events;
drop policy if exists "permiso: ver avisos de pago" on public.payment_events;
create policy "permiso: ver avisos de pago" on public.payment_events for select to authenticated using ((select public.has_perm('cobros.ver')));
do $$
begin
  if to_regclass('public.payment_attempts') is not null then  -- solo si ya se pegó actualizar-2026-12-05b-intentos-de-pago.sql
    drop policy if exists "admin ve intentos de pago" on public.payment_attempts;
    drop policy if exists "permiso: ver intentos de pago" on public.payment_attempts;
    create policy "permiso: ver intentos de pago" on public.payment_attempts for select to authenticated using ((select public.has_perm('cobros.ver')));
  end if;
end $$;

-- Boletería: vendedores y boletos
drop policy if exists "vendedor ve su fila" on public.staff;
drop policy if exists "admin maneja vendedores" on public.staff;
drop policy if exists "permiso: ver vendedores" on public.staff;
create policy "permiso: ver vendedores" on public.staff for select to authenticated
  using (user_id = auth.uid() or (select public.has_any_perm(array['usuarios.ver', 'boleteria.ventas'])));
-- cambiar vendedores directo (pantalla Vendedores y guardas): nunca la propia fila
drop policy if exists "permiso: cambiar vendedores" on public.staff;
create policy "permiso: cambiar vendedores" on public.staff for update to authenticated
  using (user_id <> auth.uid() and (select public.has_perm('usuarios.administrar'))) with check (user_id <> auth.uid() and (select public.has_perm('usuarios.administrar')));
drop policy if exists "permiso: borrar vendedores" on public.staff;
create policy "permiso: borrar vendedores" on public.staff for delete to authenticated using (user_id <> auth.uid() and (select public.has_perm('usuarios.administrar')));

drop policy if exists "admin ve boletos" on public.tickets;
drop policy if exists "permiso: ver boletos" on public.tickets;
create policy "permiso: ver boletos" on public.tickets for select to authenticated using ((select public.has_perm('boleteria.ventas')));

-- Avisos a pasajeros (si ya se pegó actualizar-2026-12-03-guardas-y-avisos.sql)
do $$
begin
  if to_regclass('public.trip_notices') is not null then
    drop policy if exists "admin ve avisos" on public.trip_notices;
    drop policy if exists "permiso: ver avisos" on public.trip_notices;
    create policy "permiso: ver avisos" on public.trip_notices for select to authenticated using ((select public.has_perm('avisos.ver')));
  end if;
end $$;

-- Flota (si ya se pegó flota.sql)
do $$
declare t text;
begin
  if to_regclass('public.vehicles') is null then return; end if;
  foreach t in array array['vehicles', 'gps_positions', 'vehicle_state', 'geofences', 'fleet_routes', 'fleet_route_stops', 'fleet_trips', 'fleet_trip_stops', 'geofence_events', 'fleet_alerts', 'fleet_settings', 'vehicle_documents'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "admin ve %1$s" on public.%1$I', t);
    execute format('drop policy if exists "permiso: ver %1$s" on public.%1$I', t);
    execute format('create policy "permiso: ver %1$s" on public.%1$I for select to authenticated using ((select public.has_perm(''flota.ver'')))', t);
  end loop;
  foreach t in array array['vehicles', 'geofences', 'fleet_routes', 'fleet_route_stops', 'fleet_trips', 'fleet_trip_stops', 'fleet_settings', 'vehicle_documents'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "admin escribe %1$s" on public.%1$I', t);
    execute format('drop policy if exists "permiso: escribir %1$s" on public.%1$I', t);
    execute format('create policy "permiso: escribir %1$s" on public.%1$I for all to authenticated using ((select public.has_perm(''flota.editar''))) with check ((select public.has_perm(''flota.editar'')))', t);
  end loop;
  drop policy if exists "admin atiende fleet_alerts" on public.fleet_alerts;
  drop policy if exists "permiso: atender fleet_alerts" on public.fleet_alerts;
  create policy "permiso: atender fleet_alerts" on public.fleet_alerts for update to authenticated using ((select public.has_perm('flota.alertas'))) with check ((select public.has_perm('flota.alertas')));
  if to_regclass('public.gps_unknown_devices') is not null then
    drop policy if exists "admin ve gps_unknown_devices" on public.gps_unknown_devices;
    drop policy if exists "admin borra gps_unknown_devices" on public.gps_unknown_devices;
    drop policy if exists "permiso: ver gps_unknown_devices" on public.gps_unknown_devices;
    create policy "permiso: ver gps_unknown_devices" on public.gps_unknown_devices for select to authenticated using ((select public.has_perm('flota.ver')));
    drop policy if exists "permiso: borrar gps_unknown_devices" on public.gps_unknown_devices;
    create policy "permiso: borrar gps_unknown_devices" on public.gps_unknown_devices for delete to authenticated using ((select public.has_perm('flota.editar')));
  end if;
end $$;

-- 8) FUNCIONES QUE ANTES PEDÍAN "ADMINISTRADOR" ------------------------------------------------------
-- Son copias exactas de las que ya están en la base; lo único que cambia es la línea del permiso.

-- Vender: un vendedor activo, o quien tenga "Supervisar boletería" (vende desde cualquier boletería y anula cualquier boleto).
-- (antes: solo un administrador). Lo usan bol_sell, bol_void, bol_day y las demás funciones de boletería.
-- Nuevo: un usuario bloqueado desde Usuarios y permisos (acc_users.active = false) tampoco vende.
create or replace function public.bol_seller(p_boleteria text default null) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare s staff;
begin
  select * into s from staff where user_id = auth.uid() and active and not public.acc_blocked(auth.uid());
  if found then return jsonb_build_object('user_id', s.user_id, 'name', s.name, 'boleteria', s.boleteria, 'admin', false, 'role', s.role); end if;
  if public.has_perm('boleteria.supervisar') then
    return jsonb_build_object('user_id', auth.uid(), 'name', 'Administración', 'boleteria', coalesce(nullif(btrim(p_boleteria), ''), 'Administración'), 'admin', true, 'role', 'admin');
  end if;
  raise exception 'PERMISO:Tu usuario no tiene permiso para vender. Pedile acceso a la administración.';
end;
$$;

-- Cupos externos: "Asignar y devolver cupos externos" (antes: solo administradores).
create or replace function public.quota_assign(p_route text, p_date date, p_time text, p_platform text, p_count int, p_seats text[] default null, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_data jsonb; v_route jsonb; v_stops jsonb; v_buses jsonb; v_bus jsonb; v_all text[]; v_try text[]; v_seat text;
  v_code text; v_got text[] := '{}'; v_plat text := left(btrim(coalesce(p_platform, '')), 60); v_want int;
begin
  if not public.has_perm('boleteria.cupos') then raise exception 'PERMISO:Solo la administración asigna cupos.'; end if;
  if length(v_plat) < 2 then raise exception 'DATOS:Escribí el nombre de la plataforma.'; end if;
  select data into v_data from site_content where id = 'main';
  select r into v_route from jsonb_array_elements(coalesce(v_data -> 'routes', '[]'::jsonb)) r where r ->> 'id' = p_route limit 1;
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  if not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  v_stops := jsonb_build_array(v_route ->> 'from') || coalesce(v_route -> 'stops', '[]'::jsonb);
  v_buses := coalesce(nullif(v_data -> 'buses', '[]'::jsonb), public.default_buses());
  select b into v_bus from jsonb_array_elements(v_buses) b where b ->> 'id' = coalesce(v_route ->> 'busId', (v_buses -> 0) ->> 'id') limit 1;
  if v_bus is null then v_bus := v_buses -> 0; end if;
  select coalesce(array_agg(s order by o desc), '{}') into v_all
    from (select s, row_number() over () as o from jsonb_array_elements(v_bus -> 'rows') row_, jsonb_array_elements_text(row_) s where s is not null and s <> '') x;
  -- asientos pedidos, o los primeros libres empezando por el fondo del coche
  v_try := coalesce(p_seats, v_all);
  v_want := case when p_seats is not null then cardinality(p_seats) else p_count end;
  if v_want is null or v_want < 1 or v_want > cardinality(v_all) then raise exception 'DATOS:Indicá cuántos asientos.'; end if;
  perform public.release_expired_holds();
  loop
    v_code := 'CX-' || upper(translate(substr(md5(random()::text || clock_timestamp()::text), 1, 6), '01oil', '23abc'));
    exit when not exists (select 1 from reservations where code = v_code);
  end loop;
  foreach v_seat in array v_try loop
    exit when cardinality(v_got) >= v_want;
    if not (v_seat = any (v_all)) then raise exception 'DATOS:El asiento % no existe en este coche.', v_seat; end if;
    begin
      insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, fare, status, source, boleteria, sold_by, note)
      values (v_code, p_route, p_date, p_time, 0, jsonb_array_length(v_stops) - 1, v_stops ->> 0, v_stops ->> (jsonb_array_length(v_stops) - 1), v_seat,
              'Cupo ' || v_plat, null, 'confirmada', 'externo', v_plat, auth.uid(), left(coalesce(p_note, ''), 200));
      v_got := v_got || v_seat;
    exception when exclusion_violation then
      if p_seats is not null then raise exception 'SEAT_TAKEN:%', v_seat; end if;  -- con asientos elegidos, todos o ninguno
    end;
  end loop;
  if cardinality(v_got) < v_want then raise exception 'SIN_LUGAR:Solo hay % asientos libres en esa salida.', cardinality(v_got); end if;
  return jsonb_build_object('code', v_code, 'platform', v_plat, 'seats', to_jsonb(v_got));
end;
$$;

create or replace function public.quota_release(p_code text, p_seats text[] default null) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_n int;
begin
  if not public.has_perm('boleteria.cupos') then raise exception 'PERMISO:Solo la administración libera cupos.'; end if;
  update reservations set status = 'cancelada'
   where code = p_code and source = 'externo' and status <> 'cancelada' and (p_seats is null or seat = any (p_seats));
  get diagnostics v_n = row_count;
  return jsonb_build_object('released', v_n);
end;
$$;

-- Avisos a pasajeros: quién publica o mira. Primero el permiso del ERP; si no, el vendedor o guarda activo (como antes).
create or replace function public.acc_notice_actor(p_perm text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare s staff;
begin
  if public.has_perm(p_perm) then
    return jsonb_build_object('user_id', auth.uid(), 'name', coalesce(nullif(public.acc_actor_name(auth.uid()), ''), 'Administración'), 'boleteria', 'Administración', 'admin', true, 'role', 'admin');
  end if;
  select * into s from staff where user_id = auth.uid() and active and not public.acc_blocked(auth.uid());
  if found then return jsonb_build_object('user_id', s.user_id, 'name', s.name, 'boleteria', s.boleteria, 'admin', false, 'role', s.role); end if;
  raise exception 'PERMISO:Tu usuario no tiene permiso para los avisos a pasajeros. Pedile acceso a la administración.';
end;
$$;
revoke all on function public.acc_notice_actor(text) from public, anon, authenticated;

do $notices$
begin
  if to_regclass('public.trip_notices') is null then return; end if;  -- todavía no se pegó actualizar-2026-12-03-guardas-y-avisos.sql
  execute $fn$
create or replace function public.notice_post(p_route text, p_date date, p_time text, p_kind text, p_delay int default null, p_place text default '',
  p_message text default '', p_lat double precision default null, p_lng double precision default null, p_hours int default 12)
returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.acc_notice_actor('avisos.publicar'); v_route jsonb; n trip_notices; v_place text := left(btrim(coalesce(p_place, '')), 120); v_msg text := left(btrim(coalesce(p_message, '')), 280);
begin
  if p_kind is null or p_kind not in ('demora', 'desvio', 'corte', 'accidente', 'averia', 'detenido', 'otro') then raise exception 'DATOS:Elegí qué pasó.'; end if;
  if p_route is null and not (v_me ->> 'admin')::boolean then raise exception 'PERMISO:Los avisos para todos los servicios los publica la administración.'; end if;
  if (v_me ->> 'role') = 'guarda' and (p_date is null or p_time is null) then raise exception 'DATOS:Elegí el viaje del aviso.'; end if;
  if p_route is not null then
    select r into v_route from site_content c, jsonb_array_elements(coalesce(c.data -> 'routes', '[]'::jsonb)) r where c.id = 'main' and r ->> 'id' = p_route limit 1;
    if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
    if p_time is not null and not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  end if;
  if p_kind = 'demora' and (p_delay is null or p_delay < 1 or p_delay > 1440) then raise exception 'DATOS:Escribí cuántos minutos de demora.'; end if;
  if p_delay is not null and (p_delay < 0 or p_delay > 1440) then raise exception 'DATOS:La demora va de 0 a 1440 minutos.'; end if;
  if p_kind = 'otro' and v_msg = '' then raise exception 'DATOS:Escribí el aviso.'; end if;
  if (p_lat is null) <> (p_lng is null) or (p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180)) then raise exception 'DATOS:La ubicación no es válida.'; end if;
  if p_hours is null or p_hours < 1 or p_hours > 72 then raise exception 'DATOS:El aviso dura entre 1 y 72 horas.'; end if;
  update trip_notices set delay_min = p_delay, place = v_place, message = v_msg, lat = coalesce(p_lat, lat), lng = coalesce(p_lng, lng),
         updated_at = now(), author = v_me ->> 'name', expires_at = now() + make_interval(hours => p_hours)
   where resolved_at is null and expires_at > now() and kind = p_kind
     and route_id is not distinct from p_route and trip_date is not distinct from p_date and trip_time is not distinct from p_time
  returning * into n;
  if not found then
    insert into trip_notices (route_id, trip_date, trip_time, kind, delay_min, place, message, lat, lng, created_by, author, expires_at)
    values (p_route, p_date, p_time, p_kind, p_delay, v_place, v_msg, p_lat, p_lng, auth.uid(), v_me ->> 'name', now() + make_interval(hours => p_hours))
    returning * into n;
  end if;
  return public.notice_json(n, true);
end;
$$;
$fn$;
  execute $fn$
create or replace function public.notice_resolve(p_id uuid) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.acc_notice_actor('avisos.publicar'); n trip_notices;
begin
  update trip_notices set resolved_at = now(), resolved_by = auth.uid(), updated_at = now() where id = p_id and resolved_at is null returning * into n;
  if not found then raise exception 'DATOS:Ese aviso ya no está vigente.'; end if;
  return public.notice_json(n, true);
end;
$$;
$fn$;
  execute $fn$
create or replace function public.notice_list(p_days int default 3) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.acc_notice_actor('avisos.ver');
begin
  return coalesce((select jsonb_agg(public.notice_json(n, true) order by (n.resolved_at is null and n.expires_at > now()) desc, n.created_at desc)
    from trip_notices n where n.created_at > now() - make_interval(days => greatest(1, least(coalesce(p_days, 3), 60)))), '[]'::jsonb);
end;
$$;
$fn$;
end $notices$;

-- Flota: reportes por día ("Ver la flota") y atender alertas ("Atender alertas de la flota").
do $fleet$
begin
  if to_regclass('public.gps_positions') is null or to_regclass('public.fleet_alerts') is null then return; end if;  -- flota sin activar
  execute $fn$
create or replace function public.fleet_daily(p_from date, p_to date, p_vehicles uuid[] default null)
returns table (day date, vehicle_id uuid, code text, km numeric, moving_min numeric, idle_min numeric, max_speed int, avg_speed numeric, positions int, first_at timestamptz, last_at timestamptz)
language sql security definer set search_path = public stable as
$$
  with p as (
    select g.vehicle_id as vid, g.event_time as t, g.speed, g.lat, g.lng,
           (g.event_time at time zone 'America/Argentina/Jujuy')::date as d,
           lag(g.lat) over w as plat, lag(g.lng) over w as plng, lag(g.event_time) over w as pt, lag(g.speed) over w as pspeed, lag(g.ignition) over w as pign
      from gps_positions g
     where public.has_perm('flota.ver')
       and p_to - p_from <= 93
       and g.event_time >= (p_from::timestamp at time zone 'America/Argentina/Jujuy')
       and g.event_time <  ((p_to + 1)::timestamp at time zone 'America/Argentina/Jujuy')
       and (p_vehicles is null or g.vehicle_id = any (p_vehicles))
    window w as (partition by g.vehicle_id order by g.event_time)),
  s as (
    select p.*, extract(epoch from (t - pt)) as dt,
           6371008.8 * 2 * asin(least(1, sqrt(power(sin(radians(lat - plat) / 2), 2) + cos(radians(plat)) * cos(radians(lat)) * power(sin(radians(lng - plng) / 2), 2)))) as dist
      from p)
  select s.d, s.vid, v.code,
         round((coalesce(sum(s.dist) filter (where s.dt is not null and s.dt <= 300), 0) / 1000.0)::numeric, 1),
         round((coalesce(sum(s.dt) filter (where s.dt <= 300 and s.pspeed >= 5), 0) / 60.0)::numeric, 0),
         round((coalesce(sum(s.dt) filter (where s.dt <= 300 and s.pspeed < 5 and s.pign), 0) / 60.0)::numeric, 0),
         max(s.speed)::int, round((avg(s.speed) filter (where s.speed >= 5))::numeric, 1), count(*)::int, min(s.t), max(s.t)
    from s join vehicles v on v.id = s.vid
   group by s.d, s.vid, v.code
   order by s.d, v.code;
$$;
$fn$;
  execute $fn$
create or replace function public.fleet_ack_alert(p_id uuid) returns void language plpgsql security definer set search_path = public as
$$
begin
  if not public.has_perm('flota.alertas') then raise exception 'SIN_PERMISO'; end if;
  update fleet_alerts set ack_at = now(), ack_by = auth.uid() where id = p_id and ack_at is null;
end;
$$;
$fn$;
end $fleet$;

-- 9) PARA EMPEZAR ---------------------------------------------------------------------------------------
-- Los administradores que ya existían siguen siendo administradores generales: entran al ERP > Usuarios y permisos
-- y desde ahí crean a los demás, les dan perfiles y, si hace falta, permisos sueltos. No hace falta más SQL a mano.
-- Para ver quién es administrador general:   select a.email from public.admins a;
-- Para ver qué puede hacer una persona:       select public.acc_effective(id) from auth.users where email = 'persona@ejemplo.com';
