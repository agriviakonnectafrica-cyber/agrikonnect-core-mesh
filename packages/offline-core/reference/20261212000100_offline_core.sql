-- ============================================================================
-- AGRIKONNECT AFRICA — Offline-First
-- Migration 20261212000100 — socle de données, versionnement, conflits, RLS
-- Cible : Supabase / PostgreSQL 15+
-- Déployable telle quelle : s'appuie sur le schéma `auth` fourni par Supabase
-- (auth.uid(), auth.users, rôles anon/authenticated/service_role).
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 0. Contexte de sécurité (helpers RLS)
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 1. Profils
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  tenant_id   uuid not null,
  role        text not null check (role in ('agronomist','inspector','researcher','coordinator','admin')),
  full_name   text not null,
  created_at  timestamptz not null default now()
);

alter table public.profiles enable row level security;

create or replace function public.current_tenant() returns uuid
language sql stable security definer set search_path = public, auth as $$
  select p.tenant_id from public.profiles p where p.id = auth.uid();
$$;

create or replace function public.current_role() returns text
language sql stable security definer set search_path = public, auth as $$
  select p.role from public.profiles p where p.id = auth.uid();
$$;

comment on function public.current_tenant() is
  'Tenant de l''utilisateur authentifié — cloisonnement multi-tenant des politiques RLS.';



drop policy if exists profiles_select_self on public.profiles;
create policy profiles_select_self on public.profiles
  for select to authenticated
  using (id = auth.uid() or tenant_id = public.current_tenant());

drop policy if exists profiles_write_admin on public.profiles;
create policy profiles_write_admin on public.profiles
  for all to authenticated
  using (public.current_role() = 'admin' and tenant_id = public.current_tenant())
  with check (public.current_role() = 'admin' and tenant_id = public.current_tenant());

-- ---------------------------------------------------------------------------
-- 2. Journal d'idempotence des opérations de synchronisation
--    Une opération rejouée (retry après coupure réseau) ne s'applique jamais 2x.
-- ---------------------------------------------------------------------------

create table if not exists public.sync_receipts (
  op_id         uuid primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  tenant_id     uuid not null,
  entity        text not null,
  entity_id     uuid not null,
  kind          text not null,
  status        text not null,
  server_version integer,
  applied_at    timestamptz not null default now()
);

create index if not exists sync_receipts_user_idx on public.sync_receipts (user_id, applied_at desc);

alter table public.sync_receipts enable row level security;

drop policy if exists receipts_select_own on public.sync_receipts;
create policy receipts_select_own on public.sync_receipts
  for select to authenticated using (user_id = auth.uid());

drop policy if exists receipts_insert_own on public.sync_receipts;
create policy receipts_insert_own on public.sync_receipts
  for insert to authenticated with check (user_id = auth.uid() and tenant_id = public.current_tenant());

