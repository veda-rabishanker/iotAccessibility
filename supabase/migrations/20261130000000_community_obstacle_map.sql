-- Community obstacle map (step 4).
-- Tables for merged obstacles and raw sightings, and the RPCs the app calls.
-- The app never writes tables directly: row-level security is on and writes go through
-- the security-definer functions below.
--
-- Numbers here (merge radius, lifetimes, thresholds) keep in sync with rules.ts
-- (src/lib/obstacle-map/rules.ts). Search for "keep in sync with rules.ts".

create extension if not exists postgis with schema extensions;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create type public.obstacle_kind as enum (
  'overhead', 'pole', 'barrier', 'construction', 'blocked-sidewalk', 'surface', 'other'
);

create table public.obstacles (
  id uuid primary key default gen_random_uuid(),
  kind public.obstacle_kind not null,
  label text not null check (char_length(label) between 1 and 80),
  place text check (place is null or char_length(place) <= 120),
  -- Accuracy-weighted average of the merged sightings. The running sums below let a new
  -- sighting update the average without re-reading every sighting.
  location extensions.geography(Point, 4326) not null,
  weight_sum double precision not null check (weight_sum > 0),
  lat_weighted double precision not null,
  lng_weighted double precision not null,
  first_seen timestamptz not null,
  last_seen timestamptz not null,
  sightings integer not null default 1,
  reporters integer not null default 1,
  created_at timestamptz not null default now()
);

create index obstacles_location_idx on public.obstacles using gist (location);
create index obstacles_kind_idx on public.obstacles (kind);

-- Raw reports. No photos, names or accounts; device_id is a random per-install id.
create table public.sightings (
  id bigint generated always as identity primary key,
  obstacle_id uuid not null references public.obstacles (id) on delete cascade,
  kind public.obstacle_kind not null,
  label text not null,
  place text,
  location extensions.geography(Point, 4326) not null,
  accuracy_m real not null,
  side text check (side is null or side in ('left', 'ahead', 'right')),
  confidence real not null,
  seen_at timestamptz not null,
  device_id text not null,
  source text not null check (source in ('camera', 'manual')),
  received_at timestamptz not null default now()
);

create index sightings_obstacle_idx on public.sightings (obstacle_id);

-- Distinct devices that reported an obstacle or said it is still there.
create table public.obstacle_reporters (
  obstacle_id uuid not null references public.obstacles (id) on delete cascade,
  device_id text not null,
  primary key (obstacle_id, device_id)
);

-- Latest "not there any more" from each device.
create table public.obstacle_denials (
  obstacle_id uuid not null references public.obstacles (id) on delete cascade,
  device_id text not null,
  denied_at timestamptz not null,
  primary key (obstacle_id, device_id)
);

alter table public.obstacles enable row level security;
alter table public.sightings enable row level security;
alter table public.obstacle_reporters enable row level security;
alter table public.obstacle_denials enable row level security;

-- Anyone using the app can read the merged obstacles. Sightings, reporters and denials
-- hold device ids, so they have no read policy: only the functions below touch them.
create policy "Anyone can read obstacles" on public.obstacles
  for select to anon, authenticated using (true);

revoke insert, update, delete, truncate on public.obstacles from anon, authenticated;
revoke all on public.sightings, public.obstacle_reporters, public.obstacle_denials from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Rules (keep in sync with rules.ts)
-- ---------------------------------------------------------------------------

create function public.obstacle_merge_radius_m(k public.obstacle_kind)
returns double precision
language sql immutable
set search_path = ''
as $$
  select case when k in ('construction', 'blocked-sidewalk') then 25.0 else 10.0 end;
$$;

create function public.obstacle_lifetime(k public.obstacle_kind)
returns interval
language sql immutable
set search_path = ''
as $$
  select case k
    when 'blocked-sidewalk' then interval '1 day'
    when 'barrier' then interval '14 days'
    when 'construction' then interval '14 days'
    else interval '60 days'
  end;
$$;

-- Confirmed (2+ reporters): the kind's lifetime. Unconfirmed: at most 3 days.
create function public.obstacle_expires_at(o public.obstacles)
returns timestamptz
language sql stable
set search_path = ''
as $$
  select o.last_seen + case
    when o.reporters >= 2 then public.obstacle_lifetime(o.kind)
    else least(public.obstacle_lifetime(o.kind), interval '3 days')
  end;
