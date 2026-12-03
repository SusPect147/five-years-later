-- «Пять лет спустя»: ссылка на результат партии и картинка итога.
-- Выполняется один раз в SQL Editor.

-- 1. Код ссылки хранится прямо у партии: 12 случайных символов [a-z0-9].
--    Уникальный, проверяется формат — ничего другого туда не записать.
alter table fyl.runs add column if not exists share_code text;
create unique index if not exists runs_share_code_key
    on fyl.runs (share_code) where share_code is not null;
alter table fyl.runs drop constraint if exists runs_share_code_format;
alter table fyl.runs add constraint runs_share_code_format
    check (share_code is null or share_code ~ '^[a-z0-9]{12}$');

-- 2. Картинки итога: публичная корзина только на чтение. Политик на запись
--    нет, поэтому загружать туда может только сервер (ключ service_role).
--    Только PNG и не больше 1,5 МБ — остальное хранилище отклонит само.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fyl-cards', 'fyl-cards', true, 1572864, array['image/png'])
on conflict (id) do update
   set public = true,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;
