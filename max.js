/*
 * max.js — связь игры с сервером (Supabase) и с MAX.
 *
 * Что делает:
 *   1. Берёт подписанные параметры запуска из MAX и отправляет их с каждым
 *      запросом. Личность игрока сервер определяет по подписи, а не по тому,
 *      что прислал браузер.
 *   2. Когда партия закончена, шлёт на сервер seed и журнал действий.
 *      Балл сервер считает сам, пересчитывая партию тем же движком.
 *      Подменять что-либо в браузере бессмысленно: в таблицу попадёт
 *      только то, что сервер пересчитал сам.
 *   3. Подставляет общую таблицу лидеров вместо локальной и подтягивает
 *      прогресс игрока, чтобы он не терялся при смене устройства.
 *
 * Игра работает и без этого файла: тогда всё остаётся в браузере, как раньше.
 */
(function () {
  'use strict';

  var API = 'https://kackzczkifqoznttniqg.supabase.co/functions/v1/fyl-api';
  var CACHE_KEY = 'fin-sim-board-cache-v1';
  var QUEUE_KEY = 'fin-sim-outbox-v1';

  var B = window.GameBridge;
  if (!B || !B.Leaders) return;

  /*
   * Подписанные параметры запуска.
   *
   * MAX кладёт их во фрагмент адреса так: #WebAppData=<данные>&WebAppPlatform=…
   * Сами данные при этом ЗАКОДИРОВАНЫ: внутри стоит не «hash=», а «hash%3D».
   * Раньше игра искала незакодированное «hash=», не находила — и считала,
   * что открыта в обычном браузере: «Игра открыта вне MAX», хотя это MAX.
   *
   * Теперь берём WebAppData из всех мест, где его хранит MAX (адрес,
   * sessionStorage, первая загрузка страницы, мост WebApp), и раскодируем,
   * пока не появятся настоящие поля «auth_date=…&hash=…». Именно в таком
   * виде строку проверяет сервер: значения внутри остаются закодированными,
   * как их подписал MAX.
   */
  function launchParams() {
    var W = window.WebApp;
    var raw = [];
    function add(v) { if (typeof v === 'string' && v) raw.push(v); }
    function fromHash(h) {
      try { return new URLSearchParams(String(h || '').replace(/^#/, '')).get('WebAppData'); } catch (e) { return null; }
    }
    add(W && W.initData);
    add(W && W.initDataRaw);
    add(W && W.launchParams);
    add(fromHash(location.hash));
    try { add(sessionStorage.getItem('WebAppData')); } catch (e) { /* приватный режим */ }
    try {
      var nav = performance.getEntriesByType('navigation')[0];
      if (nav) add(fromHash(new URL(nav.name).hash));
    } catch (e) { /* старый браузер */ }
    add((location.hash || '').replace(/^#/, ''));
    add((location.search || '').replace(/^\?/, ''));
    var signed = /(^|&)auth_date=[^&]+/;
    var hashed = /(^|&)hash=[0-9a-fA-F]{16,}/;
    for (var i = 0; i < raw.length; i++) {
      var c = raw[i];
      for (var k = 0; k < 3; k++) {
        if (hashed.test(c) && signed.test(c) && !/(^|&)WebAppData=/.test(c)) return c;
        var d;
        try { d = decodeURIComponent(c); } catch (e) { break; }
        if (d === c) break;
        c = d;
      }
    }
    return '';
  }

  function post(payload) {
    payload.launch_params = launchParams();
    return fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json().catch(function () { return { error: 'bad_json' }; }); });
  }

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }

  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* приватное окно */ }
  }

  /* ----------------------------------------------------------------
   * Таблица лидеров
   *
   * Экрану нужен синхронный список, а сервер отвечает асинхронно.
   * Поэтому список держим в кэше: экран читает кэш, а кэш обновляется
   * в фоне после каждого ответа сервера.
   * ---------------------------------------------------------------- */

  var board = readJSON(CACHE_KEY, []);
  // Пока первый ответ сервера не пришёл и кэша нет, рейтинг показывает скелетон
  var boardFetched = false;

  /* Один запрос — вся таблица: соревнование и четыре уровня, в каждом
     у игрока одна строка с лучшим результатом. */
  function refreshBoard() {
    return post({ action: 'leaderboard', limit: 50 }).then(function (r) {
      boardFetched = true;
      if (r && r.ok && r.rows) {
        board = r.rows;
        writeJSON(CACHE_KEY, board);
      }
      if (B.onBoard) B.onBoard();
      return board;
    }).catch(function () {
      boardFetched = true;
      if (B.onBoard) B.onBoard();   // убрать скелетон: покажем то, что есть
      return board;
    });
  }

  var serverSource = {
    kind: 'server',
    list: function () { return board.slice(); },
    pending: function () { return !boardFetched && !board.length; },
    add: function (entry) {
      // Показываем результат сразу, не дожидаясь ответа сервера: он тот же,
      // если игра не подделана. В таблице он закрепится после проверки.
      var anon = !!(B.Store && B.Store.data.anonymous);
      board = board.concat([Object.assign({}, entry, { me: true, playerId: 'me', anonymous: anon,
        name: anon ? 'Аноним' : entry.name })]);
      writeJSON(CACHE_KEY, board);
      submitRun(entry);
      return entry;
    },
    rename: function () { return false; },   // имя приходит из профиля MAX
    clear: function () { board = []; writeJSON(CACHE_KEY, board); }
  };

  /* ----------------------------------------------------------------
   * Отправка партии
   * ---------------------------------------------------------------- */

  function currentRunPayload(entry) {
    var G = B.state;
    if (!G || !G.scenario || !G.choices) return null;
    return {
      action: 'submit',
      scenario_id: G.scenario.id,
      seed: String(G.seed),
      actions: G.choices.slice(),
      client_score: entry ? entry.score : null
    };
  }

  function queue(payload) {
    var q = readJSON(QUEUE_KEY, []);
    q.push(payload);
    writeJSON(QUEUE_KEY, q.slice(-20));
  }

  function submitRun(entry) {
    var payload = currentRunPayload(entry);
    if (!payload) return;
    post(payload).then(function (res) {
      if (!res || !res.ok) {
        // Сеть могла отвалиться — попробуем при следующем запуске.
        if (!res || res.error === 'bad_json' || res.error === 'server_error') queue(payload);
        return;
      }
      refreshBoard();
      // Новые награды этой партии — на сервер, чтобы они были и на другом телефоне
      syncProgress();
    }).catch(function () { queue(payload); });
  }

  function flushQueue() {
    var q = readJSON(QUEUE_KEY, []);
    if (!q.length) return;
    writeJSON(QUEUE_KEY, []);
    q.forEach(function (payload) {
      post(payload).catch(function () { queue(payload); });
    });
  }

  /* ----------------------------------------------------------------
   * Прогресс игрока
   * ---------------------------------------------------------------- */

  /*
   * Синхронизация: отправляем свои награды, получаем историю партий,
   * награды, карточки знаний, «Анонимно» и приглашения. Так прогресс
   * не теряется при смене телефона или очистке данных MAX.
   */
  var privacyEdits = 0;   // сколько раз игрок менял «Анонимно» за эту сессию

  function syncProgress() {
    var S = B.Store;
    var edits = privacyEdits;
    // Карточки со страницы 404 едут вместе с наградами, с приставкой egg-
    var eggs = (S && S.eggs) ? S.eggs().map(function (id) { return 'egg-' + id; }) : [];
    var achievements = ((S && S.data.achievements) || []).concat(eggs);
    return post({ action: 'sync', achievements: achievements }).then(function (res) {
      if (!res || !res.ok) return;
      // Ответ синхронизации мог уйти раньше, чем игрок переключил
      // «Анонимно», а прийти позже. Тогда он старше выбора игрока.
      if (res.player && S && edits === privacyEdits) {
        S.data.anonymous = !!res.player.anonymous;
        S.save();
      }
      var ids = (res.progress && res.progress.concepts) || [];
      if (ids.length && S && S.learnAll) S.learnAll(ids);
      if (S && S.mergeServer) S.mergeServer(res.runs || [], res.achievements || []);
      // Приглашённые друзья: число с сервера открывает значки «За друзей»
      // и запоминается, чтобы профиль показал ссылку сразу.
      var ref = res.referral;
      if (ref && S) {
        S.data.referral = { link: ref.link || null, invited: ref.invited | 0, pending: ref.pending | 0 };
        S.save();
        if (B.Achievements && B.Achievements.syncInvites) B.Achievements.syncInvites(ref.invited);
      }
      if (B.onSynced) B.onSynced();
    }).catch(function () { /* не критично: останутся данные устройства */ });
  }

  /* ----------------------------------------------------------------
   * Запуск
   * ---------------------------------------------------------------- */

  /*
   * Чужая партия по ссылке (startapp=r_<код>). Чтение публичное: подпись
   * не нужна, поэтому работает и в обычном браузере. Код проверяется
   * ещё здесь — в запрос уходит только 12 символов [a-z0-9].
   */
  B.fetchShared = function (code) {
    if (!/^[a-z0-9]{12}$/.test(String(code || ''))) return Promise.resolve({ error: 'bad_code' });
    return fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'shared', code: String(code) })
    }).then(function (r) { return r.json().catch(function () { return { error: 'bad_json' }; }); },
      function () { return { error: 'offline' }; });
  };
  if (B.state && B.state.pendingShare && B.openShared) B.openShared(B.fetchShared(B.state.pendingShare));

  // Без подписи MAX сервер не примет ни партию, ни прогресс — в обычном
  // браузере игра просто остаётся локальной.
  if (!launchParams()) return;

  B.Leaders.use(serverSource);

  /*
   * Карточка профиля в игре берёт данные отсюда. Наличие этого объекта —
   * признак того, что игра открыта в MAX и серверу есть что спросить.
   */
  window.FylProfile = {
    online: true,
    load: function () { return post({ action: 'progress' }); },
    /* Удалить прогресс и на сервере: иначе он вернулся бы при следующей
       синхронизации. Очередь неотправленных партий тоже очищается. */
    reset: function () {
      return post({ action: 'reset' }).then(function (res) {
        if (res && res.ok) { writeJSON(QUEUE_KEY, []); board = []; writeJSON(CACHE_KEY, board); refreshBoard(); }
        return res;
      });
    }
  };

  /*
   * Ссылка на свою партию (и, по желанию, картинка итога). Сервер
   * проверяет партию тем же движком и выдаёт короткий код; картинку
   * кладёт в публичное хранилище, чтобы MAX мог её скачать.
   */
  window.FylShare = {
    create: function (opts) {
      var payload = currentRunPayload(null);
      if (!payload) return Promise.resolve({ error: 'no_run' });
      payload.action = 'share';
      if (opts && opts.image) payload.image = opts.image;
      return post(payload).catch(function () { return { error: 'offline' }; });
    }
  };

  /*
   * «Анонимно»: имя и аватарка не показываются в таблице лидеров.
   * Выбор хранит сервер, поэтому он одинаковый на всех устройствах.
   */
  var synced = null;
  window.FylPrivacy = {
    /* null — пока неизвестно: сервер ещё не ответил. Показывать в это
       время «выключено» нельзя — это может быть неправдой. */
    get: function () {
      var v = B.Store && B.Store.data.anonymous;
      return typeof v === 'boolean' ? v : null;
    },
    ready: function () { return synced || Promise.resolve(); },
    set: function (anonymous) {
      privacyEdits++;
      return post({ action: 'privacy', anonymous: !!anonymous }).then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.error) || 'privacy_failed');
        if (B.Store) { B.Store.data.anonymous = !!res.anonymous; B.Store.save(); }
        return refreshBoard().then(function () { return res; });
      });
    }
  };

  /*
   * Экран загрузки ждёт этот промис: пока идут первые запросы к серверу,
   * шкала честно показывает, что ещё не всё готово.
   */
  synced = syncProgress();
  window.FylBoot = Promise.all([refreshBoard(), synced]);

  flushQueue();
})();
