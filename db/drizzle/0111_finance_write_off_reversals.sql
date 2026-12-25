-- A write-off can be reversed in part when a credit note is issued on the same rent (accountant, 26 Dec 2026):
-- the reversal is a row of its own with a negative amount, so every sum over finance_write_offs stays right.
-- Finance v2 table only. Idempotent.
alter table finance_write_offs add column if not exists reverses_id integer;
alter table finance_write_offs add column if not exists credit_note_id integer;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'finance_write_offs'::regclass and conname = 'finance_write_offs_amount_sign') then
    alter table finance_write_offs drop constraint if exists finance_write_offs_amount_check;
    alter table finance_write_offs add constraint finance_write_offs_amount_sign
      check ((reverses_id is null and amount > 0) or (reverses_id is not null and amount < 0));
  end if;
end $$;
