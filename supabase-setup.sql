-- Family Budget: the online "spreadsheet" (table) for your entries.
-- Paste this whole file into Supabase: SQL Editor > New query > Run.

-- 1. The table. Each column matches one field of an entry in app.js.
create table if not exists public.entries (
  id         text        not null,                              -- same id the app makes (e.g. "k3j9x")
  user_id    uuid        not null default auth.uid()            -- who owns this row (filled automatically)
                         references auth.users (id) on delete cascade,
  type       text        not null check (type in ('income', 'expense')),
  category   text        not null,
  cents      bigint      not null check (cents > 0 and cents <= 99999999999), -- money in centavos
  date       date        not null,
  note       text        not null default '' check (char_length(note) <= 80),
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 2. Row Level Security: the "lock". Without it, anyone who has the public key can read your data.
alter table public.entries enable row level security;

-- 3. The rules: a signed-in person can only see and change THEIR OWN rows.
create policy "read own entries"   on public.entries for select to authenticated using (auth.uid() = user_id);
create policy "add own entries"    on public.entries for insert to authenticated with check (auth.uid() = user_id);
create policy "change own entries" on public.entries for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "delete own entries" on public.entries for delete to authenticated using (auth.uid() = user_id);
