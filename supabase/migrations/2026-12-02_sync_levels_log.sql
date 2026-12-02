-- «Пять лет спустя»: синхронизация наград, таблица лидеров по уровням,
-- ограничение журнала безопасности. Выполняется один раз в SQL Editor.

-- 1. Награды игрока хранятся на сервере, чтобы не пропадать при смене телефона
alter table fyl.progress add column if not exists achievements text[] not null default '{}';

-- 2. Уровень сценария в лучших результатах: таблица лидеров делится по уровням
alter table fyl.best_scores add column if not exists level smallint;
update fyl.best_scores b
   set level = r.scenario_level
  from fyl.runs r
 where r.id = b.run_id and b.level is null;
create index if not exists best_scores_cup_level_score
    on fyl.best_scores (cup, level, score desc, achieved_at);

-- 3. Журнал безопасности не растёт бесконечно: записи старше 30 дней
--    удаляются, и в таблице остаётся не больше 20 000 последних строк.
create or replace function fyl.trim_security_log() returns trigger
language plpgsql security definer set search_path = fyl, pg_temp as $$
begin
  if random() < 0.05 then
    delete from fyl.security_log where created_at < now() - interval '30 days';
    delete from fyl.security_log
     where id in (select id from fyl.security_log order by id desc offset 20000);
  end if;
  return null;
end $$;
revoke all on function fyl.trim_security_log() from public, anon, authenticated;
drop trigger if exists trim_security_log on fyl.security_log;
create trigger trim_security_log after insert on fyl.security_log
  for each statement execute function fyl.trim_security_log();

-- Разовая чистка накопившегося
delete from fyl.security_log where created_at < now() - interval '30 days';
