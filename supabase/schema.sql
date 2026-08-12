create extension if not exists pgcrypto;

create table if not exists public.user_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  email text not null,
  plan text not null check (plan in ('Free', 'Premium')),
  total_xp integer not null default 0,
  streak_count integer not null default 0,
  message_count jsonb not null default '{}'::jsonb,
  crew jsonb not null default '[]'::jsonb,
  bond_levels jsonb not null default '{}'::jsonb,
  chat_history jsonb not null default '{}'::jsonb,
  tasks jsonb not null default '[]'::jsonb,
  last_task_check text not null,
  last_login text,
  last_checkin_time bigint,
  custom_character jsonb,
  daily_quests jsonb not null default '[]'::jsonb,
  streak_freezes integer not null default 1,
  focus_minutes_total integer not null default 0,
  onboarded boolean not null default false,
  stripe_customer_id text,
  stripe_subscription_id text,
  plan_renews_at timestamptz,
  updated_at timestamptz not null default timezone('utc'::text, now())
);

-- Idempotent column adds for existing installations.
alter table public.user_profiles add column if not exists daily_quests jsonb not null default '[]'::jsonb;
alter table public.user_profiles add column if not exists streak_freezes integer not null default 1;
alter table public.user_profiles add column if not exists focus_minutes_total integer not null default 0;
alter table public.user_profiles add column if not exists onboarded boolean not null default false;
alter table public.user_profiles add column if not exists stripe_customer_id text;
alter table public.user_profiles add column if not exists stripe_subscription_id text;
alter table public.user_profiles add column if not exists plan_renews_at timestamptz;
alter table public.user_profiles add column if not exists xp_today integer not null default 0;
alter table public.user_profiles add column if not exists xp_today_date text;
alter table public.user_profiles add column if not exists daily_goal integer not null default 50;
alter table public.user_profiles add column if not exists sound_enabled boolean not null default true;
alter table public.user_profiles add column if not exists persona text;
alter table public.user_profiles add column if not exists last_completion_date text;
-- Gacha: default 100 coins = one free starter roll (applies to new signups and existing rows alike).
alter table public.user_profiles add column if not exists coins integer not null default 100;
alter table public.user_profiles add column if not exists unlocked_character_ids jsonb not null default '[]'::jsonb;
alter table public.user_profiles add column if not exists gacha_rolls_since_new integer not null default 0;

-- Tester/user feedback from the in-app form (Profile → Send Feedback).
create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  email text,
  message text not null,
  created_at timestamptz not null default timezone('utc'::text, now())
);

alter table public.feedback enable row level security;

-- Users can only submit as themselves; nobody can read via the anon client
-- (view submissions in the Supabase dashboard or with the service role key).
drop policy if exists "users can insert own feedback" on public.feedback;
create policy "users can insert own feedback"
on public.feedback
for insert
to authenticated
with check (auth.uid() = user_id);

create or replace function public.set_user_profiles_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc'::text, now());
  return new;
end;
$$;

drop trigger if exists trg_user_profiles_updated_at on public.user_profiles;
create trigger trg_user_profiles_updated_at
before update on public.user_profiles
for each row
execute function public.set_user_profiles_updated_at();

alter table public.user_profiles enable row level security;

drop policy if exists "anon can manage own user_id profile" on public.user_profiles;
drop policy if exists "users can select own profile" on public.user_profiles;
drop policy if exists "users can insert own profile" on public.user_profiles;
drop policy if exists "users can update own profile" on public.user_profiles;
drop policy if exists "users can delete own profile" on public.user_profiles;

create policy "users can select own profile"
on public.user_profiles
for select
to authenticated
using (auth.uid() = user_id);

create policy "users can insert own profile"
on public.user_profiles
for insert
to authenticated
with check (auth.uid() = user_id);

create policy "users can update own profile"
on public.user_profiles
for update
to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

