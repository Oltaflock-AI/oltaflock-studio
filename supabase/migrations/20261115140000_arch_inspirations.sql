-- Neeran Studio: saved inspiration (AI-suggested options per room and place),
-- either for a project (its detected style) or for a style + kind of room.
-- Additive: one new table, nothing existing changes.

create table if not exists public.arch_inspirations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  team_id uuid references public.arch_teams (id) on delete set null,
  -- Set for a project review; null for "by style" browsing.
  project_id uuid references public.arch_projects (id) on delete cascade,
  style_id text,
  room_kind text,
  -- {style:{name,id,why}, boards:[{room_id, room, where, why, options:[{name,prompt,catalog_surface,catalog_id,why,image_gen_id}]}]}
  result jsonb not null check (pg_column_size(result) < 200000),
  created_at timestamptz not null default now()
);
create index if not exists arch_inspirations_project_idx on public.arch_inspirations (project_id, created_at desc);
create index if not exists arch_inspirations_style_idx on public.arch_inspirations (style_id, room_kind, created_at desc);

alter table public.arch_inspirations enable row level security;

-- Project reviews: whoever can see the project. Style browsing: me and my team.
drop policy if exists arch_inspirations_all on public.arch_inspirations;
create policy arch_inspirations_all on public.arch_inspirations for all to authenticated
  using (
    case when project_id is not null then public.arch_can_see_project(project_id::text)
         else user_id = auth.uid() or team_id in (select public.arch_my_team_ids()) end
  )
  with check (
    user_id = auth.uid() and
    case when project_id is not null then public.arch_can_see_project(project_id::text)
         else team_id is null or team_id in (select public.arch_my_team_ids()) end
  );