$$;

-- Resolved: 2+ distinct devices said "not there" after the last sighting.
create function public.obstacle_status(o public.obstacles, at_time timestamptz)
returns text
language sql stable
set search_path = ''
as $$
  select case
    when (
      select count(*) from public.obstacle_denials d
      where d.obstacle_id = o.id and d.denied_at > o.last_seen
    ) >= 2 then 'resolved'
    when at_time >= public.obstacle_expires_at(o) then 'expired'
    when o.reporters >= 2 then 'confirmed'
    else 'unconfirmed'
  end;
$$;

-- The MappedObstacle shape the app expects (camelCase JSON).
create function public.obstacle_json(o public.obstacles, at_time timestamptz)
returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', o.id,
    'kind', o.kind,
    'label', o.label,
    'place', o.place,
    'location', jsonb_build_object('lat', o.lat_weighted / o.weight_sum, 'lng', o.lng_weighted / o.weight_sum),
    'firstSeen', o.first_seen,
    'lastSeen', o.last_seen,
    'sightings', o.sightings,
    'reporters', o.reporters,
    'status', public.obstacle_status(o, at_time),
    'expiresAt', public.obstacle_expires_at(o)
  );
$$;

-- ---------------------------------------------------------------------------
-- RPCs called by the app
-- ---------------------------------------------------------------------------