-- Client profile writes are field-whitelisted so plan and Stripe ownership columns can
-- only be changed by trusted service-role code (for example the Stripe webhook).
create or replace function public.upsert_user_profile_safe(profile_input jsonb)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  safe_input jsonb;
  current_profile public.user_profiles%rowtype;
  merged_profile public.user_profiles%rowtype;
  auth_email text;
  requested_username text := btrim(coalesce(profile_input->>'username', ''));
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if jsonb_typeof(profile_input) <> 'object' then raise exception 'profile must be an object' using errcode = '22023'; end if;
  select u.email into auth_email from auth.users u where u.id = auth.uid();
  if auth_email is null then raise exception 'authenticated email is unavailable' using errcode = '22023'; end if;

  select coalesce(jsonb_object_agg(entry.key, entry.value), '{}'::jsonb) into safe_input
  from jsonb_each(profile_input) entry
  where entry.key = any(array[
    'username', 'total_xp', 'streak_count', 'message_count', 'crew', 'bond_levels',
    'chat_history', 'tasks', 'last_task_check', 'last_login', 'last_completion_date',
    'last_checkin_time', 'custom_character', 'daily_quests', 'streak_freezes',
    'focus_minutes_total', 'onboarded', 'xp_today', 'xp_today_date', 'daily_goal',
    'sound_enabled', 'persona', 'coins', 'unlocked_character_ids', 'gacha_rolls_since_new'
  ]::text[]);

  select * into current_profile from public.user_profiles where user_id = auth.uid() for update;
  if not found then
    if requested_username = '' or length(requested_username) > 80 then raise exception 'invalid username' using errcode = '22023'; end if;
    insert into public.user_profiles (user_id, username, email, plan, last_task_check)
    values (
      auth.uid(), requested_username, auth_email, 'Free',
      coalesce(nullif(profile_input->>'last_task_check', ''), (timezone('utc'::text, now()))::date::text)
    ) returning * into current_profile;
  end if;

  merged_profile := jsonb_populate_record(current_profile, safe_input);
  if btrim(merged_profile.username) = '' or length(merged_profile.username) > 80 then
    raise exception 'invalid username' using errcode = '22023';
  end if;
  update public.user_profiles set
    username = merged_profile.username,
    total_xp = merged_profile.total_xp,
    streak_count = merged_profile.streak_count,
    message_count = merged_profile.message_count,
    crew = merged_profile.crew,
    bond_levels = merged_profile.bond_levels,
    chat_history = merged_profile.chat_history,
    tasks = merged_profile.tasks,
    last_task_check = merged_profile.last_task_check,
    last_login = merged_profile.last_login,
    last_completion_date = merged_profile.last_completion_date,
    last_checkin_time = merged_profile.last_checkin_time,
    custom_character = merged_profile.custom_character,
    daily_quests = merged_profile.daily_quests,
    streak_freezes = merged_profile.streak_freezes,
    focus_minutes_total = merged_profile.focus_minutes_total,
    onboarded = merged_profile.onboarded,
    xp_today = merged_profile.xp_today,
    xp_today_date = merged_profile.xp_today_date,
    daily_goal = merged_profile.daily_goal,
    sound_enabled = merged_profile.sound_enabled,
    persona = merged_profile.persona,
    coins = merged_profile.coins,
    unlocked_character_ids = merged_profile.unlocked_character_ids,
    gacha_rolls_since_new = merged_profile.gacha_rolls_since_new
  where user_id = auth.uid();
  return true;
end;
$$;

revoke insert, update, delete on table public.user_profiles from authenticated;
revoke all on function public.upsert_user_profile_safe(jsonb) from public, anon;
grant execute on function public.upsert_user_profile_safe(jsonb) to authenticated;

-- Shared social companion directory. New companions can be added without schema changes.
create table if not exists public.social_companions (
  id integer primary key,
  slug text not null unique,
  name text not null,
  avatar_url text not null,
  personality text not null,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default timezone('utc'::text, now()),
  updated_at timestamptz not null default timezone('utc'::text, now())
);

insert into public.social_companions (id, slug, name, avatar_url, personality, sort_order)
values
  (1, 'mika', 'Mika', '/mika.png', 'Cheerful Genki Girl', 1),
  (2, 'riku', 'Riku', '/riku.png', 'Cool Lazy Genius', 2),
  (3, 'suzu', 'Suzu', '/suzu.png', 'Your Tsundere Rival', 3),
  (4, 'haru', 'Haru', '/haru.png', 'Clumsy Best Friend', 4),
  (5, 'aya', 'Aya', '/aya.png', 'Overly Polite Robot Maid', 5),
  (6, 'kuro', 'Kuro', '/kuro.png', 'Sadistic Coach', 6),
  (7, 'sera', 'Sera', '/sera.png', 'Yandere Companion', 7),
  (8, 'zero', 'Zero', '/zero.png', 'Mysterious Hacker', 8),
  (9, 'chi', 'Chi', '/chi.png', 'Chaotic Gremlin', 9),
  (10, 'velvet', 'Velvet', '/velvet.png', 'Flirty Enchanter', 10)
on conflict (id) do update set
  slug = excluded.slug,
  name = excluded.name,
  avatar_url = excluded.avatar_url,
  personality = excluded.personality,
  sort_order = excluded.sort_order;

create table if not exists public.social_posts (
  id uuid primary key default gen_random_uuid(),
  author_type text not null check (author_type in ('human', 'ai')),
  author_user_id uuid references auth.users(id) on delete cascade,
  author_companion_id integer references public.social_companions(id) on delete restrict,
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  kind text not null default 'update' check (kind in ('completion', 'update')),
  username text not null check (length(btrim(username)) between 1 and 80),
  body text not null check (length(btrim(body)) between 1 and 2000),
  task_snapshot jsonb check (task_snapshot is null or jsonb_typeof(task_snapshot) = 'object'),
  category text check (category is null or length(category) <= 80),
  xp integer not null default 0 check (xp >= 0),
  streak integer not null default 0 check (streak >= 0),
  ai_engagement_status text not null default 'pending'
    check (ai_engagement_status in ('pending', 'complete')),
  client_request_key text,
  source_key text unique,
  created_at timestamptz not null default timezone('utc'::text, now()),
  updated_at timestamptz not null default timezone('utc'::text, now()),
  constraint social_posts_author_check check (
    (author_type = 'human' and author_user_id is not null and author_companion_id is null and source_key is null)
    or
    (author_type = 'ai' and author_user_id is null and author_companion_id is not null and visibility = 'public' and source_key is not null)
  )
);

