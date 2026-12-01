-- Cap a sighting's time at the server clock when it updates an obstacle.
--
-- report_sighting stored the phone's own p_seen_at as the obstacle's first_seen/last_seen.
-- Reports may be up to 10 minutes ahead (clock drift), and "it's gone" denials are stamped
-- with the server clock, so one phone running fast pushed last_seen into the future: two
-- denials could not resolve the obstacle (they looked older than the last sighting) and it
-- expired late, for up to 10 minutes. Found on the live project with a laptop ~4.5 s fast.
--
-- Now first_seen/last_seen use least(p_seen_at, now()). The sightings row keeps the phone's
-- p_seen_at as reported. Same signature, so grants and SECURITY DEFINER are unchanged.
-- Keep in sync with applySighting in src/lib/obstacle-map/rules.ts.

create or replace function public.report_sighting(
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
  v_seen_at timestamptz; -- p_seen_at capped at the server clock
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
  v_seen_at := least(p_seen_at, v_now);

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
      v_seen_at, v_seen_at, 1, 1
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
      first_seen = least(o.first_seen, v_seen_at),
      last_seen = greatest(o.last_seen, v_seen_at),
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