-- Store a sighting and merge it into a nearby obstacle of the same kind, or create one.
-- Merging happens here, under a per-kind lock, so two phones reporting at the same moment
-- cannot create duplicates. Rejected reports raise 'rejected: <reason>'.
create function public.report_sighting(
  p_kind text,
  p_label text,
  p_lat double precision,
  p_lng double precision,
  p_accuracy_m double precision,
  p_confidence double precision,
  p_seen_at timestamptz,
  p_device_id text,
  p_source text,
  p_side text default null,
  p_place text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_kind public.obstacle_kind;
  v_label text := btrim(coalesce(p_label, ''));
  v_place text := nullif(btrim(coalesce(p_place, '')), '');
  v_point extensions.geography;
  v_weight double precision;
  v_target_id uuid;
  v_id uuid;
begin
  -- Rejecting reports (keep in sync with rules.ts)
  if p_lat is null or p_lng is null or abs(p_lat) > 90 or abs(p_lng) > 180
     or v_label = '' or char_length(v_label) > 80
     or coalesce(p_device_id, '') = '' or char_length(p_device_id) > 64
     or p_source is null or p_source not in ('camera', 'manual')
     or (p_side is not null and p_side not in ('left', 'ahead', 'right'))
     or (v_place is not null and char_length(v_place) > 120)
     or p_kind is null
     or p_kind not in (select unnest(enum_range(null::public.obstacle_kind))::text) then
    raise exception 'rejected: invalid' using errcode = '22023';
  end if;
  if p_accuracy_m is null or p_accuracy_m < 0 or p_accuracy_m > 30 then
    raise exception 'rejected: accuracy' using errcode = '22023';
  end if;
  if p_confidence is null or p_confidence < 0.5 or p_confidence > 1 then
    raise exception 'rejected: confidence' using errcode = '22023';
  end if;
  if p_seen_at is null
     or p_seen_at > v_now + interval '10 minutes'
     or p_seen_at < v_now - interval '24 hours' then
    raise exception 'rejected: time' using errcode = '22023';
  end if;

  v_kind := p_kind::public.obstacle_kind;
  v_point := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography;
  v_weight := 1.0 / power(greatest(p_accuracy_m, 1.0), 2);

  -- One report of a given kind merges at a time.
  perform pg_advisory_xact_lock(hashtext('obstacle-map:' || v_kind::text));

  select o.id into v_target_id
  from public.obstacles o
  where o.kind = v_kind
    and extensions.st_dwithin(o.location, v_point, public.obstacle_merge_radius_m(v_kind))
    and v_now < public.obstacle_expires_at(o)
  order by extensions.st_distance(o.location, v_point)
  limit 1;

  if v_target_id is null then
    insert into public.obstacles (
      kind, label, place, location, weight_sum, lat_weighted, lng_weighted,
      first_seen, last_seen, sightings, reporters
    ) values (
      v_kind, v_label, v_place, v_point, v_weight, p_lat * v_weight, p_lng * v_weight,
      p_seen_at, p_seen_at, 1, 1
    )
    returning id into v_id;
    insert into public.obstacle_reporters (obstacle_id, device_id) values (v_id, p_device_id);
  else
    v_id := v_target_id;
    insert into public.obstacle_reporters (obstacle_id, device_id)
    values (v_id, p_device_id)
    on conflict do nothing;

    update public.obstacles o set
      weight_sum = o.weight_sum + v_weight,
      lat_weighted = o.lat_weighted + p_lat * v_weight,
      lng_weighted = o.lng_weighted + p_lng * v_weight,
      location = extensions.st_setsrid(
        extensions.st_makepoint(
          (o.lng_weighted + p_lng * v_weight) / (o.weight_sum + v_weight),
          (o.lat_weighted + p_lat * v_weight) / (o.weight_sum + v_weight)
        ),
        4326
      )::extensions.geography,
      first_seen = least(o.first_seen, p_seen_at),
      last_seen = greatest(o.last_seen, p_seen_at),
      sightings = o.sightings + 1,
      place = coalesce(o.place, v_place),
      reporters = (select count(*) from public.obstacle_reporters r where r.obstacle_id = o.id)
    where o.id = v_id;
  end if;

  insert into public.sightings (
    obstacle_id, kind, label, place, location, accuracy_m, side, confidence, seen_at, device_id, source
  ) values (
    v_id, v_kind, v_label, v_place, v_point, p_accuracy_m, p_side, p_confidence, p_seen_at, p_device_id, p_source
  );

  return jsonb_build_object('obstacleId', v_id, 'merged', v_target_id is not null);
end;
$$;

-- "Is it still there?" true counts as a reporter and pushes expiry forward;
-- false counts towards resolving. Expired obstacles are left alone.
create function public.confirm_obstacle(p_obstacle_id uuid, p_still_there boolean, p_device_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_obstacle public.obstacles;
begin
  if p_still_there is null or coalesce(p_device_id, '') = '' or char_length(p_device_id) > 64 then
    raise exception 'rejected: invalid' using errcode = '22023';
  end if;

  select * into v_obstacle from public.obstacles where id = p_obstacle_id for update;
  if not found then
    raise exception 'not found: obstacle %', p_obstacle_id using errcode = 'P0002';
  end if;
  if v_now >= public.obstacle_expires_at(v_obstacle) then
    return;
  end if;

  if p_still_there then
    insert into public.obstacle_reporters (obstacle_id, device_id)
    values (p_obstacle_id, p_device_id)
    on conflict do nothing;
    delete from public.obstacle_denials where obstacle_id = p_obstacle_id and device_id = p_device_id;
    update public.obstacles o set
      last_seen = greatest(o.last_seen, v_now),
      reporters = (select count(*) from public.obstacle_reporters r where r.obstacle_id = o.id)
    where o.id = p_obstacle_id;
  else
    insert into public.obstacle_denials (obstacle_id, device_id, denied_at)
    values (p_obstacle_id, p_device_id, v_now)
    on conflict (obstacle_id, device_id) do update set denied_at = excluded.denied_at;
  end if;
end;
$$;

-- Obstacles within p_radius_m of a point, nearest first. Hides expired and resolved.
create function public.obstacles_near(p_lat double precision, p_lng double precision, p_radius_m double precision)
returns jsonb
language sql stable
security definer
set search_path = ''
as $$
  with center as (
    select extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography as g
  ),
  hits as (
    select o, extensions.st_distance(o.location, c.g) as d
    from public.obstacles o, center c
    where extensions.st_dwithin(o.location, c.g, least(greatest(p_radius_m, 0), 50000))
      and public.obstacle_status(o, now()) in ('unconfirmed', 'confirmed')
    order by d
    limit 500
  )
  select coalesce(jsonb_agg(public.obstacle_json(h.o, now()) order by h.d), '[]'::jsonb) from hits h;
$$;

-- Obstacles inside a lat/lng box. A box crossing the antimeridian has west > east.
create function public.obstacles_in_bounds(
  p_south double precision,
  p_west double precision,
  p_north double precision,
  p_east double precision
)
returns jsonb
language sql stable
security definer
set search_path = ''
as $$
  with hits as (
    select o
    from public.obstacles o
    where o.lat_weighted / o.weight_sum between p_south and p_north
      and case
        when p_west <= p_east then o.lng_weighted / o.weight_sum between p_west and p_east
        else o.lng_weighted / o.weight_sum >= p_west or o.lng_weighted / o.weight_sum <= p_east
      end
      and public.obstacle_status(o, now()) in ('unconfirmed', 'confirmed')
    limit 1000
  )
  select coalesce(jsonb_agg(public.obstacle_json(h.o, now())), '[]'::jsonb) from hits h;
$$;

-- Obstacles within p_corridor_m of a walking route, in the order you meet them, with the
-- distance along the route in metres. p_route is a JSON array of {"lat", "lng"} points.
-- Distances along the route are measured in the local UTM zone so they are in metres.
create function public.obstacles_along_route(p_route jsonb, p_corridor_m double precision)
returns jsonb
language plpgsql stable
security definer
set search_path = ''
as $$
declare
  v_points extensions.geometry[];
  v_line extensions.geometry;
  v_line_m extensions.geometry;
  v_srid integer;
  v_first_lat double precision;
  v_first_lng double precision;
begin
  if p_route is null or jsonb_typeof(p_route) <> 'array' or jsonb_array_length(p_route) = 0 then
    return '[]'::jsonb;
  end if;
  if jsonb_array_length(p_route) > 2000 then
    raise exception 'rejected: route too long' using errcode = '22023';
  end if;

  select array_agg(
    extensions.st_setsrid(extensions.st_makepoint((e ->> 'lng')::double precision, (e ->> 'lat')::double precision), 4326)
    order by i
  )
  into v_points
  from jsonb_array_elements(p_route) with ordinality as t (e, i);

  if array_length(v_points, 1) = 1 then
    v_points := array[v_points[1], v_points[1]];
  end if;
  v_line := extensions.st_makeline(v_points);

  v_first_lat := extensions.st_y(v_points[1]);
  v_first_lng := extensions.st_x(v_points[1]);
  v_srid := (case when v_first_lat >= 0 then 32600 else 32700 end)
    + least(60, greatest(1, floor((v_first_lng + 180) / 6)::integer + 1));
  v_line_m := extensions.st_transform(v_line, v_srid);

  return (
    with hits as (
      select o,
        case when extensions.st_length(v_line_m) = 0 then 0
          else extensions.st_linelocatepoint(v_line_m, extensions.st_transform(o.location::extensions.geometry, v_srid))
            * extensions.st_length(v_line_m)
        end as along_m
      from public.obstacles o
      where extensions.st_dwithin(o.location, v_line::extensions.geography, least(greatest(p_corridor_m, 0), 1000))
        and public.obstacle_status(o, now()) in ('unconfirmed', 'confirmed')
      limit 1000
    )
    select coalesce(
      jsonb_agg(jsonb_build_object('obstacle', public.obstacle_json(h.o, now()), 'alongM', h.along_m) order by h.along_m),
      '[]'::jsonb
    )
    from hits h
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------

revoke all on function public.obstacle_merge_radius_m(public.obstacle_kind) from public, anon, authenticated;
revoke all on function public.obstacle_lifetime(public.obstacle_kind) from public, anon, authenticated;
revoke all on function public.obstacle_expires_at(public.obstacles) from public, anon, authenticated;
revoke all on function public.obstacle_status(public.obstacles, timestamptz) from public, anon, authenticated;
revoke all on function public.obstacle_json(public.obstacles, timestamptz) from public, anon, authenticated;

revoke all on function public.report_sighting(text, text, double precision, double precision, double precision, double precision, timestamptz, text, text, text, text) from public;
revoke all on function public.confirm_obstacle(uuid, boolean, text) from public;
revoke all on function public.obstacles_near(double precision, double precision, double precision) from public;
revoke all on function public.obstacles_in_bounds(double precision, double precision, double precision, double precision) from public;
revoke all on function public.obstacles_along_route(jsonb, double precision) from public;

grant execute on function public.report_sighting(text, text, double precision, double precision, double precision, double precision, timestamptz, text, text, text, text) to anon, authenticated;
grant execute on function public.confirm_obstacle(uuid, boolean, text) to anon, authenticated;
grant execute on function public.obstacles_near(double precision, double precision, double precision) to anon, authenticated;
grant execute on function public.obstacles_in_bounds(double precision, double precision, double precision, double precision) to anon, authenticated;
grant execute on function public.obstacles_along_route(jsonb, double precision) to anon, authenticated;