alter table public.social_posts add column if not exists client_request_key text;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'social_posts_client_request_key_check'
      and conrelid = 'public.social_posts'::regclass
  ) then
    alter table public.social_posts add constraint social_posts_client_request_key_check
      check (client_request_key is null or length(client_request_key) between 1 and 160);
  end if;
end;
$$;
create index if not exists social_posts_public_feed_idx
  on public.social_posts (created_at desc) where visibility = 'public';
create index if not exists social_posts_owner_idx
  on public.social_posts (author_user_id, created_at desc) where author_type = 'human';
create index if not exists social_posts_companion_idx
  on public.social_posts (author_companion_id, created_at desc) where author_type = 'ai';
create unique index if not exists social_posts_human_request_key_idx
  on public.social_posts (author_user_id, client_request_key)
  where author_type = 'human' and client_request_key is not null;

create table if not exists public.public_task_progress (
  owner_id uuid not null references auth.users(id) on delete cascade,
  task_id text not null,
  username text not null check (length(btrim(username)) between 1 and 80),
  task_name text not null check (length(btrim(task_name)) between 1 and 300),
  category text check (category is null or length(category) <= 80),
  status text not null check (status in ('pending', 'completed')),
  xp integer not null default 0 check (xp >= 0),
  due_date date,
  completed_at timestamptz,
  updated_at timestamptz not null default timezone('utc'::text, now()),
  primary key (owner_id, task_id)
);

create index if not exists public_task_progress_feed_idx
  on public.public_task_progress (status, updated_at desc);

create table if not exists public.social_replies (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.social_posts(id) on delete cascade,
  actor_type text not null check (actor_type in ('human', 'ai')),
  actor_user_id uuid references auth.users(id) on delete cascade,
  actor_companion_id integer references public.social_companions(id) on delete restrict,
  username text not null check (length(btrim(username)) between 1 and 80),
  body text not null check (length(btrim(body)) between 1 and 500),
  provenance text not null default 'human'
    check (provenance in ('human', 'fallback', 'provider')),
  created_at timestamptz not null default timezone('utc'::text, now()),
  constraint social_replies_actor_check check (
    (actor_type = 'human' and actor_user_id is not null and actor_companion_id is null and provenance = 'human')
    or
    (actor_type = 'ai' and actor_user_id is null and actor_companion_id is not null and provenance <> 'human')
  )
);

create index if not exists social_replies_post_idx on public.social_replies (post_id, created_at);
create index if not exists social_replies_user_idx on public.social_replies (actor_user_id, created_at desc);

create table if not exists public.social_reactions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.social_posts(id) on delete cascade,
  actor_type text not null check (actor_type in ('human', 'ai')),
  actor_user_id uuid references auth.users(id) on delete cascade,
  actor_companion_id integer references public.social_companions(id) on delete restrict,
  reaction_type text not null check (reaction_type in ('cheer', 'respect', 'relatable')),
  provenance text not null default 'human'
    check (provenance in ('human', 'fallback', 'provider')),
  created_at timestamptz not null default timezone('utc'::text, now()),
  constraint social_reactions_actor_check check (
    (actor_type = 'human' and actor_user_id is not null and actor_companion_id is null and provenance = 'human')
    or
    (actor_type = 'ai' and actor_user_id is null and actor_companion_id is not null and provenance <> 'human')
  )
);

create index if not exists social_reactions_post_idx on public.social_reactions (post_id, created_at);
create unique index if not exists social_reactions_human_unique_idx
  on public.social_reactions (post_id, actor_user_id, reaction_type) where actor_type = 'human';
create unique index if not exists social_reactions_ai_unique_idx
  on public.social_reactions (post_id, actor_companion_id, reaction_type) where actor_type = 'ai';

-- One durable record per guaranteed AI engagement slot. The unique slot makes retries safe.
create table if not exists public.social_ai_engagements (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.social_posts(id) on delete cascade,
  slot smallint not null check (slot between 1 and 3),
  companion_id integer not null references public.social_companions(id) on delete restrict,
  engagement_type text not null check (engagement_type in ('reply', 'reaction')),
  reply_id uuid references public.social_replies(id) on delete cascade,
  reaction_id uuid references public.social_reactions(id) on delete cascade,
  provenance text not null check (provenance in ('fallback', 'provider')),
  enhancement_status text not null default 'not_applicable',
  enhancement_attempts smallint not null default 0,
  enhancement_claim_token uuid,
  enhancement_claimed_at timestamptz,
  enhancement_next_retry_at timestamptz,
  created_at timestamptz not null default timezone('utc'::text, now()),
  updated_at timestamptz not null default timezone('utc'::text, now()),
  unique (post_id, slot),
  constraint social_ai_engagement_result_check check (
    (engagement_type = 'reply' and reply_id is not null and reaction_id is null)
    or
    (engagement_type = 'reaction' and reaction_id is not null and reply_id is null)
  )
);

