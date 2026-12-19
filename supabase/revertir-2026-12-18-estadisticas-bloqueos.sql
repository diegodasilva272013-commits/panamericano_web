begin;
drop function if exists public.bol_block_stats(date, date);
drop index if exists public.bol_seat_blocks_blocked_at_idx;
commit;
