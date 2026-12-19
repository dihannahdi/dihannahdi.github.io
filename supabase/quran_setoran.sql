-- Setoran tracker for dihannahdi.github.io/quran
-- Run once in the Supabase SQL editor (or: supabase db execute -f supabase/quran_setoran.sql).
-- One row per day. Pages follow Mushaf Kudus (Menara Kudus) 12 baris: 20 pages per juz.

create table if not exists public.setoran_harian (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  tanggal date not null,

  pagi_done boolean not null default false,
  pagi_jam time,
  pagi_jenis text check (pagi_jenis in ('ziyadah', 'murojaah')),
  pagi_juz smallint check (pagi_juz between 1 and 30),
  pagi_hal_dari smallint check (pagi_hal_dari between 1 and 20),
  pagi_juz_sampai smallint check (pagi_juz_sampai between 1 and 30),
  pagi_hal_sampai smallint check (pagi_hal_sampai between 1 and 20),

  malam_done boolean not null default false,
  malam_jam time,
  malam_jenis text check (malam_jenis in ('ziyadah', 'murojaah')),
  malam_juz smallint check (malam_juz between 1 and 30),
  malam_hal_dari smallint check (malam_hal_dari between 1 and 20),
  malam_juz_sampai smallint check (malam_juz_sampai between 1 and 30),
  malam_hal_sampai smallint check (malam_hal_sampai between 1 and 20),
  malam_persiapan boolean not null default false, -- read tomorrow's ziyadah pages tonight

  bangun time,            -- wake time this morning (target 04:30)
  tidur time,             -- sleep time last night (target 22:30)
  lari boolean not null default false,
  lari_menit smallint check (lari_menit between 0 and 300),
  catatan text,

  updated_at timestamptz not null default now(),
  primary key (user_id, tanggal)
);

alter table public.setoran_harian enable row level security;

drop policy if exists "own rows: select" on public.setoran_harian;
drop policy if exists "own rows: insert" on public.setoran_harian;
drop policy if exists "own rows: update" on public.setoran_harian;
drop policy if exists "own rows: delete" on public.setoran_harian;

create policy "own rows: select" on public.setoran_harian
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows: insert" on public.setoran_harian
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own rows: update" on public.setoran_harian
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own rows: delete" on public.setoran_harian
  for delete to authenticated using ((select auth.uid()) = user_id);

create or replace function public.setoran_touch() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

drop trigger if exists setoran_touch on public.setoran_harian;
create trigger setoran_touch before update on public.setoran_harian
  for each row execute function public.setoran_touch();