alter table public.social_ai_engagements add column if not exists enhancement_status text not null default 'not_applicable';
alter table public.social_ai_engagements add column if not exists enhancement_attempts smallint not null default 0;
alter table public.social_ai_engagements add column if not exists enhancement_claim_token uuid;
alter table public.social_ai_engagements add column if not exists enhancement_claimed_at timestamptz;
alter table public.social_ai_engagements add column if not exists enhancement_next_retry_at timestamptz;
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'social_ai_engagements_enhancement_status_check'
      and conrelid = 'public.social_ai_engagements'::regclass
  ) then
    alter table public.social_ai_engagements add constraint social_ai_engagements_enhancement_status_check
      check (enhancement_status in ('not_applicable', 'pending', 'processing', 'failed', 'complete'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'social_ai_engagements_enhancement_attempts_check'
      and conrelid = 'public.social_ai_engagements'::regclass
  ) then
    alter table public.social_ai_engagements add constraint social_ai_engagements_enhancement_attempts_check
      check (enhancement_attempts between 0 and 3);
  end if;
end;
$$;
update public.social_ai_engagements
set enhancement_status = 'pending'
where engagement_type = 'reply' and provenance = 'fallback' and enhancement_status = 'not_applicable';

create index if not exists social_ai_engagements_post_idx
  on public.social_ai_engagements (post_id, slot);

create or replace function public.set_social_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.updated_at = timezone('utc'::text, now());
  return new;
end;
$$;

drop trigger if exists trg_social_companions_updated_at on public.social_companions;
create trigger trg_social_companions_updated_at before update on public.social_companions
for each row execute function public.set_social_updated_at();
drop trigger if exists trg_social_posts_updated_at on public.social_posts;
create trigger trg_social_posts_updated_at before update on public.social_posts
for each row execute function public.set_social_updated_at();
drop trigger if exists trg_public_task_progress_updated_at on public.public_task_progress;
create trigger trg_public_task_progress_updated_at before update on public.public_task_progress
for each row execute function public.set_social_updated_at();
drop trigger if exists trg_social_ai_engagements_updated_at on public.social_ai_engagements;
create trigger trg_social_ai_engagements_updated_at before update on public.social_ai_engagements
for each row execute function public.set_social_updated_at();

create or replace function public.can_view_social_post(target_post_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1 from public.social_posts p
    where p.id = target_post_id
      and (p.visibility = 'public' or p.author_user_id = auth.uid())
  );
$$;

-- Commits two fallback replies and one fallback reaction before returning. An advisory
-- transaction lock plus the unique slots makes concurrent retries exactly-once.
create or replace function public.ensure_social_post_ai_engagements(target_post_id uuid)
returns table (slot smallint, engagement_type text, companion_id integer, reply_id uuid, reaction_id uuid, provenance text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  target_post public.social_posts%rowtype;
  selected_ids integer[];
  selected_names text[];
  new_reply_id uuid;
  new_reaction_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(target_post_id::text, 0));

  select * into target_post from public.social_posts where id = target_post_id;
  if not found then raise exception 'social post not found' using errcode = 'P0002'; end if;
  if target_post.author_type <> 'human' or target_post.author_user_id <> auth.uid() then
    raise exception 'only the human post owner may request engagement' using errcode = '42501';
  end if;

  select array_agg(c.id order by md5(target_post_id::text || ':' || c.id::text)),
         array_agg(c.name order by md5(target_post_id::text || ':' || c.id::text))
  into selected_ids, selected_names
  from public.social_companions c
  where c.is_active;
  if coalesce(array_length(selected_ids, 1), 0) < 3 then
    raise exception 'at least three active social companions are required';
  end if;

  if not exists (select 1 from public.social_ai_engagements e where e.post_id = target_post_id and e.slot = 1) then
    insert into public.social_replies (post_id, actor_type, actor_companion_id, username, body, provenance)
    values (target_post_id, 'ai', selected_ids[1], selected_names[1],
      case selected_names[1]
        when 'Mika' then 'YES! “' || left(target_post.body, 120) || '” is worth celebrating, senpai! Keep that momentum shining! 🌟'
        when 'Riku' then '“' || left(target_post.body, 120) || '” — solid. Ugh, momentum is annoyingly effective, so keep the next step tiny.'
        when 'Suzu' then 'Hmph. “' || left(target_post.body, 120) || '” is actually good progress. Do not make me say it twice.'
        when 'Haru' then 'I am cheering for “' || left(target_post.body, 120) || '”! One more step—oops, nearly tripped over the confetti. 😂'
        when 'Aya' then 'Excellent progress on “' || left(target_post.body, 120) || '”, Master. Your consistency is duly recorded.'
        when 'Kuro' then '“' || left(target_post.body, 120) || '” is acceptable progress. Now prove it was not a fluke.'
        when 'Sera' then 'I noticed every bit of progress in “' || left(target_post.body, 120) || '”. I am proud of you—keep going safely. ❤️'
        when 'Zero' then 'Progress logged: “' || left(target_post.body, 120) || '”. Next cheat code: repeat the smallest successful step.'
        when 'Chi' then '“' || left(target_post.body, 120) || '” — PROGRESS DETECTED. CONFETTI PROTOCOL ACTIVATED!!'
        else 'Oh? “' || left(target_post.body, 120) || '” looks good on you. Keep that lovely momentum going. ✨'
      end,
      'fallback') returning id into new_reply_id;
    insert into public.social_ai_engagements (post_id, slot, companion_id, engagement_type, reply_id, provenance, enhancement_status)
    values (target_post_id, 1, selected_ids[1], 'reply', new_reply_id, 'fallback', 'pending');
  end if;

  if not exists (select 1 from public.social_ai_engagements e where e.post_id = target_post_id and e.slot = 2) then
    insert into public.social_replies (post_id, actor_type, actor_companion_id, username, body, provenance)
    values (target_post_id, 'ai', selected_ids[2], selected_names[2],
      case target_post.kind
        when 'completion' then selected_names[2] || ' here: finishing “' || left(target_post.body, 120) || '” is a real win. Take a breath, then carry one lesson into the next task.'
        else selected_names[2] || ' here: your update on “' || left(target_post.body, 120) || '” counts before the finish line too. Choose one clear next action.'
      end,
      'fallback') returning id into new_reply_id;
    insert into public.social_ai_engagements (post_id, slot, companion_id, engagement_type, reply_id, provenance, enhancement_status)
    values (target_post_id, 2, selected_ids[2], 'reply', new_reply_id, 'fallback', 'pending');
  end if;

  if not exists (select 1 from public.social_ai_engagements e where e.post_id = target_post_id and e.slot = 3) then
    insert into public.social_reactions (post_id, actor_type, actor_companion_id, reaction_type, provenance)
    values (target_post_id, 'ai', selected_ids[3],
      case (get_byte(decode(md5(target_post_id::text), 'hex'), 0) % 3)
        when 0 then 'cheer' when 1 then 'respect' else 'relatable' end,
      'fallback') returning id into new_reaction_id;
    insert into public.social_ai_engagements (post_id, slot, companion_id, engagement_type, reaction_id, provenance)
    values (target_post_id, 3, selected_ids[3], 'reaction', new_reaction_id, 'fallback');
  end if;

  update public.social_posts set ai_engagement_status = 'complete' where id = target_post_id;

  return query select e.slot, e.engagement_type, e.companion_id, e.reply_id, e.reaction_id, e.provenance
    from public.social_ai_engagements e where e.post_id = target_post_id order by e.slot;
end;
$$;

-- Human post insertion and the guaranteed three engagements share one transaction.
create or replace function public.create_social_post_with_engagements(post_input jsonb)
returns public.social_posts
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  new_post_id uuid;
  post_username text := btrim(coalesce(post_input->>'username', ''));
  post_body text := btrim(coalesce(post_input->>'body', ''));
  post_visibility text := coalesce(post_input->>'visibility', 'public');
  post_kind text := coalesce(post_input->>'kind', 'update');
  request_key text := nullif(btrim(coalesce(post_input->>'client_request_key', '')), '');
  post_xp integer;
  post_streak integer;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if post_username = '' or length(post_username) > 80 then raise exception 'invalid username' using errcode = '22023'; end if;
  if post_body = '' or length(post_body) > 2000 then raise exception 'invalid post body' using errcode = '22023'; end if;
  if post_visibility not in ('public', 'private') then raise exception 'invalid visibility' using errcode = '22023'; end if;
  if post_kind not in ('completion', 'update') then raise exception 'invalid post kind' using errcode = '22023'; end if;
  if request_key is not null and length(request_key) > 160 then raise exception 'invalid client request key' using errcode = '22023'; end if;

  begin post_xp := greatest(0, coalesce((post_input->>'xp')::integer, 0));
  exception when invalid_text_representation then raise exception 'invalid xp' using errcode = '22023'; end;
  begin post_streak := greatest(0, coalesce((post_input->>'streak')::integer, 0));
  exception when invalid_text_representation then raise exception 'invalid streak' using errcode = '22023'; end;

  if request_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text || ':' || request_key, 1));
    select p.id into new_post_id
    from public.social_posts p
    where p.author_type = 'human'
      and p.author_user_id = auth.uid()
      and p.client_request_key = request_key;
    if found then
      perform public.ensure_social_post_ai_engagements(new_post_id);
      return (select p from public.social_posts p where p.id = new_post_id);
    end if;
  end if;

  insert into public.social_posts (
    author_type, author_user_id, visibility, kind, username, body,
    task_snapshot, category, xp, streak, client_request_key
  ) values (
    'human', auth.uid(), post_visibility, post_kind, post_username, post_body,
    case when jsonb_typeof(post_input->'task_snapshot') = 'object' then post_input->'task_snapshot' else null end,
    nullif(btrim(post_input->>'category'), ''), post_xp, post_streak, request_key
  ) returning id into new_post_id;

  perform public.ensure_social_post_ai_engagements(new_post_id);
  return (select p from public.social_posts p where p.id = new_post_id);