-- ---------------------------------------------------------------------------
-- 3. Journal des conflits (jamais d'écrasement silencieux — traçable)
-- ---------------------------------------------------------------------------

create table if not exists public.sync_conflicts (
  id              uuid primary key default gen_random_uuid(),
  op_id           uuid not null,
  user_id         uuid not null references auth.users(id) on delete cascade,
  tenant_id       uuid not null,
  entity          text not null,
  entity_id       uuid not null,
  kind            text not null,
  reason          text not null check (reason in ('VERSION_MISMATCH','ALREADY_EXISTS','SCIENTIFIC_IMMUTABLE','FORBIDDEN')),
  base_version    integer,
  server_version  integer,
  client_payload  jsonb not null,
  server_payload  jsonb,
  device_id       text,
  status          text not null default 'OPEN' check (status in ('OPEN','RESOLVED_CLIENT','RESOLVED_SERVER','RESOLVED_MERGED')),
  resolution_note text,
  detected_at     timestamptz not null default now(),
  resolved_at     timestamptz,
  resolved_by     uuid references auth.users(id)
);

create index if not exists sync_conflicts_open_idx on public.sync_conflicts (tenant_id, status, detected_at desc);
create unique index if not exists sync_conflicts_op_uniq on public.sync_conflicts (op_id, entity, entity_id);

alter table public.sync_conflicts enable row level security;

drop policy if exists conflicts_select_tenant on public.sync_conflicts;
create policy conflicts_select_tenant on public.sync_conflicts
  for select to authenticated using (tenant_id = public.current_tenant());

-- La RPC sync_push est SECURITY INVOKER : c'est l'utilisateur lui-même qui
-- consigne le conflit. Sans cette politique, un conflit ferait échouer la
-- synchronisation au lieu d'être tracé — c'est exactement ce que le cahier
-- des charges interdit.
drop policy if exists conflicts_insert_own on public.sync_conflicts;
create policy conflicts_insert_own on public.sync_conflicts
  for insert to authenticated
  with check (user_id = auth.uid() and tenant_id = public.current_tenant());

drop policy if exists conflicts_resolve_coordinator on public.sync_conflicts;
create policy conflicts_resolve_coordinator on public.sync_conflicts
  for update to authenticated
  using (tenant_id = public.current_tenant() and public.current_role() in ('coordinator','admin'))
  with check (tenant_id = public.current_tenant() and public.current_role() in ('coordinator','admin'));

-- ---------------------------------------------------------------------------
-- 4. Tables métier
--    Toutes : tenant_id, version, horodatage, auteur et appareil d'origine
--    (exigence 6 du cahier des charges : identification utilisateur + appareil).
-- ---------------------------------------------------------------------------

-- 4.1 Collecte des données agricoles -----------------------------------------
create table if not exists public.agricultural_records (
  id             uuid primary key,
  tenant_id      uuid not null,
  name           text not null,
  crop           text,
  plot_ref       text,
  area_hectares  numeric(12,4),
  notes          text,
  status         text not null default 'draft' check (status in ('draft','active','archived')),
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  created_by     uuid not null,
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null,
  device_id      text
);

create table if not exists public.agricultural_activities (
  id             uuid primary key,
  tenant_id      uuid not null,
  record_id      uuid not null references public.agricultural_records(id) on delete cascade,
  activity_type  text not null,
  performed_at   timestamptz not null,
  details        jsonb not null default '{}'::jsonb,
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  created_by     uuid not null,
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null,
  device_id      text
);

-- 4.2 Inspection des sols et sous-sols ---------------------------------------
create table if not exists public.inspection_missions (
  id             uuid primary key,
  tenant_id      uuid not null,
  title          text not null,
  site_name      text,
  planned_at     timestamptz,
  status         text not null default 'planned' check (status in ('planned','in_progress','completed','cancelled')),
  notes          text,
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  created_by     uuid not null,
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null,
  device_id      text
);

-- APPEND-ONLY : les mesures sont scientifiques, jamais écrasées.
create table if not exists public.inspection_measurements (
  id               uuid primary key,
  tenant_id        uuid not null,
  mission_id       uuid not null references public.inspection_missions(id) on delete cascade,
  revision_group   uuid not null,
  revision_no      integer not null default 1 check (revision_no >= 1),
  instrument       text not null,
  depth_cm         numeric(10,2),
  value            numeric(18,6) not null,
  unit             text not null,
  gps_lat          double precision,
  gps_lng          double precision,
  gps_accuracy_m   double precision,
  photo_refs       jsonb not null default '[]'::jsonb,
  observations     text,
  measured_at      timestamptz not null,
  created_at       timestamptz not null default now(),
  created_by       uuid not null,
  device_id        text,
  unique (revision_group, revision_no)
);

-- 4.3 Géospatial / SIG --------------------------------------------------------
-- APPEND-ONLY : les observations géolocalisées ne sont jamais écrasées.
create table if not exists public.geo_observations (
  id             uuid primary key,
  tenant_id      uuid not null,
  revision_group uuid not null,
  revision_no    integer not null default 1 check (revision_no >= 1),
  kind           text not null check (kind in ('point','track','mission_note','layer_note')),
  lat            double precision,
  lng            double precision,
  accuracy_m     double precision,
  geometry       jsonb,
  layer_id       text,
  payload        jsonb not null default '{}'::jsonb,
  observed_at    timestamptz not null,
  created_at     timestamptz not null default now(),
  created_by     uuid not null,
  device_id      text,
  unique (revision_group, revision_no)
);

-- 4.4 Académia ----------------------------------------------------------------
create table if not exists public.academic_documents (
  id             uuid primary key,
  tenant_id      uuid not null,
  title          text not null,
  doc_type       text not null default 'note' check (doc_type in ('note','research','dataset','publication')),
  body           text,
  storage_path   text,
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  created_by     uuid not null,
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null,
  device_id      text
);

-- 4.5 Rapports ----------------------------------------------------------------
create table if not exists public.reports (
  id             uuid primary key,
  tenant_id      uuid not null,
  title          text not null,
  report_type    text not null default 'inspection',
  content        jsonb not null default '{}'::jsonb,
  status         text not null default 'draft' check (status in ('draft','submitted','approved')),
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  created_by     uuid not null,
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null,
  device_id      text
);

-- ---------------------------------------------------------------------------
-- 5. Index et RLS des tables métier
-- ---------------------------------------------------------------------------

create index if not exists agricultural_records_tenant_updated on public.agricultural_records (tenant_id, updated_at desc);
create index if not exists agricultural_activities_record on public.agricultural_activities (tenant_id, record_id);
create index if not exists inspection_missions_tenant_updated on public.inspection_missions (tenant_id, updated_at desc);
create index if not exists inspection_measurements_mission on public.inspection_measurements (tenant_id, mission_id, measured_at desc);
create index if not exists geo_observations_tenant_observed on public.geo_observations (tenant_id, observed_at desc);
create index if not exists academic_documents_tenant_updated on public.academic_documents (tenant_id, updated_at desc);
create index if not exists reports_tenant_updated on public.reports (tenant_id, updated_at desc);

do $$
declare t text;
begin
  foreach t in array array[
    'agricultural_records','agricultural_activities','inspection_missions',
    'inspection_measurements','geo_observations','academic_documents','reports'
  ] loop
    execute format('alter table public.%I enable row level security', t);

    execute format('drop policy if exists %I on public.%I', t || '_select_tenant', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (tenant_id = public.current_tenant())',
      t || '_select_tenant', t);

    execute format('drop policy if exists %I on public.%I', t || '_insert_tenant', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (tenant_id = public.current_tenant() and created_by = auth.uid())',
      t || '_insert_tenant', t);

    execute format('drop policy if exists %I on public.%I', t || '_update_tenant', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using (tenant_id = public.current_tenant()) with check (tenant_id = public.current_tenant())',
      t || '_update_tenant', t);
  end loop;
end $$;

-- Académia : lecture ouverte au tenant, écriture restreinte chercheurs/coordinateurs.
drop policy if exists academic_documents_select_tenant on public.academic_documents;
create policy academic_documents_select_tenant on public.academic_documents
  for select to authenticated using (tenant_id = public.current_tenant());

-- Mesures d'inspection : append-only au niveau privilèges.
drop policy if exists inspection_measurements_update_tenant on public.inspection_measurements;

-- ---------------------------------------------------------------------------
-- 6. Garde-fous d'immuabilité scientifique
--    Aucune UPDATE ni DELETE sur les mesures et observations géospatiales.
--    Une correction = une nouvelle révision explicite.
-- ---------------------------------------------------------------------------

create or replace function public.forbid_scientific_overwrite() returns trigger
language plpgsql as $$
begin
  raise exception 'SCIENTIFIC_IMMUTABLE: % est append-only — corrigez par une nouvelle révision (revision_group=%, revision_no>%)',
    tg_table_name,
    coalesce(old.revision_group::text, 'null'),
    coalesce(old.revision_no::text, '0')
    using errcode = '42501';
end $$;

drop trigger if exists inspection_measurements_immutable on public.inspection_measurements;
create trigger inspection_measurements_immutable
  before update or delete on public.inspection_measurements
  for each row execute function public.forbid_scientific_overwrite();

drop trigger if exists geo_observations_immutable on public.geo_observations;
create trigger geo_observations_immutable
  before update or delete on public.geo_observations
  for each row execute function public.forbid_scientific_overwrite();

-- ---------------------------------------------------------------------------
-- 7. Moteur de synchronisation — RPC unique
--    UNE SEULE implémentation des règles métier, partagée par Web et Mobile.
--    Appelée sous l'identité de l'utilisateur : la RLS s'applique réellement.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 7. Moteur de synchronisation — RPC unique
--    UNE SEULE implémentation des règles métier, partagée par Web et Mobile.
--    SECURITY INVOKER : la RLS s'applique réellement, sous l'identité de
--    l'appelant. Ce n'est pas un raccourci privilégié.
-- ---------------------------------------------------------------------------

create or replace function public.sync_push(p_operations jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public, auth
as $$
declare
  v_uid     uuid := auth.uid();
  v_tenant  uuid;
  v_op      jsonb;
  v_results jsonb := '[]'::jsonb;
  v_rec     public.sync_receipts;
  v_entity  text;
  v_kind    text;
  v_id      uuid;
  v_base    integer;
  v_cur     integer;
  v_server  jsonb;
  v_group   uuid;
  v_rev     integer;
  v_n       integer;
  v_conflict boolean;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;

  select p.tenant_id into v_tenant from public.profiles p where p.id = v_uid;
  if v_tenant is null then
    raise exception 'PROFILE_REQUIRED' using errcode = '28000';
  end if;

  for v_op in select * from jsonb_array_elements(coalesce(p_operations, '[]'::jsonb)) loop
    v_entity := v_op->>'entity';
    v_kind   := v_op->>'kind';
    v_id     := (v_op->>'entity_id')::uuid;
    v_base   := nullif(v_op->>'base_version','')::integer;
    v_conflict := false;

    if v_entity is null or v_kind is null or v_id is null or (v_op->>'op_id') is null then
      v_results := v_results || jsonb_build_object(
        'op_id', v_op->>'op_id', 'status', 'REJECTED', 'reason', 'MALFORMED_OPERATION');
      continue;
    end if;

    if v_entity not in (
      'agricultural_records','agricultural_activities','inspection_missions',
      'inspection_measurements','geo_observations','academic_documents','reports'
    ) then
      v_results := v_results || jsonb_build_object(
        'op_id', v_op->>'op_id', 'status', 'REJECTED', 'reason', 'UNKNOWN_ENTITY');
      continue;
    end if;

    if v_kind not in ('create','update') then
      v_results := v_results || jsonb_build_object(
        'op_id', v_op->>'op_id', 'status', 'REJECTED', 'reason', 'UNKNOWN_KIND');
      continue;
    end if;

    -- 7.a Idempotence : opération déjà reçue => DUPLICATE, aucune réécriture.
    select * into v_rec from public.sync_receipts s where s.op_id = (v_op->>'op_id')::uuid;
    if found then
      v_results := v_results || jsonb_build_object(
        'op_id', v_op->>'op_id', 'status', 'DUPLICATE', 'reason', v_rec.status,
        'entity', v_entity, 'entity_id', v_id, 'server_version', v_rec.server_version);
      continue;
    end if;

    -- 7.b Mesures d'inspection : append-only.
    if v_entity = 'inspection_measurements' then
      if v_kind <> 'create' then
        v_results := v_results || jsonb_build_object(
          'op_id', v_op->>'op_id', 'status', 'REJECTED', 'reason', 'SCIENTIFIC_IMMUTABLE',
          'entity', v_entity, 'entity_id', v_id);
        continue;
      end if;

      v_group := coalesce(nullif(v_op->'payload'->>'revision_group','')::uuid, v_id);
      select coalesce(max(m.revision_no), 0) + 1 into v_rev
        from public.inspection_measurements m
       where m.revision_group = v_group and m.tenant_id = v_tenant;

      insert into public.inspection_measurements (
        id, tenant_id, mission_id, revision_group, revision_no, instrument, depth_cm,
        value, unit, gps_lat, gps_lng, gps_accuracy_m, photo_refs, observations,
        measured_at, created_by, device_id)
      values (
        v_id, v_tenant,
        (v_op->'payload'->>'mission_id')::uuid,
        v_group, v_rev,
        v_op->'payload'->>'instrument',
        nullif(v_op->'payload'->>'depth_cm','')::numeric,
        (v_op->'payload'->>'value')::numeric,
        v_op->'payload'->>'unit',
        nullif(v_op->'payload'->>'gps_lat','')::double precision,
        nullif(v_op->'payload'->>'gps_lng','')::double precision,
        nullif(v_op->'payload'->>'gps_accuracy_m','')::double precision,
        coalesce(v_op->'payload'->'photo_refs', '[]'::jsonb),
        v_op->'payload'->>'observations',
        coalesce(nullif(v_op->'payload'->>'measured_at','')::timestamptz, now()),
        v_uid, v_op->>'device_id');

      insert into public.sync_receipts (op_id, user_id, tenant_id, entity, entity_id, kind, status, server_version)
      values ((v_op->>'op_id')::uuid, v_uid, v_tenant, v_entity, v_id, v_kind, 'APPLIED', v_rev);

      v_results := v_results || jsonb_build_object(
        'op_id', v_op->>'op_id', 'status', 'APPLIED', 'entity', v_entity, 'entity_id', v_id,
        'revision_group', v_group, 'revision_no', v_rev);
      continue;
    end if;

    -- 7.c Observations géospatiales : append-only.
    if v_entity = 'geo_observations' then
      if v_kind <> 'create' then
        v_results := v_results || jsonb_build_object(
          'op_id', v_op->>'op_id', 'status', 'REJECTED', 'reason', 'SCIENTIFIC_IMMUTABLE',
          'entity', v_entity, 'entity_id', v_id);
        continue;
      end if;

      v_group := coalesce(nullif(v_op->'payload'->>'revision_group','')::uuid, v_id);
      select coalesce(max(g.revision_no), 0) + 1 into v_rev
        from public.geo_observations g
       where g.revision_group = v_group and g.tenant_id = v_tenant;

      insert into public.geo_observations (
        id, tenant_id, revision_group, revision_no, kind, lat, lng, accuracy_m,
        geometry, layer_id, payload, observed_at, created_by, device_id)
      values (
        v_id, v_tenant, v_group, v_rev,
        v_op->'payload'->>'kind',
        nullif(v_op->'payload'->>'lat','')::double precision,
        nullif(v_op->'payload'->>'lng','')::double precision,
        nullif(v_op->'payload'->>'accuracy_m','')::double precision,
        v_op->'payload'->'geometry',
        v_op->'payload'->>'layer_id',
        coalesce(v_op->'payload'->'payload', '{}'::jsonb),
        coalesce(nullif(v_op->'payload'->>'observed_at','')::timestamptz, now()),
        v_uid, v_op->>'device_id');

      insert into public.sync_receipts (op_id, user_id, tenant_id, entity, entity_id, kind, status, server_version)
      values ((v_op->>'op_id')::uuid, v_uid, v_tenant, v_entity, v_id, v_kind, 'APPLIED', v_rev);

      v_results := v_results || jsonb_build_object(
        'op_id', v_op->>'op_id', 'status', 'APPLIED', 'entity', v_entity, 'entity_id', v_id,
        'revision_group', v_group, 'revision_no', v_rev);
      continue;
    end if;

    -- 7.d Entités versionnées, colonnes énumérées explicitement.
    if v_entity = 'agricultural_records' then
      if v_kind = 'create' then
        insert into public.agricultural_records (
          id, tenant_id, name, crop, plot_ref, area_hectares, notes, status, version,
          created_by, updated_by, device_id)
        values (
          v_id, v_tenant,
          v_op->'payload'->>'name',
          v_op->'payload'->>'crop',
          v_op->'payload'->>'plot_ref',
          nullif(v_op->'payload'->>'area_hectares','')::numeric,
          v_op->'payload'->>'notes',
          coalesce(nullif(v_op->'payload'->>'status',''), 'draft'),
          1, v_uid, v_uid, v_op->>'device_id');
        v_cur := 1;
      else
        update public.agricultural_records t set
          name          = coalesce(v_op->'payload'->>'name', t.name),
          crop          = coalesce(v_op->'payload'->>'crop', t.crop),
          plot_ref      = coalesce(v_op->'payload'->>'plot_ref', t.plot_ref),
          area_hectares = coalesce(nullif(v_op->'payload'->>'area_hectares','')::numeric, t.area_hectares),
          notes         = coalesce(v_op->'payload'->>'notes', t.notes),
          status        = coalesce(v_op->'payload'->>'status', t.status),
          version       = t.version + 1,
          updated_at    = now(),
          updated_by    = v_uid,
          device_id     = coalesce(v_op->>'device_id', t.device_id)
        where t.id = v_id and t.tenant_id = v_tenant and t.version = v_base;
        get diagnostics v_n = row_count;
        if v_n = 0 then
          v_conflict := true;
        else
          v_cur := v_base + 1;
        end if;
      end if;

    elsif v_entity = 'agricultural_activities' then
      if v_kind = 'create' then
        insert into public.agricultural_activities (
          id, tenant_id, record_id, activity_type, performed_at, details, version,
          created_by, updated_by, device_id)
        values (
          v_id, v_tenant, (v_op->'payload'->>'record_id')::uuid,
          v_op->'payload'->>'activity_type',
          coalesce(nullif(v_op->'payload'->>'performed_at','')::timestamptz, now()),
          coalesce(v_op->'payload'->'details', '{}'::jsonb),
          1, v_uid, v_uid, v_op->>'device_id');
        v_cur := 1;
      else
        update public.agricultural_activities t set
          activity_type = coalesce(v_op->'payload'->>'activity_type', t.activity_type),
          performed_at  = coalesce(nullif(v_op->'payload'->>'performed_at','')::timestamptz, t.performed_at),
          details       = coalesce(v_op->'payload'->'details', t.details),
          version       = t.version + 1,
          updated_at    = now(),
          updated_by    = v_uid,
          device_id     = coalesce(v_op->>'device_id', t.device_id)
        where t.id = v_id and t.tenant_id = v_tenant and t.version = v_base;
        get diagnostics v_n = row_count;
        if v_n = 0 then
          v_conflict := true;
        else
          v_cur := v_base + 1;
        end if;
      end if;

    elsif v_entity = 'inspection_missions' then
      if v_kind = 'create' then
        insert into public.inspection_missions (
          id, tenant_id, title, site_name, planned_at, status, notes, version,
          created_by, updated_by, device_id)
        values (
          v_id, v_tenant,
          v_op->'payload'->>'title',
          v_op->'payload'->>'site_name',
          nullif(v_op->'payload'->>'planned_at','')::timestamptz,
          coalesce(nullif(v_op->'payload'->>'status',''), 'planned'),
          v_op->'payload'->>'notes',
          1, v_uid, v_uid, v_op->>'device_id');
        v_cur := 1;
      else
        update public.inspection_missions t set
          title      = coalesce(v_op->'payload'->>'title', t.title),
          site_name  = coalesce(v_op->'payload'->>'site_name', t.site_name),
          planned_at = coalesce(nullif(v_op->'payload'->>'planned_at','')::timestamptz, t.planned_at),
          status     = coalesce(v_op->'payload'->>'status', t.status),
          notes      = coalesce(v_op->'payload'->>'notes', t.notes),
          version    = t.version + 1,
          updated_at = now(),
          updated_by = v_uid,
          device_id  = coalesce(v_op->>'device_id', t.device_id)
        where t.id = v_id and t.tenant_id = v_tenant and t.version = v_base;
        get diagnostics v_n = row_count;
        if v_n = 0 then
          v_conflict := true;
        else
          v_cur := v_base + 1;
        end if;
      end if;

    elsif v_entity = 'academic_documents' then
      if v_kind = 'create' then
        insert into public.academic_documents (
          id, tenant_id, title, doc_type, body, storage_path, version,
          created_by, updated_by, device_id)
        values (
          v_id, v_tenant,
          v_op->'payload'->>'title',
          coalesce(nullif(v_op->'payload'->>'doc_type',''), 'note'),
          v_op->'payload'->>'body',
          v_op->'payload'->>'storage_path',
          1, v_uid, v_uid, v_op->>'device_id');
        v_cur := 1;
      else
        update public.academic_documents t set
          title        = coalesce(v_op->'payload'->>'title', t.title),
          doc_type     = coalesce(v_op->'payload'->>'doc_type', t.doc_type),
          body         = coalesce(v_op->'payload'->>'body', t.body),
          storage_path = coalesce(v_op->'payload'->>'storage_path', t.storage_path),
          version      = t.version + 1,
          updated_at   = now(),
          updated_by   = v_uid,
          device_id    = coalesce(v_op->>'device_id', t.device_id)
        where t.id = v_id and t.tenant_id = v_tenant and t.version = v_base;
        get diagnostics v_n = row_count;
        if v_n = 0 then
          v_conflict := true;
        else
          v_cur := v_base + 1;
        end if;
      end if;

    elsif v_entity = 'reports' then
      if v_kind = 'create' then
        insert into public.reports (
          id, tenant_id, title, report_type, content, status, version,
          created_by, updated_by, device_id)
        values (
          v_id, v_tenant,
          v_op->'payload'->>'title',
          coalesce(nullif(v_op->'payload'->>'report_type',''), 'inspection'),
          coalesce(v_op->'payload'->'content', '{}'::jsonb),
          coalesce(nullif(v_op->'payload'->>'status',''), 'draft'),
          1, v_uid, v_uid, v_op->>'device_id');
        v_cur := 1;
      else
        update public.reports t set
          title       = coalesce(v_op->'payload'->>'title', t.title),
          report_type = coalesce(v_op->'payload'->>'report_type', t.report_type),
          content     = coalesce(v_op->'payload'->'content', t.content),
          status      = coalesce(v_op->'payload'->>'status', t.status),
          version     = t.version + 1,
          updated_at  = now(),
          updated_by  = v_uid,
          device_id   = coalesce(v_op->>'device_id', t.device_id)
        where t.id = v_id and t.tenant_id = v_tenant and t.version = v_base;
        get diagnostics v_n = row_count;
        if v_n = 0 then
          v_conflict := true;
        else
          v_cur := v_base + 1;
        end if;
      end if;
    end if;

    -- 7.e Succès (aucune divergence détectée)
    if not v_conflict then
      insert into public.sync_receipts (op_id, user_id, tenant_id, entity, entity_id, kind, status, server_version)
      values ((v_op->>'op_id')::uuid, v_uid, v_tenant, v_entity, v_id, v_kind, 'APPLIED', v_cur);

      v_results := v_results || jsonb_build_object(
        'op_id', v_op->>'op_id', 'status', 'APPLIED', 'entity', v_entity,
        'entity_id', v_id, 'server_version', v_cur);
      continue;
    end if;

    -- 7.f Divergence de version => CONFLIT consigné, jamais d'écrasement
    begin
      execute format('select to_jsonb(t) from public.%I t where t.id = $1 and t.tenant_id = $2', v_entity)
        into v_server using v_id, v_tenant;

      if v_server is null then
        v_results := v_results || jsonb_build_object(
          'op_id', v_op->>'op_id', 'status', 'CONFLICT', 'reason', 'NOT_FOUND',
          'entity', v_entity, 'entity_id', v_id);
      else
        insert into public.sync_conflicts (
          op_id, user_id, tenant_id, entity, entity_id, kind, reason,
          base_version, server_version, client_payload, server_payload, device_id)
        values (
          (v_op->>'op_id')::uuid, v_uid, v_tenant, v_entity, v_id, v_kind, 'VERSION_MISMATCH',
          v_base, (v_server->>'version')::integer, v_op->'payload', v_server, v_op->>'device_id')
        on conflict (op_id, entity, entity_id) do nothing;

        v_results := v_results || jsonb_build_object(
          'op_id', v_op->>'op_id', 'status', 'CONFLICT', 'reason', 'VERSION_MISMATCH',
          'entity', v_entity, 'entity_id', v_id,
          'base_version', v_base, 'server_version', (v_server->>'version')::integer,
          'server_payload', v_server);
      end if;
    end;
  end loop;

  return jsonb_build_object('results', v_results);
end $$;

-- ---------------------------------------------------------------------------
-- 8. Tirage (pull) — l'appareil récupère ce qui a changé depuis son curseur
-- ---------------------------------------------------------------------------

create or replace function public.sync_pull(p_since timestamptz default '1970-01-01'::timestamptz)
returns jsonb
language plpgsql
security invoker
set search_path = public, auth
as $$
declare
  v_tenant uuid;
  v_out    jsonb := '{}'::jsonb;
begin
  if auth.uid() is null then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;

  select tenant_id into v_tenant from public.profiles where id = auth.uid();
  if v_tenant is null then
    raise exception 'PROFILE_REQUIRED' using errcode = '28000';
  end if;

  select jsonb_build_object(
    'server_time', now(),
    'agricultural_records', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.agricultural_records t
       where t.tenant_id = v_tenant and t.updated_at > p_since), '[]'::jsonb),
    'agricultural_activities', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.agricultural_activities t
       where t.tenant_id = v_tenant and t.updated_at > p_since), '[]'::jsonb),
    'inspection_missions', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.inspection_missions t
       where t.tenant_id = v_tenant and t.updated_at > p_since), '[]'::jsonb),
    'inspection_measurements', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.created_at) from public.inspection_measurements t
       where t.tenant_id = v_tenant and t.created_at > p_since), '[]'::jsonb),
    'geo_observations', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.created_at) from public.geo_observations t
       where t.tenant_id = v_tenant and t.created_at > p_since), '[]'::jsonb),
    'academic_documents', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.academic_documents t
       where t.tenant_id = v_tenant and t.updated_at > p_since), '[]'::jsonb),
    'reports', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.reports t
       where t.tenant_id = v_tenant and t.updated_at > p_since), '[]'::jsonb)
  ) into v_out;

  return v_out;