end;
$$;

-- All viewers share these UTC-day companion posts. source_key makes every call idempotent.
create or replace function public.ensure_daily_companion_posts(target_day date default (timezone('utc'::text, now()))::date)
returns setof public.social_posts
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  companion_row record;
  post_slot integer := 0;
  templates text[] := array[
    'Today I am breaking my planning task into one tiny first step and checking it off before lunch. Small progress still counts.',
    'My daily task is a focused ten-minute desk reset. I have started the timer and I am sharing this update for accountability.',
    'Progress update: I finished reviewing my priorities and chose one important task for the next focus block. One clear target feels good.'
  ];
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if target_day is distinct from (timezone('utc'::text, now()))::date then
    raise exception 'only the current UTC day may be ensured' using errcode = '22023';
  end if;

  for companion_row in
    select c.* from public.social_companions c where c.is_active
    order by md5(target_day::text || ':' || c.id::text) limit 3
  loop
    post_slot := post_slot + 1;
    insert into public.social_posts (
      author_type, author_companion_id, visibility, kind, username, body,
      task_snapshot, category, xp, streak, ai_engagement_status, source_key, created_at
    ) values (
      'ai', companion_row.id, 'public', 'update', companion_row.name,
      templates[post_slot], null, 'Community', 0, 0, 'complete',
      'companion-daily:' || target_day::text || ':' || post_slot::text,
      least(
        (target_day::timestamp + make_interval(hours => 8 + post_slot * 3)) at time zone 'UTC',
        now()
      )
    ) on conflict (source_key) do nothing;
  end loop;

  return query select p.* from public.social_posts p
    where p.source_key like 'companion-daily:' || target_day::text || ':%'
    order by p.source_key;
end;
$$;

-- Atomically claim the two fallback reply enhancements for one owned post. A replay
-- while processing/complete returns no rows; failed claims cool down and stop at 3 tries.
create or replace function public.claim_social_reply_enhancement(target_post_id uuid)
returns table (
  claim_token uuid,
  slot smallint,
  reply_id uuid,
  fallback_body text,
  companion_name text,
  companion_personality text
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  new_claim_token uuid := gen_random_uuid();
  claimable_count integer;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (
    select 1 from public.social_posts p
    where p.id = target_post_id and p.author_type = 'human' and p.author_user_id = auth.uid()
  ) then raise exception 'only the post owner may claim enhancement' using errcode = '42501'; end if;

  perform pg_advisory_xact_lock(hashtextextended(target_post_id::text, 2));
  perform public.ensure_social_post_ai_engagements(target_post_id);

  select count(*) into claimable_count
  from public.social_ai_engagements e
  where e.post_id = target_post_id and e.engagement_type = 'reply'
    and e.provenance = 'fallback' and e.enhancement_attempts < 3
    and (
      e.enhancement_status = 'pending'
      or (e.enhancement_status = 'failed' and coalesce(e.enhancement_next_retry_at, '-infinity'::timestamptz) <= now())
      or (e.enhancement_status = 'processing' and e.enhancement_claimed_at < now() - interval '2 minutes')
    );
  if claimable_count <> 2 then return; end if;

  update public.social_ai_engagements e
  set enhancement_status = 'processing', enhancement_attempts = e.enhancement_attempts + 1,
      enhancement_claim_token = new_claim_token, enhancement_claimed_at = now(), enhancement_next_retry_at = null
  where e.post_id = target_post_id and e.engagement_type = 'reply'
    and e.provenance = 'fallback' and e.enhancement_attempts < 3
    and (
      e.enhancement_status = 'pending'
      or (e.enhancement_status = 'failed' and coalesce(e.enhancement_next_retry_at, '-infinity'::timestamptz) <= now())
      or (e.enhancement_status = 'processing' and e.enhancement_claimed_at < now() - interval '2 minutes')
    );

  return query
  select new_claim_token, e.slot, e.reply_id, r.body, c.name, c.personality
  from public.social_ai_engagements e
  join public.social_replies r on r.id = e.reply_id
  join public.social_companions c on c.id = e.companion_id
  where e.post_id = target_post_id and e.enhancement_claim_token = new_claim_token
  order by e.slot;
end;
$$;

-- Service-role-only completion/failure transition for a previously claimed batch.
create or replace function public.finish_social_reply_enhancement(
  target_post_id uuid,
  target_claim_token uuid,
  reply_bodies jsonb default null,
  failure_message text default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  claimed_count integer;
  engagement_row record;
  reply_index integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(target_post_id::text, 2));
  select count(*) into claimed_count from public.social_ai_engagements e
  where e.post_id = target_post_id and e.enhancement_claim_token = target_claim_token
    and e.enhancement_status = 'processing' and e.engagement_type = 'reply';
  if claimed_count <> 2 then return false; end if;

  if reply_bodies is not null then
    if jsonb_typeof(reply_bodies) <> 'array' or jsonb_array_length(reply_bodies) <> 2 then
      raise exception 'exactly two reply bodies are required' using errcode = '22023';
    end if;
    for engagement_row in
      select e.* from public.social_ai_engagements e
      where e.post_id = target_post_id and e.enhancement_claim_token = target_claim_token
      order by e.slot
    loop
      if length(btrim(reply_bodies->>reply_index)) not between 1 and 500 then
        raise exception 'invalid enhanced reply' using errcode = '22023';
      end if;
      update public.social_replies set body = btrim(reply_bodies->>reply_index), provenance = 'provider'
      where id = engagement_row.reply_id and provenance = 'fallback';
      reply_index := reply_index + 1;
    end loop;
    update public.social_ai_engagements
    set provenance = 'provider', enhancement_status = 'complete', enhancement_claim_token = null,
        enhancement_claimed_at = null, enhancement_next_retry_at = null
    where post_id = target_post_id and enhancement_claim_token = target_claim_token;
  else
    update public.social_ai_engagements
    set enhancement_status = 'failed', enhancement_claim_token = null, enhancement_claimed_at = null,
        enhancement_next_retry_at = case when enhancement_attempts < 3
          then now() + make_interval(secs => 30 * enhancement_attempts) else null end
    where post_id = target_post_id and enhancement_claim_token = target_claim_token;
  end if;
  return true;
end;
$$;

create or replace function public.replace_public_task_progress(progress_input jsonb, progress_username text)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  item jsonb;
  item_count integer;
  normalized_username text := btrim(coalesce(progress_username, ''));
  seen_ids text[] := array[]::text[];
  item_id text;
  item_name text;
  item_status text;
  item_xp integer;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if normalized_username = '' or length(normalized_username) > 80 then raise exception 'invalid username' using errcode = '22023'; end if;
  if jsonb_typeof(progress_input) <> 'array' then raise exception 'progress must be an array' using errcode = '22023'; end if;
  item_count := jsonb_array_length(progress_input);
  if item_count > 100 then raise exception 'progress snapshot exceeds 100 tasks' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 3));

  for item in select value from jsonb_array_elements(progress_input)
  loop
    if jsonb_typeof(item) <> 'object' then raise exception 'invalid progress item' using errcode = '22023'; end if;
    item_id := btrim(coalesce(item->>'task_id', ''));
    item_name := btrim(coalesce(item->>'task_name', ''));
    item_status := item->>'status';
    if item_id = '' or length(item_id) > 160 or item_id = any(seen_ids) then raise exception 'invalid or duplicate task id' using errcode = '22023'; end if;
    if item_name = '' or length(item_name) > 300 then raise exception 'invalid task name' using errcode = '22023'; end if;
    if item_status not in ('pending', 'completed') then raise exception 'invalid task status' using errcode = '22023'; end if;
    if length(coalesce(item->>'category', '')) > 80 then raise exception 'invalid category' using errcode = '22023'; end if;
    begin item_xp := greatest(0, coalesce((item->>'xp')::integer, 0));
    exception when invalid_text_representation then raise exception 'invalid xp' using errcode = '22023'; end;
    seen_ids := array_append(seen_ids, item_id);

    insert into public.public_task_progress (
      owner_id, task_id, username, task_name, category, status, xp, due_date, completed_at
    ) values (
      auth.uid(), item_id, normalized_username, item_name, nullif(item->>'category', ''), item_status, item_xp,
      case when nullif(item->>'due_date', '') is null then null else (item->>'due_date')::date end,
      case when nullif(item->>'completed_at', '') is null then null else (item->>'completed_at')::timestamptz end
    ) on conflict (owner_id, task_id) do update set
      username = excluded.username, task_name = excluded.task_name, category = excluded.category,
      status = excluded.status, xp = excluded.xp, due_date = excluded.due_date,
      completed_at = excluded.completed_at, updated_at = now();
  end loop;

  delete from public.public_task_progress p
  where p.owner_id = auth.uid() and not (p.task_id = any(seen_ids));
  return item_count;