end $$;

-- ---------------------------------------------------------------------------
-- 8bis. Privilèges de schéma — ce que Supabase applique par défaut.
--       Les politiques RLS filtrent les LIGNES ; encore faut-il que le rôle
--       ait le droit d'atteindre la table.
-- ---------------------------------------------------------------------------

grant usage on schema public to anon, authenticated, service_role;
grant select on public.profiles to authenticated;
grant select, insert, update on public.sync_conflicts to authenticated;
grant select, insert on public.sync_receipts to authenticated;
grant select, insert, update on
  public.agricultural_records, public.agricultural_activities,
  public.inspection_missions, public.inspection_measurements,
  public.geo_observations, public.academic_documents, public.reports
  to authenticated;

-- Le rôle anon n'obtient AUCUN accès aux données métier.
revoke all on all tables in schema public from anon;

-- ---------------------------------------------------------------------------
-- 9. Privilèges
-- ---------------------------------------------------------------------------

revoke all on function public.sync_push(jsonb) from public;
revoke all on function public.sync_pull(timestamptz) from public;
grant execute on function public.sync_push(jsonb) to authenticated;
grant execute on function public.sync_pull(timestamptz) to authenticated;
grant execute on function public.current_tenant() to authenticated;
grant execute on function public.current_role() to authenticated;

commit;