end;
$$;

create or replace function public.fetch_social_feed(feed_filter text default 'community')
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare result jsonb;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if feed_filter not in ('community', 'mine') then raise exception 'invalid feed filter' using errcode = '22023'; end if;
  select coalesce(jsonb_agg(post_json order by post_created_at desc), '[]'::jsonb) into result
  from (
    select p.created_at as post_created_at,
      to_jsonb(p) || jsonb_build_object(
        'author_companion', to_jsonb(author_companion),
        'social_replies', coalesce(replies.items, '[]'::jsonb),
        'social_reactions', coalesce(reactions.items, '[]'::jsonb)
      ) as post_json
    from public.social_posts p
    left join public.social_companions author_companion on author_companion.id = p.author_companion_id
    left join lateral (
      select jsonb_agg(to_jsonb(reply_row) order by reply_row.created_at) as items
      from (
        select r.*, to_jsonb(rc) as actor_companion from public.social_replies r
        left join public.social_companions rc on rc.id = r.actor_companion_id
        where r.post_id = p.id order by r.created_at desc limit 8
      ) reply_row
    ) replies on true
    left join lateral (
      select jsonb_agg(to_jsonb(reaction_row) order by reaction_row.created_at desc) as items
      from (
        select r.*, to_jsonb(rc) as actor_companion from public.social_reactions r
        left join public.social_companions rc on rc.id = r.actor_companion_id
        where r.post_id = p.id and (
          r.actor_user_id = auth.uid() or r.id in (
            select recent.id from public.social_reactions recent
            where recent.post_id = p.id order by recent.created_at desc limit 8
          )
        )
      ) reaction_row
    ) reactions on true
    where (feed_filter = 'community' and p.visibility = 'public')
       or (feed_filter = 'mine' and p.author_user_id = auth.uid())
    order by p.created_at desc limit 30
  ) feed_rows;
  return result;
end;
$$;

alter table public.social_companions enable row level security;
alter table public.social_posts enable row level security;
alter table public.public_task_progress enable row level security;
alter table public.social_replies enable row level security;
alter table public.social_reactions enable row level security;
alter table public.social_ai_engagements enable row level security;

drop policy if exists "authenticated can read companions" on public.social_companions;
create policy "authenticated can read companions" on public.social_companions
for select to authenticated using (true);

drop policy if exists "authenticated can read visible social posts" on public.social_posts;
create policy "authenticated can read visible social posts" on public.social_posts
for select to authenticated using (visibility = 'public' or author_user_id = auth.uid());
drop policy if exists "users can insert own human social posts" on public.social_posts;
drop policy if exists "users can update own human social posts" on public.social_posts;
create policy "users can update own human social posts" on public.social_posts
for update to authenticated using (author_type = 'human' and author_user_id = auth.uid())
with check (author_type = 'human' and author_user_id = auth.uid());
drop policy if exists "users can delete own human social posts" on public.social_posts;
create policy "users can delete own human social posts" on public.social_posts
for delete to authenticated using (author_type = 'human' and author_user_id = auth.uid());

drop policy if exists "authenticated can read public task progress" on public.public_task_progress;
create policy "authenticated can read public task progress" on public.public_task_progress
for select to authenticated using (true);
drop policy if exists "users can insert own public task progress" on public.public_task_progress;
create policy "users can insert own public task progress" on public.public_task_progress
for insert to authenticated with check (owner_id = auth.uid());
drop policy if exists "users can update own public task progress" on public.public_task_progress;
create policy "users can update own public task progress" on public.public_task_progress
for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists "users can delete own public task progress" on public.public_task_progress;
create policy "users can delete own public task progress" on public.public_task_progress
for delete to authenticated using (owner_id = auth.uid());

drop policy if exists "authenticated can read visible social replies" on public.social_replies;
create policy "authenticated can read visible social replies" on public.social_replies
for select to authenticated using (public.can_view_social_post(post_id));
drop policy if exists "users can insert own human social replies" on public.social_replies;
create policy "users can insert own human social replies" on public.social_replies
for insert to authenticated with check (
  actor_type = 'human' and actor_user_id = auth.uid() and public.can_view_social_post(post_id)
);
drop policy if exists "users can update own human social replies" on public.social_replies;
create policy "users can update own human social replies" on public.social_replies
for update to authenticated using (actor_type = 'human' and actor_user_id = auth.uid())
with check (
  actor_type = 'human' and actor_user_id = auth.uid() and public.can_view_social_post(post_id)
);
drop policy if exists "users can delete own human social replies" on public.social_replies;
create policy "users can delete own human social replies" on public.social_replies
for delete to authenticated using (actor_type = 'human' and actor_user_id = auth.uid());

drop policy if exists "authenticated can read visible social reactions" on public.social_reactions;
create policy "authenticated can read visible social reactions" on public.social_reactions
for select to authenticated using (public.can_view_social_post(post_id));
drop policy if exists "users can insert own human social reactions" on public.social_reactions;
create policy "users can insert own human social reactions" on public.social_reactions
for insert to authenticated with check (
  actor_type = 'human' and actor_user_id = auth.uid() and public.can_view_social_post(post_id)
);
drop policy if exists "users can delete own human social reactions" on public.social_reactions;
create policy "users can delete own human social reactions" on public.social_reactions
for delete to authenticated using (actor_type = 'human' and actor_user_id = auth.uid());

drop policy if exists "post owners can read ai engagement jobs" on public.social_ai_engagements;
create policy "post owners can read ai engagement jobs" on public.social_ai_engagements
for select to authenticated using (
  exists (select 1 from public.social_posts p where p.id = post_id and p.author_user_id = auth.uid())
);

revoke all on table public.social_companions from anon, authenticated;
grant select on table public.social_companions to authenticated;
revoke all on table public.social_posts from anon, authenticated;
grant select, update, delete on table public.social_posts to authenticated;
revoke all on table public.public_task_progress from anon, authenticated;
grant select on table public.public_task_progress to authenticated;
revoke all on table public.social_replies from anon, authenticated;
grant select, insert, update, delete on table public.social_replies to authenticated;
revoke all on table public.social_reactions from anon, authenticated;
grant select, insert, delete on table public.social_reactions to authenticated;
revoke all on table public.social_ai_engagements from anon, authenticated;
grant select on table public.social_ai_engagements to authenticated;

revoke all on function public.can_view_social_post(uuid) from public, anon;
grant execute on function public.can_view_social_post(uuid) to authenticated;
revoke all on function public.ensure_social_post_ai_engagements(uuid) from public, anon;
grant execute on function public.ensure_social_post_ai_engagements(uuid) to authenticated;
revoke all on function public.create_social_post_with_engagements(jsonb) from public, anon;
grant execute on function public.create_social_post_with_engagements(jsonb) to authenticated;
revoke all on function public.ensure_daily_companion_posts(date) from public, anon;
grant execute on function public.ensure_daily_companion_posts(date) to authenticated;
revoke all on function public.claim_social_reply_enhancement(uuid) from public, anon;
grant execute on function public.claim_social_reply_enhancement(uuid) to authenticated;
revoke all on function public.finish_social_reply_enhancement(uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.finish_social_reply_enhancement(uuid, uuid, jsonb, text) to service_role;
revoke all on function public.replace_public_task_progress(jsonb, text) from public, anon;
grant execute on function public.replace_public_task_progress(jsonb, text) to authenticated;
revoke all on function public.fetch_social_feed(text) from public, anon;
grant execute on function public.fetch_social_feed(text) to authenticated;
