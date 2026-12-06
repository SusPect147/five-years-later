/*
 * ui.js — интерфейс игры «Пять лет спустя».
 *
 * Вся графика делается кодом: SVG и CSS-трансформы, никаких растровых ассетов.
 * Это осознанный выбор под мини-приложение: мгновенная загрузка, вес в килобайтах,
 * предсказуемое поведение в webview мессенджера.
 *
 * Разделение ответственности:
 *   engine.js  — считает деньги
 *   content.js — описывает сценарии
 *   ui.js      — только показывает и собирает решения
 * UI не производит собственных финансовых расчётов.
 *
 * ВЕРСИЯ ИНТЕРФЕЙСА 3 (redesign): premium dark, cinematic game UI.
 * Игровая логика не менялась — переписан только слой представления.
 * Единственное новое вычисление в UI — предварительный просмотр стоимости
 * варианта (previewChoice). Оно выполняется на КОПИИ состояния через настоящий
 * Engine.api, поэтому не может ни изменить партию, ни разойтись с движком.
 */
(function () {
  'use strict';

  var E = window.Engine;
  var C = window.Content;

  // Движок должен знать пул событий, чтобы разворачивать сценарии со слотами,
  // и список инструментов, чтобы считать цены на бирже.
  E.setPool(C.pool);
  if (E.setMarket) E.setMarket(C.instruments || []);

  /* Утилиты */

  var MONTHS = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
  var MONTHS_FULL = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
    'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* Разряды разделяет УЗКИЙ НЕРАЗРЫВНЫЙ пробел. С обычным тонким браузер
     спокойно переносит «18 000 ₽» на две строки, и сумма разваливается
     пополам прямо посреди предложения. */
  function fmt(x) {
    var v = Math.round(Math.abs(x));
    var s = String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (x < 0 ? '−' : '') + s + ' ₽';
  }

  function fmtPlain(x) {
    var v = Math.round(Math.abs(x));
    var s = String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (x < 0 ? '−' : '') + s;
  }

  function fmtShort(x) {
    var a = Math.abs(x);
    if (a >= 1000000) return (x / 1000000).toFixed(1).replace('.0', '') + ' млн';
    if (a >= 1000) return Math.round(x / 1000) + ' тыс';
    return String(Math.round(x));
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* Склонение по числу: 1 месяц, 2 месяца, 5 месяцев. */
  function plural(n, one, few, many) {
    var m = n % 10, h = n % 100;
    if (m === 1 && h !== 11) return one;
    return m >= 2 && m <= 4 && (h < 10 || h >= 20) ? few : many;
  }

  /* Первый элемент списка с нужным значением поля; null, если такого нет. */
  function findIn(list, key, value) {
    for (var i = 0; i < list.length; i++) if (list[i][key] === value) return list[i];
    return null;
  }

  /*
   * Ячейка «подпись — значение». Форма у всех панелей одна, различаются
   * только теги и классы, поэтому семь почти одинаковых функций
   * (exCell, previewCell, ctxCell, vFact, bfRow, fcRow, afterCell)
   * собраны здесь в одном месте.
   */
  function labelValue(boxTag, boxCls, partTag, labCls, valCls, lab, val, mod) {
    var c = el(boxTag, boxCls + (mod ? ' ' + mod : ''));
    c.appendChild(el(partTag, labCls, lab));
    c.appendChild(el(partTag, valCls, val));
    return c;
  }

  /*
   *  СУММЫ В ТЕКСТЕ СОБЫТИЯ
   *
   *  События написаны под доход около 62 000 ₽, а движок пересчитывает
   *  суммы под доход сценария. Из-за этого в тексте стояло «130 000 ₽»,
   *  а списывалось 201 500 ₽: игра называла одну цифру, а делала другое,
   *  и верить ей было нельзя.
   *
   *  Поэтому суммы в текстах записаны как {130000}, а сюда подставляется
   *  ровно то число, которое посчитает движок. Скобки с двумя цифрами
   *  и меньше не трогаем: это может быть кусок регулярного выражения,
   *  а не деньги.
   */

  function evalText(str, state) {
    var st = state || (G.run && G.run.state);
    if (typeof str === 'function') return str(st, E);
    if (str == null) return str;
    // {N} — сумма под доход, {+N} и {+=N} — прибавка ровно в том размере,
    // в каком её начислит движок. Формула одна — в движке.
    return E.fillText(st, str);
  }

  /*
   *  Блокировка прокрутки страницы
   *
   *  Пока открыто модальное окно (биржа, карточка знаний) или шторка
   *  решения на телефоне, страница под ними не должна ездить. Иначе игрок
   *  прокручивает содержимое окна, промахивается мимо него — и незаметно
   *  уезжает фон, а после закрытия оказывается совсем в другом месте.
   */

  /*
   *  ОШИБКИ
   *
   *  Раньше почти каждый вызов к документу был обёрнут в пустой
   *  try/catch. Выглядело это как забота об устойчивости, а работало
   *  как затычка: сломанный обработчик, опечатка в селекторе или
   *  исключение внутри события молча проглатывались, игра продолжала
   *  идти «почти правильно», и найти причину было невозможно.
   *
   *  Теперь по-другому. Свой код не оборачивается ни во что: если он
   *  падает — он падает, и это видно. Обёртки остались ровно там, где
   *  отсутствие возможности НЕ является ошибкой: хранилище в приватном
   *  окне, matchMedia в старом браузере, мост MAX вне мессенджера.
   *  Такие места помечены явно — feature() и bridge().
   *
   *  Всё, что всё-таки сломалось, попадает сюда: в консоль и в полосу
   *  внизу экрана. Молча не теряется ничего.
   */

  var Fail = {
    seen: [],

    report: function (where, err) {
      var text = where + ': ' + ((err && err.message) || err);
      Fail.seen.push({ where: where, error: err, at: new Date() });
      if (window.console && console.error) console.error('[Пять лет спустя] ' + text, err);
      Fail.show(text);
    },

    /** Полоса внизу экрана: ошибку должно быть видно, а не только в консоли. */
    show: function (text) {
      var box = document.getElementById('err-strip');
      if (!box) {
        box = document.createElement('div');
        box.id = 'err-strip';
        box.className = 'err-strip';
        var close = document.createElement('button');
        close.className = 'err-close';
        close.textContent = '×';
        close.setAttribute('aria-label', 'Скрыть');
        close.onclick = function () { box.remove(); };
        box.appendChild(document.createElement('div')).className = 'err-list';
        box.appendChild(close);
        document.body.appendChild(box);
      }
      var list = box.querySelector('.err-list');
      var row = document.createElement('div');
      row.className = 'err-row';
      row.textContent = text;
      list.appendChild(row);
      while (list.children.length > 4) list.removeChild(list.firstChild);
      box.setAttribute('data-count', String(Fail.seen.length));
    }
  };

  window.addEventListener('error', function (e) {
    if (e && e.target && e.target.tagName === 'SCRIPT') return;   // это ловит загрузчик
    Fail.report('Ошибка выполнения', e.error || e.message);
  });
  window.addEventListener('unhandledrejection', function (e) {
    Fail.report('Необработанный отказ', e.reason);
  });

  /**
   * Возможность браузера, которой может не быть.
   * Отсутствие — штатная ситуация, поэтому здесь молчание оправдано.
   * Внутрь помещается ОДИН вызов, а не кусок логики: иначе обёртка снова
   * начнёт прятать наши собственные ошибки.
   */
  function feature(fn, fallback) {
    try { return fn(); } catch (e) { return fallback; }
  }

  /** Системная настройка «меньше движения». */
  function reducedMotion() {
    return feature(function () {
      return window.matchMedia('(prefers-reduced-motion:reduce)').matches;
    }, false);
  }

  /**
   * Мост MAX. Вне мессенджера его нет — это не ошибка, а обычный запуск
   * в браузере. Всё, что не про отсутствие моста, всплывает наверх.
   */
  function bridge(fn) {
    if (!window.WebApp) return false;
    fn(window.WebApp);
    return true;
  }

  var scrollLocks = 0;

  function setLockClass(on) {
    document.documentElement.classList.toggle('scroll-locked', on);
    document.body.classList.toggle('scroll-locked', on);
  }

  function lockScroll(on) {
    scrollLocks = Math.max(0, scrollLocks + (on ? 1 : -1));
    setLockClass(scrollLocks > 0);
  }

  function clearScrollLocks() {
    scrollLocks = 0;
    setLockClass(false);
  }

  /**
   * Страховка от «залипшего» замка прокрутки.
   *
   * Замок ставится только модальными окнами. Если ни одного окна в разметке
   * нет, а замок остался — счётчик разошёлся с реальностью (окно сняли
   * перерисовкой экрана, обработчик закрытия не сработал, окно закрыли
   * дважды). Раньше это выглядело как «колесо мыши не листает страницу»,
   * и вылечить это можно было только перезагрузкой.
   *
   * Наблюдатель за телом документа приводит замок в соответствие с тем,
   * что на экране на самом деле: нет окон — нет замка.
   */
  function syncScrollLock() {
    if (!document.querySelectorAll('.modal-wrap').length && scrollLocks) clearScrollLocks();
  }

  if (window.MutationObserver) {
    new MutationObserver(syncScrollLock).observe(document.body, { childList: true });
  }

  /**
   * Карта решения больше нигде не перекрывает страницу: и на телефоне,
   * и на ПК это обычная карточка в потоке документа. Функция оставлена,
   * чтобы старые вызовы читались, и всегда отвечает «нет».
   *
   * Почему так: пока карта была шторкой на весь экран, страница под ней
   * стояла на замке. А карта открыта почти всё время партии — значит,
   * почти всё время колесо мыши не листало ничего, и до кошелька,
   * портфеля и хроники было не добраться.
   */
  function sheetIsOverlay() {
    return false;
  }

  /**
   * Смена экрана всегда начинается сверху. Без этого после клика по карточке,
   * до которой пришлось прокрутить меню, игрок попадал на игровой экран
   * с уже уехавшей шапкой времени.
   */
  function resetScroll() {
    // Экран сменился — все замки прокрутки снимаются вместе с их окнами.
    clearScrollLocks();
    // Экран перерисовался сам в себя — прокрутку не трогаем.
    if (keepScrollOnce) { keepScrollOnce = false; return; }
    if (root) root.scrollTop = 0;
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }

  /*
   *  Иконки — единый линейный набор, рисуется кодом.
   *  Эмодзи не используются нигде: они выглядят чужеродно в тёмной теме
   *  и по-разному на разных платформах.
   */

  var ICONS = {
    user: '<circle cx="12" cy="8.6" r="3.6"/><path d="M5 19.4c1-3 3.6-4.6 7-4.6s6 1.6 7 4.6"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.4 2.4c-.7.3-1 .9-1 1.6v.4"/><path d="M12 17.2h.01"/>',
    gear: '<path d="M4 7.5h9M17 7.5h3M4 16.5h3M11 16.5h9"/><circle cx="15" cy="7.5" r="2.4"/><circle cx="9" cy="16.5" r="2.4"/>',
    arrow: '<path d="M4.5 12h14"/><path d="M13 6.5 18.5 12 13 17.5"/>',
    back: '<path d="M19.5 12h-14"/><path d="M11 6.5 5.5 12 11 17.5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.2V12l3.2 2"/>',
    layers: '<path d="M12 3.5 3.5 8l8.5 4.5L20.5 8z"/><path d="m3.5 13 8.5 4.5 8.5-4.5"/>',
    wallet: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v2.5"/><rect x="4" y="7.5" width="16" height="11.5" rx="2.2"/><path d="M20 11.5h-3.4a1.9 1.9 0 0 0 0 3.8H20"/>',
    shield: '<path d="M12 3.5 5.5 6v5.4c0 3.7 2.6 7.1 6.5 8.6 3.9-1.5 6.5-4.9 6.5-8.6V6z"/>',
    heart: '<path d="M12 19.5s-6.8-4-6.8-8.6A3.9 3.9 0 0 1 12 8.4a3.9 3.9 0 0 1 6.8 2.5c0 4.6-6.8 8.6-6.8 8.6z"/>',
    bolt: '<path d="M13.2 3.5 6 13.2h4.6l-.8 7.3L17.4 11h-4.6z"/>',
    check: '<path d="M4.8 12.4 9.6 17l9.6-10"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.9v2.3M12 18.8v2.3M2.9 12h2.3M18.8 12h2.3M5.5 5.5l1.6 1.6M16.9 16.9l1.6 1.6M18.5 5.5l-1.6 1.6M7.1 16.9l-1.6 1.6"/>',
    moon: '<path d="M20.2 14.4A8.3 8.3 0 0 1 9.6 3.8a8.5 8.5 0 1 0 10.6 10.6z"/>',
    play: '<path d="M8 5.5 18.5 12 8 18.5z"/>',
    refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.4"/><path d="M19.8 4.5v4.2h-4.2"/>',
    flag: '<path d="M6 20.5V4"/><path d="M6 5.2h11l-2.4 3.6L17 12.4H6z"/>',
    alert: '<path d="M12 4.5 3 19.5h18z"/><path d="M12 10v4M12 16.8h.01"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M16.2 14.6c2.3.1 3.9 1.7 4.3 4.4"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.2"/><path d="M15.5 8.5V6.2a1.7 1.7 0 0 0-1.7-1.7H6.2a1.7 1.7 0 0 0-1.7 1.7v7.6a1.7 1.7 0 0 0 1.7 1.7h2.3"/>',
    share: '<circle cx="17.5" cy="6" r="2.5"/><circle cx="6.5" cy="12" r="2.5"/><circle cx="17.5" cy="18" r="2.5"/><path d="m8.8 10.8 6.4-3.6M8.8 13.2l6.4 3.6"/>',
    trash: '<path d="M4.5 7h15"/><path d="M9.5 7V5.2h5V7"/><path d="M6.6 7l.9 12.3h9l.9-12.3"/>',
    lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.3 10.5V8.2a3.7 3.7 0 0 1 7.4 0v2.3"/>',
    spark: '<path d="M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.4l-1.9-5.6-5.6-1.9L10.1 9z"/>',
    chart: '<path d="M4 19.5h16"/><path d="m5 15 4.5-4.8 3.5 2.6 5.5-6.3"/>',
    dice: '<rect x="4.5" y="4.5" width="15" height="15" rx="3.2"/><path d="M9 9h.01M15 9h.01M9 15h.01M15 15h.01M12 12h.01"/>',
    briefcase: '<rect x="3.5" y="7.5" width="17" height="12" rx="2.2"/><path d="M9 7.5V6a1.8 1.8 0 0 1 1.8-1.8h2.4A1.8 1.8 0 0 1 15 6v1.5"/><path d="M3.5 12.5h17"/>',
    trend: '<path d="M4 16.5 9.5 11l3.5 3.2L20 7"/><path d="M15.5 7H20v4.4"/>',
    trendDown: '<path d="M4 7.5 9.5 13l3.5-3.2L20 17"/><path d="M15.5 17H20v-4.4"/>',
    minus: '<path d="M5.5 12h13"/>',
    plus: '<path d="M12 5.5v13M5.5 12h13"/>',
    coin: '<ellipse cx="12" cy="7.5" rx="7" ry="3"/><path d="M5 7.5v9c0 1.7 3.1 3 7 3s7-1.3 7-3v-9"/><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
    book: '<path d="M4.5 5.5A2 2 0 0 1 6.5 3.5H19.5v15H6.5a2 2 0 0 0-2 2z"/><path d="M4.5 20.5v-15"/><path d="M9 8h6"/>',
    trophy: '<path d="M8 4.5h8v5a4 4 0 0 1-8 0z"/><path d="M8 6.5H5a2.5 2.5 0 0 0 3 3.6M16 6.5h3a2.5 2.5 0 0 1-3 3.6"/><path d="M12 13.5v3.5M8.5 20h7"/>',
    medal: '<circle cx="12" cy="14.5" r="5"/><path d="m8.6 10.8-3-6.3h4l2.4 5M15.4 10.8l3-6.3h-4L12 9.5"/>',
    home: '<path d="M4 11 12 4.5l8 6.5"/><path d="M6.2 9.5v10h11.6v-10"/>'
  };

  function icon(name, cls) {
    var n = el('span', 'ic' + (cls ? ' ' + cls : ''));
    var p = ICONS[name];
    if (!p) return n;
    n.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      p + '</svg>';
    return n;
  }

  /*
   *  Тема оформления
   *
   *  По умолчанию игра идёт за системной настройкой: светлая днём,
   *  тёмная там, где так настроен компьютер. Кнопка в шапке ставит
   *  выбор жёстко и запоминает его — в классе проектор и ноутбук
   *  учителя часто требуют разного.
   *
   *  Значение проставляется атрибутом data-theme на <html> ещё до
   *  отрисовки (скрипт в <head> index.html), иначе при загрузке
   *  успевала бы мигнуть не та тема.
   */

  var Theme = {
    KEY: 'five-years.theme',

    systemDark: function () {
      return feature(function () {
        return window.matchMedia('(prefers-color-scheme:dark)').matches;
      }, false);
    },

    current: function () {
      var el = document.documentElement;
      var set = el && el.getAttribute ? el.getAttribute('data-theme') : null;
      if (set === 'dark' || set === 'light') return set;
      return Theme.systemDark() ? 'dark' : 'light';
    },

    apply: function (t) {
      // Светлая или тёмная тема снимает секретное оформление
      if (Look.isTerm()) Look.clearSkin();
      document.documentElement.setAttribute('data-theme', t);
      Theme.scheme(t);
      // Приватное окно запрещает запись — это не ошибка игры
      feature(function () { localStorage.setItem(Theme.KEY, t); });
      var m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute('content', t === 'dark' ? '#000000' : '#F5F5F7');
    },

    toggle: function () {
      Theme.apply(Theme.current() === 'dark' ? 'light' : 'dark');
    },

    /* Схема для браузера: светлой — «only light», чтобы WebView в MAX
       не затемнял её сам, когда телефон в тёмной теме. */
    scheme: function (t) {
      var cs = document.getElementById && document.getElementById('meta-scheme');
      if (cs && cs.setAttribute) cs.setAttribute('content', t === 'dark' ? 'dark' : 'only light');
    }
  };

  /*
   *  ОФОРМЛЕНИЕ
   *
   *  Кроме светлой и тёмной темы есть секретная — «Терминал»: почти
   *  чёрный фон, моноширинные подписи капсом, острые углы, тонкие линии
   *  вместо теней, тёплый оранжевый акцент и живой фон из символов.
   *  Выбирается только в настройках — ради неё туда и стоит заглянуть.
   *  Само оформление — слой CSS под html[data-skin="term"].
   */
  /* Секретные темы: свои шрифты, цвет строки состояния и живой фон */
  var SKINS = {
    term: {
      fonts: 'https://fonts.googleapis.com/css2?family=Geist:wght@300;400;500;600&family=Geist+Mono:wght@400;500&display=swap',
      bar: '#0a0a0a', field: 'glyphs'
    }
  };
  var LOOKS = [
    { id: 'light', title: 'Светлая', sub: 'Как в iOS: светлый фон, мягкие тени' },
    { id: 'dark', title: 'Тёмная', sub: 'Чёрный фон, бережёт глаза вечером' },
    { id: 'term', title: 'Терминал', sub: 'Ночной интерфейс: тонкие шрифты, линии вместо теней, живой фон', secret: true }
  ];
  var Look = {
    KEY: 'five-years.skin',
    skin: function () {
      var el = document.documentElement;
      var v = el && el.getAttribute ? el.getAttribute('data-skin') : null;
      return v && SKINS[v] ? v : '';
    },
    isTerm: function () { return Look.skin() === 'term'; },
    current: function () { return Look.skin() || Theme.current(); },
    title: function () {
      var id = Look.current();
      return LOOKS.filter(function (l) { return l.id === id; })[0].title;
    },
    loadFonts: function (id) {
      var sk = SKINS[id];
      if (!sk || !document.head || document.getElementById('skin-fonts-' + id)) return;
      var l = document.createElement('link');
      l.id = 'skin-fonts-' + id;
      l.rel = 'stylesheet';
      l.href = sk.fonts;
      document.head.appendChild(l);
    },
    /** Включить живые эффекты выбранной темы (и выключить чужие). */
    startEffects: function (id) {
      var sk = SKINS[id];
      GlyphField.stop();
      if (!sk) return;
      if (sk.field) GlyphField.start(sk.field);
    },
    clearSkin: function () {
      document.documentElement.removeAttribute('data-skin');
      feature(function () { localStorage.removeItem(Look.KEY); });
      Look.startEffects('');
    },
    set: function (id) {
      if (SKINS[id]) {
        var html = document.documentElement;
        html.setAttribute('data-skin', id);
        html.setAttribute('data-theme', 'dark');
        Theme.scheme('dark');
        feature(function () { localStorage.setItem(Look.KEY, id); localStorage.setItem('five-years.term-seen', '1'); });
        var m = document.querySelector('meta[name="theme-color"]');
        if (m) m.setAttribute('content', SKINS[id].bar);
        Look.loadFonts(id);
        Look.startEffects(id);
      } else {
        Theme.apply(id);
      }
      syncThemeButtons();
      scheduleBottomInset();
    }
  };

  /** Иконки на кнопках темы — после смены оформления из настроек. */
  function syncThemeButtons() {
    var dark = Theme.current() === 'dark';
    [].forEach.call(document.querySelectorAll('.theme-btn'), function (b) {
      b.innerHTML = '';
      b.appendChild(icon(dark ? 'sun' : 'moon'));
      b.setAttribute('aria-label', dark ? 'Светлая тема' : 'Тёмная тема');
    });
  }

  /** Сменить оформление плавно: круг раскрывается от места нажатия. */
  function applyLook(id, origin, e) {
    if (id === Look.current()) return;
    var reduced = reducedMotion();
    if (reduced) { Look.set(id); return; }
    if (!document.startViewTransition) {
      var html = document.documentElement;
      html.classList.add('theme-anim');
      Look.set(id);
      setTimeout(function () { html.classList.remove('theme-anim'); }, 480);
      return;
    }
    var r = origin && origin.getBoundingClientRect ? origin.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
    var x = e && e.clientX ? e.clientX : r.left + r.width / 2;
    var y = e && e.clientY ? e.clientY : r.top + r.height / 2;
    var end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    var vt = feature(function () { return document.startViewTransition(function () { Look.set(id); }); }, null);
    if (!vt) { Look.set(id); return; }
    // Переход, прерванный следующим нажатием, отклоняет свои промисы —
    // это не ошибка, глушим их, чтобы не сыпались в консоль.
    if (vt.finished && vt.finished.catch) vt.finished.catch(function () {});
    if (vt.updateCallbackDone && vt.updateCallbackDone.catch) vt.updateCallbackDone.catch(function () {});
    vt.ready.then(function () {
      document.documentElement.animate(
        { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + end + 'px at ' + x + 'px ' + y + 'px)'] },
        { duration: id === 'term' ? 760 : 520, easing: 'cubic-bezier(.16,1,.3,1)', pseudoElement: '::view-transition-new(root)' });
    }).catch(function () {});
  }

  /** Выбор оформления: три карточки с живым превью. */
  function buildLookPicker(onPick) {
    var box = el('div', 'look-picker');
    box.setAttribute('role', 'radiogroup');
    box.setAttribute('aria-label', 'Оформление');
    LOOKS.forEach(function (l) {
      var b = el('button', 'look-opt look-' + l.id + (Look.current() === l.id ? ' on' : ''));
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', Look.current() === l.id ? 'true' : 'false');
      // Мини-экран: шапка, карточка с заголовком, строкой текста и кнопкой.
      // Раскладка у всех трёх одна — отличаются только цвета и форма.
      var prev = el('span', 'look-prev');
      prev.setAttribute('aria-hidden', 'true');
      var top = el('i', 'lp-top');
      top.appendChild(el('i', 'lp-logo'));
      top.appendChild(el('i', 'lp-pill'));
      prev.appendChild(top);
      var card = el('i', 'lp-card');
      card.appendChild(el('i', 'lp-h'));
      card.appendChild(el('i', 'lp-t'));
      card.appendChild(el('i', 'lp-cta'));
      prev.appendChild(card);
      b.appendChild(prev);
      var tx = el('span', 'look-tx');
      var t = el('b', null, l.title);
      if (l.secret) t.appendChild(el('span', 'look-badge', 'секрет'));
      tx.appendChild(t);
      tx.appendChild(el('span', null, l.sub));
      b.appendChild(tx);
      var mark = el('span', 'look-mark');
      mark.appendChild(icon('check'));
      b.appendChild(mark);
      b.onclick = function (e) {
        MaxBridge.haptic(l.id === 'term' ? 'medium' : 'light');
        applyLook(l.id, b, e);
        [].forEach.call(box.children, function (o) {
          var on = o === b;
          o.classList.toggle('on', on);
          o.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        if (onPick) onPick(l.id);
      };
      box.appendChild(b);
    });
    return box;
  }

  /** Шторка выбора оформления — из профиля. */
  function showLookSheet(after) {
    var sh = openSheet('look-sheet');
    var c = sh.card;
    var head = el('div', 'ls-head');
    head.appendChild(el('h3', 'cs-title', 'Оформление'));
    head.appendChild(el('p', 'cs-text', 'Светлое, тёмное — или одно из секретных'));
    c.appendChild(head);
    var list = buildLookPicker(function () { if (after) setTimeout(after, 30); });
    c.appendChild(list);
    // Выбранная тема — сразу на виду, даже если она в конце списка
    setTimeout(function () {
      var on = list.querySelector('.look-opt.on');
      if (on && on.offsetTop + on.offsetHeight > list.clientHeight) list.scrollTop = on.offsetTop - 12;
    }, 30);
    var acts = el('div', 'cs-actions');
    var done = el('button', 'ghost-btn cs-no');
    done.appendChild(el('span', null, 'Готово'));
    done.onclick = function () { sh.close(); };
    acts.appendChild(done);
    c.appendChild(acts);
    return sh;
  }

  /*
   *  ЖИВОЙ ФОН «ТЕРМИНАЛА»
   *
   *  Редкие моноширинные символы — цифры, ₽, %, плюсы — проявляются и
   *  гаснут на сетке за содержимым. Иногда символ вспыхивает тёплым
   *  оранжевым. Рисуется на canvas около восьми раз в секунду и только
   *  изменившиеся клетки: на телефоне это почти ничего не стоит. Вкладка
   *  в фоне или «меньше движения» — фон замирает.
   */
  var GlyphField = (function () {
    var GAP = 22, CHARS = '··++::01₽%5/·';
    var canvas = null, ctx = null, cells = [], cols = 0, rows = 0, w = 0, h = 0, dpr = 1;
    var timer = 0, live = false;

    function size() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(w / GAP); rows = Math.ceil(h / GAP);
      cells = [];
      for (var i = 0; i < cols * rows; i++) {
        cells.push({ ch: CHARS.charAt(Math.floor(Math.random() * CHARS.length)), a: Math.random() < 0.16 ? 0.02 + Math.random() * 0.07 : 0, t: 0, hot: false });
      }
      ctx.font = '11px "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.clearRect(0, 0, w, h);
      for (var k = 0; k < cells.length; k++) paint(k);
    }

    function paint(k) {
      var c = cells[k], x = (k % cols) * GAP, y = Math.floor(k / cols) * GAP;
      ctx.clearRect(x, y, GAP, GAP);
      if (c.a <= 0.004) return;
      // Гаснет к низу экрана сама маска (CSS), здесь — только цвет
      ctx.fillStyle = c.hot ? 'rgba(232,128,74,' + Math.min(0.55, c.a * 4) + ')' : 'rgba(250,250,250,' + c.a + ')';
      ctx.fillText(c.ch, x + GAP / 2, y + GAP / 2);
    }

    function step() {
      if (!live) return;
      var n = Math.max(4, Math.round(cells.length * 0.012));
      for (var i = 0; i < n; i++) {
        var k = Math.floor(Math.random() * cells.length), c = cells[k];
        if (c.a > 0.01 && Math.random() < 0.6) { c.a = 0; c.hot = false; }
        else {
          c.ch = CHARS.charAt(Math.floor(Math.random() * CHARS.length));
          c.hot = Math.random() < 0.035;
          c.a = c.hot ? 0.13 : 0.02 + Math.random() * 0.07;
        }
        paint(k);
      }
      timer = setTimeout(step, 140);
    }

    function onResize() { if (canvas && live) size(); }
    function onVis() {
      if (!canvas) return;
      if (document.hidden) { clearTimeout(timer); timer = 0; }
      else if (live && !timer && !reducedMotion()) step();
    }

    return {
      start: function () {
        if (!document.body || !document.createElement) return;
        if (!canvas) {
          canvas = document.createElement('canvas');
          if (!canvas.getContext) { canvas = null; return; }
          canvas.id = 'glyphs';
          canvas.setAttribute('aria-hidden', 'true');
          ctx = canvas.getContext('2d');
          if (!ctx) { canvas = null; return; }
          document.body.insertBefore ? document.body.insertBefore(canvas, document.body.firstChild) : document.body.appendChild(canvas);
          window.addEventListener('resize', onResize);
          document.addEventListener('visibilitychange', onVis);
        }
        live = true;
        canvas.style.display = 'block';
        // Шрифт может догрузиться позже — перерисуем сетку им
        size();
        feature(function () { document.fonts.load('11px "Geist Mono"').then(function () { if (live) size(); }); });
        clearTimeout(timer); timer = 0;
        if (!reducedMotion()) step();
      },
      stop: function () {
        live = false;
        clearTimeout(timer); timer = 0;
        if (canvas) canvas.style.display = 'none';
      }
    };
  })();

  /*
   *  Рамка под курсором (только «Терминал» и только мышь): карточка, над
   *  которой курсор, получает координаты --mx/--my, и CSS рисует по её
   *  рамке светлое пятно ровно под указателем.
   */
  var EDGE_SEL = '.scenario-card,.hero,.hero-progress,.bc,.h3-about,.level-picker,.progress-overview,.resume-card,.pr-card,.pr-list,.rf-box,' +
    '.about-block,.lib-card,.ach,.hist-row,.look-opt,.leaders,.lead-privacy,.status-panel,.wallet-panel,.portfolio-panel,' +
    '.life-panel,.chronicle,.sheet,.verdict,.fstat,.kpi,.chart,.flows,.counterfactual,.concept,.review-item,.advice-item';
  (function edgeLight() {
    if (!document.addEventListener || !window.matchMedia) return;
    var fine = feature(function () { return window.matchMedia('(hover:hover) and (pointer:fine)').matches; }, false);
    if (!fine) return;
    var cur = null;
    function clear() {
      if (!cur) return;
      cur.classList.remove('tx-edge');
      cur.style.removeProperty('--mx');
      cur.style.removeProperty('--my');
      cur = null;
    }
    document.addEventListener('pointermove', function (e) {
      if (!Look.isTerm()) { clear(); return; }
      var t = e.target && e.target.closest ? e.target.closest(EDGE_SEL) : null;
      if (t !== cur) { clear(); cur = t; if (cur) cur.classList.add('tx-edge'); }
      if (!cur) return;
      var r = cur.getBoundingClientRect();
      cur.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      cur.style.setProperty('--my', (e.clientY - r.top) + 'px');
    }, { passive: true });
    document.addEventListener('pointerleave', clear);
  })();

  /** Кнопка переключения темы: солнце в тёмной теме, месяц в светлой. */
  function buildThemeBtn(cls) {
    var b = el('button', cls || 'nav-btn theme-btn');
    function paint() {
      var dark = Theme.current() === 'dark';
      b.innerHTML = '';
      b.appendChild(icon(dark ? 'sun' : 'moon'));
      b.setAttribute('aria-label', dark ? 'Светлая тема' : 'Тёмная тема');
      b.setAttribute('title', dark ? 'Светлая тема' : 'Тёмная тема');
    }
    paint();
    b.onclick = function (e) {
      MaxBridge.haptic('light');
      switchThemeFrom(b, e);
      paint();
    };
    return b;
  }

  /*
   *  Смена темы с круговым раскрытием от кнопки (View Transitions API).
   *  Где API нет или включено «меньше движения» — тема меняется сразу,
   *  как раньше. Сама логика темы прежняя: Theme.toggle().
   */
  /* Где View Transitions нет (часть встроенных браузеров, в том числе
     WebView), цвета всё равно меняются плавно: на время смены темы всем
     элементам включается короткий переход цвета. */
  function themeCrossfade() {
    var html = document.documentElement;
    html.classList.add('theme-anim');
    Theme.toggle();
    setTimeout(function () { html.classList.remove('theme-anim'); }, 480);
  }

  function switchThemeFrom(btn, e) {
    var reduced = feature(function () {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }, false);
    if (reduced) { Theme.toggle(); return; }
    if (!document.startViewTransition) { themeCrossfade(); return; }
    var r = btn.getBoundingClientRect();
    var x = e && e.clientX ? e.clientX : r.left + r.width / 2;
    var y = e && e.clientY ? e.clientY : r.top + r.height / 2;
    var end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    var vt = feature(function () { return document.startViewTransition(function () { Theme.toggle(); }); }, null);
    if (!vt) { Theme.toggle(); return; }
    // Переход, прерванный следующим нажатием, отклоняет свои промисы —
    // это не ошибка, глушим их, чтобы не сыпались в консоль.
    if (vt.finished && vt.finished.catch) vt.finished.catch(function () {});
    if (vt.updateCallbackDone && vt.updateCallbackDone.catch) vt.updateCallbackDone.catch(function () {});
    vt.ready.then(function () {
      document.documentElement.animate(
        { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + end + 'px at ' + x + 'px ' + y + 'px)'] },
        { duration: 520, easing: 'cubic-bezier(.16,1,.3,1)', pseudoElement: '::view-transition-new(root)' });
    }).catch(function () {});
  }

  /*
   *  Нижний таб-бар для телефона: пять разделов вне партии.
   *  На широком экране скрыт CSS-ом — там те же разделы в шапке и меню.
   */
  /*
   *  НИЖНЯЯ ПАНЕЛЬ (телефон) — одна на всё приложение
   *
   *  Раньше панель жила внутри экрана и создавалась заново при каждом
   *  переходе: пропадала, появлялась, выделение прыгало. Теперь это один
   *  элемент вне экранов. При переходе меняется только выделение — оно
   *  переезжает к новой кнопке с лёгким «перелётом» (ease-out-back).
   *  На экранах без панели (партия, итоги, заставка) она уезжает вниз.
   */
  var TABS = [
    ['menu', 'home', 'Игра', function () { renderMenu(); }],
    ['library', 'book', 'Знания', function () { renderLibrary(); }],
    ['leaders', 'trophy', 'Рейтинг', function () { renderLeaders(); }],
    ['achievements', 'medal', 'Награды', function () { renderAchievements(); }],
    ['profile', 'user', 'Профиль', function () { renderProfile(); }]
  ];
  var TabBar = {
    el: null, ind: null, items: {}, active: null,
    ensure: function () {
      if (TabBar.el || !document.body || !document.body.appendChild) return TabBar.el;
      var bar = el('nav', 'tabbar tb-hidden');
      bar.setAttribute('aria-label', 'Разделы');
      var ind = el('i', 'tb-ind');
      ind.setAttribute('aria-hidden', 'true');
      bar.appendChild(ind);
      TABS.forEach(function (t, idx) {
        var b = el('button', 'tb-item');
        b.type = 'button';
        b.appendChild(icon(t[1]));
        b.appendChild(el('span', null, t[2]));
        b.onclick = function () {
          if (TabBar.active === t[0]) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
          MaxBridge.haptic('light');
          TabBar.setActive(t[0]);   // выделение едет сразу, экран — следом
          t[3]();
          window.scrollTo(0, 0);
        };
        TabBar.items[t[0]] = { btn: b, idx: idx };
        bar.appendChild(b);
      });
      TabBar.el = bar; TabBar.ind = ind;
      document.body.appendChild(bar);
      return bar;
    },
    setActive: function (id) {
      if (!TabBar.ensure() || !TabBar.items[id]) return;
      TabBar.active = id;
      TABS.forEach(function (t) {
        var it = TabBar.items[t[0]], on = t[0] === id;
        it.btn.classList.toggle('on', on);
        it.btn.setAttribute('aria-current', on ? 'page' : 'false');
      });
      if (TabBar.ind && TabBar.ind.style) {
        /* Перелёт красив между вкладками, но у крайних «Игра» и «Профиль»
           линза вылетала бы за край панели — туда едем без перелёта. */
        var idx = TabBar.items[id].idx, edge = idx === 0 || idx === TABS.length - 1;
        TabBar.ind.style.transitionTimingFunction = edge ? 'cubic-bezier(.22,1,.36,1)' : 'cubic-bezier(.34,1.56,.64,1)';
        TabBar.ind.style.transform = 'translateX(' + (idx * 100) + '%)';
      }
    },
    show: function (id) {
      if (!TabBar.ensure()) return;
      TabBar.setActive(id);
      TabBar.el.classList.remove('tb-hidden');
    },
    hide: function () { if (TabBar.el) TabBar.el.classList.add('tb-hidden'); }
  };

  /*
   *  НИЖНИЙ ОТСТУП ПОД ПЛАШКАМИ
   *
   *  Снизу экран могут закрывать закреплённые плашки: «Выбран сценарий» и
   *  нижняя панель разделов. Их высота зависит от телефона, шрифта и темы,
   *  поэтому отступ не угадываем, а меряем: берём всё, что прибито к низу
   *  экрана, и даём странице ровно столько места, чтобы последняя строка
   *  («Это обучающая модель…») прокручивалась выше плашек.
   */
  var BOTTOM_OVERLAYS = '.menu-cta,.tabbar:not(.tb-hidden)';
  function syncBottomInset() {
    if (!document.querySelectorAll || !window.getComputedStyle) return;
    var vh = window.innerHeight || 0, inset = 0;
    [].forEach.call(document.querySelectorAll(BOTTOM_OVERLAYS), function (o) {
      var cs = getComputedStyle(o);
      if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') return;
      var r = o.getBoundingClientRect();
      // Прибито к нижней половине экрана — значит, закрывает низ страницы
      if (r.height < 1 || r.top < vh * 0.5) return;
      inset = Math.max(inset, vh - r.top);
    });
    var v = Math.ceil(inset) + 'px';
    var html = document.documentElement;
    if (html.style.getPropertyValue('--bottom-inset') !== v) html.style.setProperty('--bottom-inset', v);
    html.classList.toggle('has-inset', inset > 0);
  }
  var insetTimer = 0;
  function scheduleBottomInset() {
    if (window.requestAnimationFrame) requestAnimationFrame(syncBottomInset);
    clearTimeout(insetTimer);
    // ещё раз — когда нижняя панель доедет до места после анимации
    insetTimer = setTimeout(syncBottomInset, 520);
  }
  if (window.addEventListener) window.addEventListener('resize', scheduleBottomInset);
  feature(function () { document.fonts.ready.then(scheduleBottomInset); });

  /**
   * Плавная смена высоты блока, когда меняется его раскладка.
   * Меряем высоту до и после, а переход рисуем сами: так анимируется
   * даже переход «строка ↔ сетка», который CSS сам не умеет. Содержимое
   * при этом мягко проявляется, а блоки ниже едут вместе с краем.
   */
  function animateHeight(box, change) {
    if (reducedMotion() || !box || !box.animate || !box.getBoundingClientRect) { change(); return; }
    var h0 = box.getBoundingClientRect().height;
    change();
    var h1 = box.getBoundingClientRect().height;
    if (Math.abs(h1 - h0) < 1) return;
    box.style.overflow = 'hidden';
    var a = box.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }],
      { duration: 420, easing: 'cubic-bezier(.22,1,.36,1)' });
    [].forEach.call(box.children, function (c, i) {
      if (c.animate) c.animate([{ opacity: 0.25, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }],
        { duration: 360, delay: i ? 60 : 0, easing: 'ease-out', fill: 'backwards' });
    });
    a.onfinish = a.oncancel = function () { box.style.overflow = ''; };
  }

  /** Экран раздела с нижней панелью. Сама панель живёт отдельно — см. TabBar. */
  function addTabbar(screenEl, active) {
    screenEl.classList.add('has-tabbar');
    if (screenEl.setAttribute) screenEl.setAttribute('data-tab', active);
  }

  /*
   *  ПОКАЗ ЭКРАНА
   *
   *  Если экран перерисовывается сам в себя (вкладки рейтинга, «Анонимно»,
   *  карточка знаний), это не переход: анимация появления не играет и
   *  прокрутка остаётся на месте. Раньше любое такое нажатие выглядело как
   *  «ресет» — экран мигал и уезжал наверх. Между разделами нижней панели
   *  экран меняется коротким затуханием, без подъёма снизу.
   */
  var mounted = { key: '', tab: false };
  var keepScrollOnce = false;
  function mountScreen(w) {
    var key = String(w.className || '').replace(/\b(has-tabbar|is-refresh|tab-swap)\b/g, '').replace(/\s+/g, ' ').trim();
    var isTab = !!(w.classList && w.classList.contains('has-tabbar'));
    keepScrollOnce = false;
    if (key && key === mounted.key) {
      w.classList.add('is-refresh');
      keepScrollOnce = true;
      // Флаг живёт до конца текущего хода: если экран не вызвал resetScroll,
      // следующий настоящий переход всё равно начнётся сверху.
      setTimeout(function () { keepScrollOnce = false; }, 0);
    }
    else if (isTab && mounted.tab) w.classList.add('tab-swap');
    mounted.key = key; mounted.tab = isTab;
    root.appendChild(w);
    var tab = w.getAttribute ? w.getAttribute('data-tab') : null;
    if (isTab && tab) TabBar.show(tab); else TabBar.hide();
    scheduleBottomInset();
  }

  /** Скопировать текст: сначала современным способом, потом старым. */
  function copyText(text) {
    function legacy() {
      var ok = false;
      feature(function () {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      });
      return ok;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacy(); });
    }
    return Promise.resolve(legacy());
  }

  /* Мост к MAX (работает и без него — в обычном браузере) */

  var MaxBridge = {
    available: false,
    platform: 'browser',
    user: null,

    init: function () {
      var W = window.WebApp;
      if (!W) return;
      this.available = true;
      this.platform = W.platform || 'browser';
      var d = W.initDataUnsafe;
      if (d && d.user) this.user = d.user;
    },

    // Тактильная отдача — самый дешёвый способ сделать интерфейс живым.
    // В вебе и на десктопе метода нет, поэтому всё в try.
    haptic: function (style) {
      bridge(function (W) {
        if (W.HapticFeedback) W.HapticFeedback.impactOccurred(style);
      });
    },
    hapticNotify: function (type) {
      bridge(function (W) {
        if (W.HapticFeedback) W.HapticFeedback.notificationOccurred(type);
      });
    },
    hapticSelect: function () {
      bridge(function (W) {
        if (W.HapticFeedback) W.HapticFeedback.selectionChanged();
      });
    },

    share: function (text) {
      var sent = bridge(function (W) {
        if (!W.shareMaxContent) throw new Error('нет shareMaxContent');
        W.shareMaxContent({ text: text });
      });
      if (sent) return true;
      // Вне MAX — обычный путь: буфер обмена. Его тоже может не быть
      // (страница открыта не по https), и это не поломка игры.
      feature(function () { return navigator.clipboard.writeText(text); });
      return false;
    },

    /**
     * Поделиться ссылкой-приглашением. Внутри MAX открывается выбор чата
     * (shareMaxContent), на телефоне вне MAX — системное меню «Поделиться»,
     * а если нет и его — ссылка просто копируется. Промис говорит, чем
     * всё кончилось: 'max' | 'native' | 'copied' | 'failed'.
     */
    shareLink: function (text, link) {
      var W = window.WebApp;
      function copyFallback() {
        return copyText(text + '\n' + link).then(function (ok) { return ok ? 'copied' : 'failed'; });
      }
      function attempt(fn) {
        try {
          var r = fn();
          return Promise.resolve(r);
        } catch (e) { return Promise.reject(e); }
      }
      if (W && typeof W.shareMaxContent === 'function') {
        return attempt(function () { return W.shareMaxContent({ text: text, link: link }); })
          .then(function () { return 'max'; }, copyFallback);
      }
      if (W && typeof W.shareContent === 'function') {
        return attempt(function () { return W.shareContent({ text: text, link: link }); })
          .then(function () { return 'native'; }, copyFallback);
      }
      if (navigator.share) {
        return attempt(function () { return navigator.share({ title: 'Пять лет спустя', text: text, url: link }); })
          .then(function () { return 'native'; }, function (e) {
            // Пользователь сам закрыл меню — это не повод копировать молча.
            if (e && e.name === 'AbortError') return 'cancelled';
            return copyFallback();
          });
      }
      return copyFallback();
    },

    backButton: function (show, handler) {
      bridge(function (W) {
        var B = W.BackButton;
        if (!B) return;
        if (show) { B.onClick(handler); B.show(); } else { B.hide(); }
      });
    }
  };

  /* Локальный прогресс (без сервера) */

  var Store = {
    KEY: 'fin-sim-progress-v1',
    data: { concepts: [], forecasts: [], runs: [], best: {}, achievements: [] },

    load: function () {
      // Само хранилище может быть запрещено (приватное окно) — это нормально.
      var raw = feature(function () { return localStorage.getItem(Store.KEY); }, null);
      if (!raw) return this.data;
      // А вот испорченное содержимое — уже событие: о нём надо знать.
      try {
        this.data = Object.assign(this.data, JSON.parse(raw));
      } catch (e) {
        Fail.report('Сохранение повреждено, прогресс начат заново', e);
        feature(function () { localStorage.removeItem(Store.KEY); });
      }
      return this.data;
    },
    save: function () {
      var json = JSON.stringify(this.data);
      feature(function () { localStorage.setItem(Store.KEY, json); });
    },
    learnAll: function (ids) {
      var d = this.data, changed = false;
      ids.forEach(function (id) { if (d.concepts.indexOf(id) === -1) { d.concepts.push(id); changed = true; } });
      if (changed) this.save();
    },
    /* Шуточные карточки со страницы 404 — вне коллекции из 42 тем.
       Страница 404 к серверу не обращается и кладёт их в своё хранилище
       (EGG_KEY), игра забирает их оттуда и отправляет вместе с наградами
       с приставкой egg-, а карточки с сервера возвращает в это хранилище —
       тогда и страница 404 на другом устройстве знает, что они уже есть. */
    EGG_KEY: 'five-years.easter-cards',
    EGG_IDS: ['err-404', 'time-147'],
    addEggs: function (ids) {
      var d = this.data, list = d.eggs || (d.eggs = []), known = this.EGG_IDS, changed = false;
      (ids || []).forEach(function (id) {
        if (known.indexOf(id) !== -1 && list.indexOf(id) === -1) { list.push(id); changed = true; }
      });
      if (changed) {
        this.save();
        var json = JSON.stringify(list);
        feature(function () { localStorage.setItem(Store.EGG_KEY, json); });
      }
      return changed;
    },
    /** Собранные карточки 404, включая только что взятые на странице 404. */
    eggs: function () {
      var local = feature(function () { return JSON.parse(localStorage.getItem(Store.EGG_KEY) || '[]'); }, []);
      this.addEggs(Array.isArray(local) ? local : []);
      var known = this.EGG_IDS;
      return (this.data.eggs || []).filter(function (id) { return known.indexOf(id) !== -1; });
    },
    addForecast: function (err) { this.data.forecasts.push(err); this.save(); },
    avgForecastError: function () {
      var f = this.data.forecasts;
      if (!f.length) return null;
      return f.reduce(function (a, b) { return a + b; }, 0) / f.length;
    },
    recentForecastError: function (n) {
      var f = this.data.forecasts.slice(-(n || 5));
      if (!f.length) return null;
      return f.reduce(function (a, b) { return a + b; }, 0) / f.length;
    },
    /* Вместе с итогом сохраняется и сама партия: seed и список решений.
       Движок детерминирован, поэтому этих двух вещей достаточно, чтобы
       собрать экран итогов заново хоть через неделю. Раньше уход с
       экрана итогов означал, что разбор партии потерян навсегда.

       Полные записи занимают место, поэтому решения хранятся только у
       последних RUN_REPLAYS партий: старые остаются строкой в истории. */
    RUN_REPLAYS: 20,
    addRun: function (rec) {
      this.data.runs.push(rec);
      var b = this.data.best[rec.scenarioId];
      if (!b || rec.netWorth > b) this.data.best[rec.scenarioId] = rec.netWorth;
      var runs = this.data.runs;
      for (var i = 0; i < runs.length - this.RUN_REPLAYS; i++) {
        delete runs[i].choices;
        delete runs[i].seed;
      }
      this.save();
    },
    /**
     * Слить историю с сервера (max.js → sync).
     *
     * Сервер хранит те партии, которые сам пересчитал. Своя партия
     * узнаётся по сценарию, баллу и капиталу: seed у старых записей
     * в памяти телефона уже стёрт, а эти три числа остаются всегда.
     */
    mergeServer: function (rows, achievements) {
      var d = this.data, changed = false;
      function key(scenarioId, score, netWorth) { return scenarioId + '|' + (score | 0) + '|' + Math.round(netWorth || 0); }
      var have = {};
      d.runs.forEach(function (r) {
        have[key(r.scenarioId, r.score, r.netWorth)] = r;
        if (r.srv) have['srv:' + r.srv] = r;
      });
      (rows || []).forEach(function (x) {
        if (!x || !x.scenario_id) return;
        var sc = scenarioById(x.scenario_id);
        var nw = Math.round(Number(x.net_worth) || 0);
        var cur = have['srv:' + x.id] || have[key(x.scenario_id, x.score, nw)];
        var hasLog = Array.isArray(x.actions) && x.seed != null;
        if (cur) {
          if (!cur.srv) { cur.srv = x.id; changed = true; }
          if (hasLog && !cur.choices) { cur.seed = x.seed; cur.choices = x.actions; changed = true; }
          return;
        }
        var rec = {
          scenarioId: x.scenario_id,
          title: sc ? sc.title : x.scenario_id,
          netWorth: nw,
          score: x.score | 0,
          level: x.scenario_level || (sc && sc.level) || 1,
          grade: x.grade || '',
          goal: x.total > 0 && x.met === x.total,
          at: Date.parse(x.created_at) || Date.now(),
          srv: x.id,
          entryId: 'srv-' + x.id
        };
        if (hasLog) { rec.seed = x.seed; rec.choices = x.actions; }
        d.runs.push(rec);
        have[key(rec.scenarioId, rec.score, rec.netWorth)] = rec;
        have['srv:' + x.id] = rec;
        var b = d.best[rec.scenarioId];
        if (b == null || rec.netWorth > b) d.best[rec.scenarioId] = rec.netWorth;
        changed = true;
      });
      if (changed) {
        d.runs.sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
        for (var i = 0; i < d.runs.length - this.RUN_REPLAYS; i++) { delete d.runs[i].choices; delete d.runs[i].seed; }
      }
      var got = d.achievements || (d.achievements = []), eggs = [];
      (achievements || []).forEach(function (id) {
        if (typeof id !== 'string') return;
        if (id.indexOf('egg-') === 0) { eggs.push(id.slice(4)); return; }   // карточки 404, не награды
        if (got.indexOf(id) === -1) { got.push(id); changed = true; }
      });
      if (this.addEggs(eggs)) changed = true;
      if (changed) this.save();
      return changed;
    },
    /** Последние партии — свежие первыми. */
    recentRuns: function () {
      return this.data.runs.slice().reverse();
    },
    reset: function () {
      this.data = { concepts: [], forecasts: [], runs: [], best: {}, achievements: [] };
      feature(function () { localStorage.removeItem(Store.KEY); });
    }
  };


  /*
   *  НЕЗАКОНЧЕННАЯ ПАРТИЯ
   *
   *  Движок детерминирован: партия — это сценарий, seed и список решений.
   *  Их и сохраняем после каждого хода. Свернул приложение, закрыл MAX,
   *  вышел в меню — при следующем заходе в меню ждёт «Продолжить», и
   *  партия встаёт ровно на тот месяц, где её оставили.
   */
  var Current = {
    KEY: 'fin-sim-current-v1',
    save: function () {
      if (!G.scenario || !G.run || G.run.finished) return;
      var rec = {
        scenarioId: G.scenario.id,
        seed: G.seed,
        choices: G.choices.slice(),
        forecasts: (G.forecastErrors || []).slice(),
        startedAt: G.startedAt || Date.now(),
        month: G.run.state.month,
        cash: Math.round(G.run.state.cash),
        savedAt: Date.now()
      };
      var json = JSON.stringify(rec);
      feature(function () { localStorage.setItem(Current.KEY, json); });
    },
    load: function () {
      var raw = feature(function () { return localStorage.getItem(Current.KEY); }, null);
      if (!raw) return null;
      var rec = feature(function () { return JSON.parse(raw); }, null);
      var sc = rec && scenarioById(rec.scenarioId);
      if (!sc || rec.seed == null || !Array.isArray(rec.choices)) { Current.clear(); return null; }
      rec.scenario = sc;
      return rec;
    },
    clear: function () {
      feature(function () { localStorage.removeItem(Current.KEY); });
    }
  };

  /** Продолжить сохранённую партию с того же месяца. */
  function resumeGame(rec) {
    rec = rec || Current.load();
    if (!rec) return false;
    G.scenario = rec.scenario;
    G.seed = rec.seed;
    G.choices = rec.choices.slice();
    G.forecastErrors = (rec.forecasts || []).slice();
    G.startedAt = rec.startedAt || Date.now();
    G.animating = false;
    G.openSheet = null;
    G.timelineFull = false;
    recompute();
    // Партия могла закончиться последним сохранённым ходом — тогда
    // сразу итоги, а запись о незаконченной партии больше не нужна.
    if (G.run.finished) Current.clear();
    renderGame(true);
    return true;
  }

  /*
   *  ТАБЛИЦА ЛИДЕРОВ
   *
   *  Источник результатов вынесен отдельно от экрана. Сегодня это
   *  память браузера, завтра — общая база и профиль MAX: имя и
   *  идентификатор игрока придут оттуда, а список строк — из базы.
   *  Экрану всё равно: он просит у источника строки и рисует их.
   *  Чтобы подключить базу, достаточно передать в Leaders.use объект
   *  с теми же четырьмя методами: list, add, rename, clear.
   */

  var Leaders = (function () {
    var KEY = 'fin-sim-leaders-v1';
    var NAME_KEY = 'fin-sim-player-v1';
    var LIMIT = 300;

    var localSource = {
      kind: 'local',
      list: function () {
        var raw = feature(function () { return localStorage.getItem(KEY); }, null);
        if (!raw) return [];
        try {
          var d = JSON.parse(raw);
          return Array.isArray(d) ? d : [];
        } catch (e) {
          Fail.report('Таблица результатов повреждена, начата заново', e);
          feature(function () { localStorage.removeItem(KEY); });
          return [];
        }
      },
      save: function (rows) {
        var json = JSON.stringify(rows.slice(0, LIMIT));
        feature(function () { localStorage.setItem(KEY, json); });
      },
      add: function (entry) {
        var rows = this.list();
        rows.push(entry);
        this.save(rows);
        return entry;
      },
      rename: function (id, name) {
        var rows = this.list(), hit = false;
        rows.forEach(function (r) { if (r.id === id) { r.name = name; hit = true; } });
        if (hit) this.save(rows);
        return hit;
      },
      clear: function () { feature(function () { localStorage.removeItem(KEY); }); }
    };

    var source = localSource;

    /** Кто играет. В MAX имя и id приходят из профиля, в браузере — своё. */
    function me() {
      var u = MaxBridge.user;
      if (u && (u.id || u.username)) {
        return {
          id: 'max:' + (u.id || u.username),
          name: u.first_name || u.username || 'Игрок',
          external: true
        };
      }
      var saved = feature(function () { return localStorage.getItem(NAME_KEY); }, null);
      return { id: 'device', name: saved || '', external: false };
    }

    function setName(name) {
      name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 24);
      feature(function () { localStorage.setItem(NAME_KEY, name); });
      return name;
    }

    function byScore(a, b) {
      return (b.score - a.score) || (b.netWorth - a.netWorth) || (a.at - b.at);
    }

    return {
      /** Подменить источник: сюда встанет база, когда она появится. */
      use: function (src) { if (src && src.list && src.add) source = src; },
      me: me,
      setName: setName,
      /** Таблица ещё грузится с сервера и показать нечего — нужен скелетон. */
      pending: function () { return !!(source.pending && source.pending()); },
      submit: function (entry) { return source.add(entry); },
      rename: function (id, name) { return source.rename(id, name); },
      clear: function () { source.clear(); },
      list: function (opts) {
        opts = opts || {};
        var rows = source.list().filter(function (r) {
          if (opts.cupOnly && !r.cup) return false;
          if (opts.level && (r.cup || r.level !== opts.level)) return false;
          if (opts.scenarioId && r.scenarioId !== opts.scenarioId) return false;
          return true;
        });
        rows.sort(byScore);
        /* Одна строка на игрока — его лучший результат. Иначе один человек
           занимал полтаблицы: по строке на каждую свою партию. */
        if (opts.perPlayer) {
          var seen = {};
          rows = rows.filter(function (r) {
            var who;
            if (r.me || r.playerId === 'me') who = 'me';
            else if (r.playerId) who = 'p:' + r.playerId + '|' + (r.name || '');
            else who = 'row:' + r.id;   // чужие строки сервера уже по одной на игрока
            if (seen[who]) return false;
            seen[who] = true;
            return true;
          });
        }
        return opts.limit ? rows.slice(0, opts.limit) : rows;
      }
    };
  })();

  /*
   *  СКЕЛЕТОН
   *
   *  Пока сервер не ответил, на месте данных — серые полоски с мягким
   *  бликом той же формы, что будущий текст. Так экран не прыгает, когда
   *  данные приходят, и не врёт пустым состоянием («никто не играл»).
   */
  function skel(width, cls) {
    var s = el('i', 'skel' + (cls ? ' ' + cls : ''));
    s.setAttribute('aria-hidden', 'true');
    if (width && s.style) s.style.width = width;
    return s;
  }
  /** Подпись для экранного диктора вместо полосок. */
  function skelSay(text) { return el('span', 'sk-sr', text); }

  /* Состояние игры */

  var G = {
    scenario: null,      // определение сценария (со слотами)
    built: null,         // сценарий с собранными событиями — для отображения
    seed: null,
    choices: [],
    run: null,
    forecastErrors: [],
    screen: 'menu',
    level: 1,
    filter: 'all',        // какие сценарии показывать: все / не сыграно / сыграно
    openSheet: null,
    exPeriod: '1y',
    timelineFull: false,
    replay: null,        // какая сохранённая партия открыта на экране итогов
    returnTo: null,      // куда вернёт «Назад», если пришли не из меню
    picked: null,        // сценарий под курсором/фокусом — для главного CTA
    animating: false,
    desktop: false
  };

  var root = document.getElementById('app');

  function newSeed() {
    return String(Date.now() % 100000) + '-' + Math.floor(Math.random() * 1000);
  }

  function recompute() {
    // Сценарий со слотами разворачивается в конкретный набор событий по seed.
    G.built = E.resolveScenario(G.scenario, C.pool, G.seed);
    G.run = E.simulate(G.built, G.seed, G.choices);
    return G.run;
  }

  /*
   *  ЭКРАН: заставка «Пять лет спустя»
   *
   *  Загрузка здесь — не спиннер, а метафора партии. Пока собирается
   *  сценарий, стрелка часов делает пять оборотов, счётчик в центре
   *  отсчитывает годы, а шкала из 60 месяцев заполняется слева направо.
   *  Кольцо, стрелка, счётчик, шкала и бегунок питаются одним значением
   *  прогресса: это один механизм, а не пять независимых анимаций.
   *
   *  Пропускается по клику, Enter, Esc, пробелу и автоматически —
   *  задерживать игрока на неинтерактивном экране нельзя.
   */

  var SPLASH_MONTHS = 60;      // месяцев в партии
  var SPLASH_YEARS = 5;        // и лет соответственно
  var SPLASH_HOLD_MS = 1800;   // сколько экран ждёт игрока после «Готово»

  function renderSplash() {
    G.screen = 'splash';
    MaxBridge.backButton(false);
    root.innerHTML = '';

    /*
     *  ЗАСТАВКА «СТРОКИ + ЧАСТИЦЫ»
     *
     *  Экран только прогружает игру, чтобы внутри ничего не тормозило:
     *  шрифты, сборку всех сценариев, цены на бирже, пробную партию и
     *  ответ сервера. Когда всё готово, заставка уходит сама — кнопки
     *  «Начать» нет. Кнопка «Открыть игру» появляется, только если
     *  загрузка идёт дольше пяти секунд.
     *
     *  На фоне навстречу друг другу едут контурные строки финансовых
     *  слов, поверх них монеты-точки собираются в цифру 5 ровно настолько,
     *  насколько загружена игра. В конце точки разлетаются, строки гаснут.
     */
    var reduced = feature(function () {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }, false);

    var w = el('div', 'screen splash sp6');
    w.appendChild(el('h1', 'sp6-sr', 'Пять лет спустя — загрузка'));

    var WORDS = [['ЗАРПЛАТА', 's'], ['АРЕНДА', 'o'], ['РЕЗЕРВ', 'a'], ['КРЕДИТ', 'o'], ['ВКЛАД', 's'],
      ['АКЦИИ', 'o'], ['ИПОТЕКА', 's'], ['КЭШБЭК', 'o']];
    var rowsBox = el('div', 'sp6-rows');
    rowsBox.setAttribute('aria-hidden', 'true');
    [[0, false], [3, true], [5, false], [2, true], [6, true]].forEach(function (def) {
      var row = el('div', 'sp6-mq' + (def[1] ? ' r' : ''));
      var line = el('span');
      for (var rep = 0; rep < 2; rep++) {
        for (var k = 0; k < 8; k++) {
          var wd = WORDS[(k + def[0]) % WORDS.length];
          line.appendChild(el('b', wd[1], wd[0]));
          line.appendChild(el('i', 'sep', ' · '));
        }
      }
      row.appendChild(line);
      rowsBox.appendChild(row);
    });
    w.appendChild(rowsBox);

    var cv = el('canvas', 'sp6-canvas');
    cv.setAttribute('aria-hidden', 'true');
    w.appendChild(cv);

    // Низ экрана — одна колонка: проценты, под ними (только при долгой
    // загрузке) объяснение и кнопка. Колонка, а не наложение: раньше
    // плашка процентов налезала на текст.
    var bottom = el('div', 'sp6-bottom');
    var pct = el('div', 'sp6-pct', '0%');
    pct.setAttribute('role', 'progressbar');
    pct.setAttribute('aria-valuemin', '0');
    pct.setAttribute('aria-valuemax', '100');
    pct.setAttribute('aria-label', 'Загрузка игры');
    bottom.appendChild(pct);
    var stepLab = el('div', 'sp6-step', '');
    bottom.appendChild(stepLab);
    var slowBox = el('div', 'sp6-slow');
    slowBox.appendChild(el('p', null, 'Загрузка дольше обычного. Можно открыть игру сейчас — остальное догрузится по ходу.'));
    var openBtn = el('button', 'ghost-btn sp6-open');
    openBtn.appendChild(el('span', null, 'Открыть игру'));
    openBtn.onclick = function () { MaxBridge.haptic('medium'); leaveSplash(); };
    slowBox.appendChild(openBtn);
    bottom.appendChild(slowBox);
    w.appendChild(bottom);

    w.appendChild(el('div', 'splash-foot', 'Обучающая модель. Все организации, бумаги и предложения вымышлены.'));
    mountScreen(w);
    resetScroll();

    /* Шаги загрузки: каждый честно что-то грузит или считает */

    var steps = [
      {
        text: 'Шрифты',
        weight: 0.6,
        run: function (progress, ready) {
          // Веб-шрифт — украшение, а не условие запуска: ждём его
          // не дольше полутора секунд, дальше — системный.
          var fontDone = false;
          var fontReady = function () { if (!fontDone) { fontDone = true; ready(); } };
          setTimeout(fontReady, 1500);
          if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
            document.fonts.ready.then(fontReady, fontReady);
          } else fontReady();
        }
      },
      {
        text: 'Собираем сценарии',
        weight: 5,
        run: function (progress, ready) {
          // Порциями по 12 мс: экран продолжает отрисовываться.
          var list = C.scenarios || [], i = 0;
          function chunk() {
            var t0 = Date.now();
            while (i < list.length && Date.now() - t0 < 12) {
              try { E.resolveScenario(list[i], C.pool, 'warmup-' + list[i].id); } catch (e) { }
              i++;
            }
            progress(list.length ? i / list.length : 1);
            if (i < list.length) setTimeout(chunk, 0); else ready();
          }
          chunk();
        }
      },
      {
        text: 'Считаем цены на бирже',
        weight: 1.4,
        run: function (progress, ready) {
          var list = C.instruments || [];
          list.forEach(function (inst, k) {
            for (var m = 0; m < SPLASH_MONTHS; m++) {
              try { E.priceAt('warmup', 'warmup-seed', inst.id, m); } catch (e) { }
            }
            progress((k + 1) / (list.length || 1));
          });
          ready();
        }
      },
      {
        text: 'Пробная партия',
        weight: 1.6,
        run: function (progress, ready) {
          // Прогоняем одну партию целиком, чтобы первый настоящий ход
          // не ждал, пока браузер «разогреет» движок.
          try {
            var sc = (C.scenarios || [])[0];
            if (!sc) { ready(); return; }
            var built = E.resolveScenario(sc, C.pool, 'warmup-run');
            var picks = [], run = E.simulate(built, 'warmup-run', picks), guard = 0;
            (function step() {
              var t0 = Date.now();
              while (run && run.awaiting && guard++ < 300 && Date.now() - t0 < 12) {
                var opts = E.availableChoices(run.awaiting, run.state);
                picks.push({ eventId: run.awaiting.id, choiceId: opts[guard % opts.length].id });
                run = E.simulate(built, 'warmup-run', picks);
              }
              progress(run && run.state ? Math.min(1, run.state.month / 60) : 1);
              if (run && run.awaiting && guard < 300) setTimeout(step, 0); else ready();
            })();
          } catch (e) { ready(); }
        }
      },
      {
        text: 'Связь с сервером',
        weight: 3,
        run: function (progress, ready) {
          var boot = window.FylBoot;
          // Вне MAX сервера просто нет, и это не ошибка.
          if (!boot || !boot.then) { ready(); return; }
          boot.then(ready, ready);
        }
      }
    ];

    /* Частицы: точки-монеты собираются в цифру 5 */

    var pt = null;
    function cssVar(name, fallback) {
      return feature(function () {
        return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
      }, fallback);
    }
    function initParticles() { try { initParticlesUnsafe(); } catch (e) { pt = null; } }
    function initParticlesUnsafe() {
      var ctx = feature(function () { return cv.getContext('2d'); }, null);
      if (!ctx || !w.getBoundingClientRect) return;
      var r = w.getBoundingClientRect();
      var W = Math.max(1, Math.round(r.width)), H = Math.max(1, Math.round(window.innerHeight || r.height));
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = W * dpr; cv.height = H * dpr;
      cv.style.width = W + 'px'; cv.style.height = H + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var off = document.createElement('canvas');
      off.width = W; off.height = H;
      var o = off.getContext('2d');
      // На низких экранах цифра меньше и выше: снизу должно хватить места
      // для процентов и сообщения о долгой загрузке.
      var short = H < 700;
      var CY = H * (short ? .3 : .42);
      var S = Math.min(W, H) * (short ? .44 : .6);
      o.fillStyle = '#000';
      o.font = '800 ' + S + 'px -apple-system, "SF Pro Display", Inter, "Segoe UI", Arial, sans-serif';
      o.textAlign = 'center'; o.textBaseline = 'middle';
      o.fillText('5', W / 2, CY);
      var img = o.getImageData(0, 0, W, H).data, pts = [];
      var step = Math.max(5, Math.round(S / 40));
      for (var y = 0; y < H; y += step) for (var x = 0; x < W; x += step) {
        if (img[(y * W + x) * 4 + 3] > 128) pts.push([x, y]);
      }
      var seed = 7;
      function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      pt = {
        ctx: ctx, W: W, H: H, CY: CY,
        acc: cssVar('--acc', '#0071e3'), gold: cssVar('--gold', '#ffcc00'),
        parts: pts.map(function (t) {
          return { tx: t[0], ty: t[1], a: rnd() * Math.PI * 2, r: Math.max(W, H) * (.3 + rnd() * .5),
            sp: .4 + rnd() * .8, size: 1.3 + rnd() * 1.6, gold: rnd() < .22, delay: rnd() * .35,
            vx: (rnd() - .5) * 9, vy: (rnd() - .5) * 9 - 2 };
        })
      };
    }
    function draw(p, now, ex) {
      if (!pt) return;
      var ctx = pt.ctx;
      ctx.clearRect(0, 0, pt.W, pt.H);
      for (var i = 0; i < pt.parts.length; i++) {
        var s = pt.parts[i];
        var k = Math.max(0, Math.min(1, (p - s.delay * .5) / (.8 - s.delay * .5)));
        var e = 1 - Math.pow(1 - k, 3);
        var ang = s.a + now / 1000 * s.sp;
        var ox = pt.W / 2 + Math.cos(ang) * s.r, oy = pt.CY + Math.sin(ang) * s.r * .7;
        var x = ox + (s.tx - ox) * e, y = oy + (s.ty - oy) * e;
        var alpha = .35 + .65 * e;
        if (ex) { x += s.vx * ex * 40; y += (s.vy * ex + ex * ex * 6) * 40; alpha *= 1 - ex; }
        if (alpha <= 0) continue;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = s.gold ? pt.gold : pt.acc;
        ctx.beginPath(); ctx.arc(x, y, s.size, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    /* Привод: показываем меньшее из «сделано работы» и «прошло времени» */

    var totalWeight = 0;
    steps.forEach(function (st) { totalWeight += st.weight; });
    var loadedWeight = 0, shown = 0, allDone = false, current = 0;
    var startedAt = Date.now();
    var MIN_MS = 2200;      // на быстром телефоне экран не мигает
    var MAX_MS = 20000;     // и никогда не висит бесконечно
    var SLOW_MS = 5000;     // после этого — кнопка «Открыть игру»
    var raf = 0, buildTimer = 0, slowTimer = 0, timers = [];
    var done = false, finished = false;

    function paint(p, now) {
      var v = Math.round(p * 100);
      if (!finished) pct.textContent = v + '%';
      pct.setAttribute('aria-valuenow', String(v));
      stepLab.textContent = finished ? '' : (steps[Math.min(current, steps.length - 1)] || {}).text || '';
      draw(p, now || Date.now(), 0);
    }

    function runStep(i) {
      if (done) return;
      current = i;
      if (i >= steps.length) { allDone = true; if (reduced) finish(); return; }
      var st = steps[i], base = loadedWeight, settled = false;
      // Ни одна задача не держит экран дольше шести секунд.
      var guard = setTimeout(function () { ready(); }, 6000);
      timers.push(guard);
      function progress(frac) {
        if (settled) return;
        loadedWeight = base + st.weight * Math.max(0, Math.min(1, frac));
      }
      function ready() {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        loadedWeight = base + st.weight;
        runStep(i + 1);
      }
      try { st.run(progress, ready); } catch (e) { ready(); }
    }

    function finish() {
      if (finished || done) return;
      finished = true;
      clearTimeout(buildTimer); clearTimeout(slowTimer);
      if (raf && window.cancelAnimationFrame) cancelAnimationFrame(raf);
      shown = 1;
      paint(1);
      pct.textContent = 'Готово';
      w.classList.remove('slow');
      MaxBridge.haptic('light');
      if (reduced || !window.requestAnimationFrame) { leaveSplash(); return; }
      // Короткая пауза на собранной «5», потом точки разлетаются
      timers.push(setTimeout(function () {
        if (done) return;
        w.classList.add('exit');
        // Страховка: если кадры не идут (фоновая вкладка), уходим по таймеру
        timers.push(setTimeout(leaveSplash, 1000));
        var t0 = Date.now();
        (function boom() {
          if (done) return;
          var ex = Math.min(1, (Date.now() - t0) / 800);
          draw(1, Date.now(), ex);
          if (ex < 1) raf = requestAnimationFrame(boom); else leaveSplash();
        })();
      }, 450));
    }

    slowTimer = setTimeout(function () {
      if (!finished && !done) w.classList.add('slow');
    }, SLOW_MS);

    if (window.requestAnimationFrame && !reduced) {
      requestAnimationFrame(function () { initParticles(); });
      var frameStep = function () {
        if (done || finished) return;
        var elapsed = Date.now() - startedAt;
        var work = totalWeight ? loadedWeight / totalWeight : 1;
        var target = Math.min(work, elapsed / MIN_MS);
        shown += (target - shown) * 0.16;
        if (target - shown < 0.004) shown = target;
        paint(shown, Date.now());
        if (allDone && shown > 0.995 && elapsed >= MIN_MS) { finish(); return; }
        if (elapsed > MAX_MS) { finish(); return; }
        raf = requestAnimationFrame(frameStep);
      };
      runStep(0);
      raf = requestAnimationFrame(frameStep);
      // В фоновой вкладке requestAnimationFrame стоит — страховка
      buildTimer = setTimeout(finish, MAX_MS + 500);
    } else {
      runStep(0);
      buildTimer = setTimeout(finish, MAX_MS);
    }

    /* Выход */

    function leaveSplash() {
      // Автопереход не должен срабатывать, если игрок уже ушёл с заставки.
      if (done || G.screen !== 'splash') return;
      done = true;
      if (raf && window.cancelAnimationFrame) cancelAnimationFrame(raf);
      clearTimeout(buildTimer); clearTimeout(slowTimer);
      timers.forEach(function (t) { clearTimeout(t); });
      document.removeEventListener('keydown', onKey);
      renderMenu();
      SizeGuard.maybeShow();
    }
    function onKey(e) {
      // Пропустить заставку можно с клавиатуры, когда загрузка закончена
      // или затянулась — но не посреди сборки.
      if ((finished || w.classList.contains('slow')) && (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ')) {
        if (e.preventDefault) e.preventDefault();
        leaveSplash();
      }
    }
    document.addEventListener('keydown', onKey);
  }

  /*
   *  ЭКРАН: меню
   *
   *  Композиция: шапка → hero → уровень давления → сценарии-уровни →
   *  компактная сводка прогресса → главный CTA.
   *  Сценарии выглядят как игровые уровни: номер, превью старта, метрики.
   */

  /**
   * Меню.
   *
   * keepScroll — «мягкая» перерисовка: уровень, фильтр, обновлённая
   * карточка. Экран тот же самый, игрок остаётся на том же месте
   * страницы. Без этого любой клик по контейнеру отбрасывал его
   * в самое начало, и список приходилось искать заново.
   */
  function renderMenu(keepScroll) {
    var savedY = keepScroll ? window.scrollY : 0;
    G.screen = 'menu';
    // Выход из партии снимает замок ввода: иначе незавершённая анимация
    // хода могла бы запереть кнопки уже на другом экране.
    G.animating = false;
    MaxBridge.backButton(false);
    root.innerHTML = '';
    var w = el('div', 'screen menu');
    w.appendChild(buildAppbar());

    var wrap = el('div', 'menu-wrap');

    // Незаконченная партия — первым делом: ради неё игрок и вернулся
    var saved = Current.load();
    if (saved) wrap.appendChild(buildResumeCard(saved));

    /*
     * Сценарии как уровни
     *       Отдельным узлом: смена уровня давления меняет только его, и ради
     *       неё не нужно пересобирать весь экран. Собираем список раньше
     *       карточки наверху: он выбирает G.picked, а карточка его показывает.
     */
    var scSection = buildScenarioSection();

    /*
     * Hero
     *       Первым на экране — выбранный сценарий с целью и кнопкой «Играть».
     *       Сценарии листаются стрелками прямо в карточке, уровень меняется
     *       по нажатию на плашку уровня. Справа (на широком экране) — что
     *       это за игра и прогресс игрока; на телефоне вместо них ниже —
     *       три шага «как устроена игра».
     */
    wrap.appendChild(buildHeroMain());
    wrap.appendChild(buildHeroAbout());

    wrap.appendChild(blockHead('01', 'Уровень давления',
      'Определяет размер сумм и цену ошибки', 'block-levels'));
    wrap.appendChild(buildLevelPicker());
    wrap.appendChild(scSection);

    /* Компактная сводка прогресса */
    var err = Store.avgForecastError();
    var conceptsTotal = Object.keys(C.concepts).length;
    var opened = Store.data.concepts.length;

    var progress = el('section', 'progress-overview');
    var figs = el('div', 'po-figs');
    figs.appendChild(poFig(String(opened), 'из ' + conceptsTotal + ' решений открыто'));
    figs.appendChild(el('i', 'po-div'));
    figs.appendChild(poFig(String(Store.data.runs.length), 'партий сыграно'));
    figs.appendChild(el('i', 'po-div'));
    figs.appendChild(poFig(
      err == null ? '—' : (100 - Math.min(100, err * 100)).toFixed(0) + '%',
      'точность оценок'));
    progress.appendChild(figs);

    var ptr = el('div', 'progress-track');
    var pct = clamp(100 * opened / conceptsTotal, 0, 100);
    var pfill = el('i');
    pfill.style.width = pct.toFixed(1) + '%';
    ptr.appendChild(pfill);
    progress.appendChild(ptr);

    var plinks = el('div', 'po-links');
    var plink = el('button', 'po-link');
    plink.appendChild(el('span', null, 'Карточки знаний'));
    plink.appendChild(icon('arrow'));
    plink.onclick = function () { MaxBridge.haptic('light'); renderLibrary(); };
    plinks.appendChild(plink);

    var llink = el('button', 'po-link');
    llink.appendChild(el('span', null, 'Таблица лидеров'));
    llink.appendChild(icon('arrow'));
    llink.onclick = function () { MaxBridge.haptic('light'); renderLeaders(); };
    plinks.appendChild(llink);

    var alink = el('button', 'po-link');
    alink.appendChild(el('span', null, 'Достижения'));
    alink.appendChild(icon('arrow'));
    alink.onclick = function () { MaxBridge.haptic('light'); renderAchievements(); };
    plinks.appendChild(alink);

    // История партий: итоги больше не одноразовые, к ним можно вернуться.
    var hlink = el('button', 'po-link');
    hlink.appendChild(el('span', null, 'История партий'));
    hlink.appendChild(icon('arrow'));
    hlink.onclick = function () { MaxBridge.haptic('light'); renderHistory(); };
    plinks.appendChild(hlink);
    progress.appendChild(plinks);
    wrap.appendChild(progress);

    /* Главный CTA */
    var cta = el('div', 'menu-cta');
    var info = el('div', 'cta-info');
    info.appendChild(el('div', 'cta-lab', 'Выбран сценарий'));
    var nm = el('div', 'cta-name', G.picked ? G.picked.title : '—');
    nm.id = 'cta-name';
    info.appendChild(nm);
    cta.appendChild(info);

    var actions = el('div', 'cta-actions');
    var dice = el('button', 'ghost-btn dice-btn');
    dice.id = 'cta-dice';
    dice.appendChild(icon('dice'));
    dice.appendChild(el('span', null, 'Случайная'));
    dice.onclick = function () { rollRandom(); };
    actions.appendChild(dice);

    var start = el('button', 'primary-btn cta-main');
    start.id = 'cta-start';
    start.appendChild(el('span', null, 'Начать партию'));
    start.appendChild(icon('arrow'));
    start.onclick = function () {
      if (G.rolling) return;
      MaxBridge.haptic('medium');
      if (G.picked) startScenario(G.picked);
    };
    actions.appendChild(start);
    cta.appendChild(actions);
    wrap.appendChild(cta);

    w.appendChild(wrap);

    var disc = el('div', 'disclaimer');
    disc.textContent = 'Это обучающая модель. Все организации и предложения вымышлены. Приложение не даёт финансовых рекомендаций и не является консультацией.';
    w.appendChild(disc);
    addTabbar(w, 'menu');
    mountScreen(w);
    watchHeroGo(cta);
    if (keepScroll) {
      // Замки прокрутки снимаем (экран пересобран), но само положение
      // страницы возвращаем на место — без плавности: для игрока ничего
      // и не двигалось, он просто нажал на контейнер.
      clearScrollLocks();
      var maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.min(savedY, maxY));
    } else {
      resetScroll();
    }
  }

  /**
   * Блок «02 · Сценарий»: заголовок, фильтр и сетка карточек.
   *
   * Единственная часть меню, которая зависит от уровня давления и от
   * фильтра. Отдельной функцией — чтобы при смене уровня менять её одну,
   * а не пересобирать экран: раньше каждый щелчок по ползунку заново
   * строил всё меню, и страница на миг «моргала».
   */
  function buildScenarioSection() {
    var sec = el('div', 'sc-section');
    var list = scenariosFor(G.level);
    if (!G.picked || list.indexOf(G.picked) === -1) G.picked = list[0] || null;

    var playedIds = {};
    Store.data.runs.forEach(function (r) { playedIds[r.scenarioId] = true; });
    var playedHere = list.filter(function (x) { return playedIds[x.id]; }).length;

    sec.appendChild(blockHead('02', 'Сценарий',
      playedHere + ' из ' + list.length + ' сыграно на этом уровне'));

    /* Пятнадцать карточек — это уже список, в котором надо ориентироваться.
       Фильтр отвечает на единственный вопрос, который тут возникает:
       «что я ещё не проходил». Выбор фильтра живёт до конца сессии. */
    var filters = el('div', 'sc-filters');
    [['all', 'Все', list.length],
     ['new', 'Не сыграно', list.length - playedHere],
     ['done', 'Сыграно', playedHere]].forEach(function (f) {
      var b = el('button', 'sc-filter' + (G.filter === f[0] ? ' on' : ''));
      b.appendChild(el('span', null, f[1]));
      b.appendChild(el('span', 'scf-num', String(f[2])));
      b.disabled = f[2] === 0 && f[0] !== 'all';
      b.onclick = function () {
        if (G.rolling) return;
        G.filter = f[0];
        MaxBridge.hapticSelect();
        // Фильтр меняет только список — экран целиком не трогаем.
        refreshScenarios();
      };
      filters.appendChild(b);
    });
    sec.appendChild(filters);

    if (G.filter === 'new') list = list.filter(function (x) { return !playedIds[x.id]; });
    else if (G.filter === 'done') list = list.filter(function (x) { return playedIds[x.id]; });
    if (!list.length) { G.filter = 'all'; list = scenariosFor(G.level); }
    if (list.indexOf(G.picked) === -1) G.picked = list[0] || null;

    var grid = el('div', 'level-grid');
    var folded = 0;
    var narrowList = feature(function () { return window.matchMedia('(max-width: 720px)').matches; }, false);
    list.forEach(function (sc, index) {
      var card = el('button', 'scenario-card' + (sc === G.picked ? ' on' : ''));
      card.setAttribute('aria-label', 'Начать сценарий: ' + sc.title);
      card.setAttribute('aria-selected', sc === G.picked ? 'true' : 'false');

      var glow = el('i', 'sc-glow');
      card.appendChild(glow);

      var top = el('div', 'sc-top');
      top.appendChild(el('span', 'sc-index', String(index + 1).padStart(2, '0')));
      var best = Store.data.best[sc.id];
      if (best != null) {
        var badge = el('span', 'sc-badge');
        badge.appendChild(icon('flag'));
        badge.appendChild(el('span', null, fmtShort(best)));
        top.appendChild(badge);
      }
      card.appendChild(top);

      card.appendChild(el('div', 'sc-title', sc.title));
      card.appendChild(el('div', 'sc-tag', sc.tagline));
      card.appendChild(buildStars(sc));

      // Превью ключевого этапа: с чем игрок стартует. Это то, что отличает
      // один «уровень» от другого сильнее, чем название.
      card.appendChild(buildScenarioPreview(sc));

      var meta = el('div', 'sc-meta');
      meta.appendChild(metaChip('clock', sc.months + ' мес'));
      var count = (sc.fixed || []).length + (sc.slots || []).length;
      meta.appendChild(metaChip('layers', '~' + count + ' решений'));
      var played = Store.data.runs.filter(function (r) { return r.scenarioId === sc.id; }).length;
      if (played) meta.appendChild(metaChip('refresh', played + ' ' + plural(played, 'партия', 'партии', 'партий')));
      card.appendChild(meta);

      var goal = el('div', 'sc-goal');
      goal.appendChild(icon('flag'));
      goal.appendChild(el('span', null, sc.goalText));
      card.appendChild(goal);

      // Подпись меняется вместе с состоянием: пока сценарий не выбран,
      // клик выбирает его, а не начинает партию.
      var go = el('span', 'sc-go');
      go.appendChild(el('span', 'sc-go-text', sc === G.picked ? 'Играть' : 'Выбрать'));
      go.appendChild(icon('arrow'));
      card.appendChild(go);

      /* Наведение НЕ выбирает сценарий.
         Раньше выбор ставился на onmouseenter, и после того как курсор уходил
         в пустое место, подсветка оставалась на случайной карточке — выглядело
         так, будто интерфейс завис. Выбор — это действие, а не побочный
         эффект движения мыши. */
      card.onclick = function () {
        if (G.rolling) return;
        if (G.picked === sc) {
          MaxBridge.haptic('medium');
          startScenario(sc);
          return;
        }
        MaxBridge.hapticSelect();
        selectScenario(sc);
      };
      /* На телефоне длинный список свёрнут: видны первые четыре
         сценария и выбранный, остальные — по кнопке «Ещё N». */
      if (narrowList && !G.scAll && index >= 4 && sc !== G.picked) {
        card.classList.add('sc-folded');
        folded++;
      }
      grid.appendChild(card);
    });
    sec.appendChild(grid);
    if (folded) {
      var more = el('button', 'ghost-btn sc-more');
      more.appendChild(el('span', null, 'Ещё ' + folded + ' ' + plural(folded, 'сценарий', 'сценария', 'сценариев')));
      more.onclick = function () {
        MaxBridge.haptic('light');
        G.scAll = true;
        [].forEach.call(grid.querySelectorAll('.sc-folded'), function (c) { c.classList.remove('sc-folded'); });
        more.remove();
      };
      sec.appendChild(more);
    }
    return sec;
  }

  /**
   * Перерисовать список сценариев на месте.
   *
   * Меняется ровно один узел; шапка, ползунок, сводка прогресса и кнопка
   * внизу остаются теми же самыми объектами. Прокрутка, фокус и анимации
   * за пределами блока не сбиваются.
   */
  function refreshScenarios() {
    var old = document.querySelector('.sc-section');
    var parent = old && old.parentNode;
    // Блока нет (экран не меню или ещё не построен) либо окружение не
    // умеет заменять узлы — тогда обычная сборка меню и есть правильный
    // путь: результат тот же, просто дороже.
    if (!parent || typeof parent.replaceChild !== 'function') { renderMenu(true); return; }
    // Высоту держим на кадр, пока новый список встаёт на место: иначе
    // страница на миг становится короче и прокрутка прыгает.
    var oldH = old.getBoundingClientRect ? old.getBoundingClientRect().height : 0;
    var fresh = buildScenarioSection();
    fresh.classList.add('sc-swap');
    if (oldH && fresh.style) fresh.style.minHeight = oldH + 'px';
    parent.replaceChild(fresh, old);
    if (fresh.style) setTimeout(function () { fresh.style.minHeight = ''; }, 260);
    var nameNode = document.getElementById('cta-name');
    if (nameNode) nameNode.textContent = G.picked ? G.picked.title : '—';
    if (G.paintHero) G.paintHero();
  }

  /*
   *  ВЫБОР СЦЕНАРИЯ
   *
   *  Выбор — состояние меню, а не побочный эффект наведения курсора.
   *  Первый клик по карточке выбирает сценарий, второй (или большая
   *  кнопка внизу) начинает партию. Так же работает и жеребьёвка:
   *  кубик только выбирает, играть или нет — решает игрок.
   */

  /** Высота липкой шапки: под ней ничего не должно прятаться. */
  function stickyTop() {
    var bar = document.querySelector('.appbar');
    return (bar ? bar.getBoundingClientRect().height : 0) + 12;
  }

  /**
   * Плавная прокрутка к точке.
   *
   * Штатный behavior:'smooth' проходит любое расстояние примерно за одно
   * и то же время: короткий путь получается мягким, длинный — рывком на
   * полторы тысячи пикселей. Здесь длительность растёт вместе с
   * расстоянием, поэтому и близкий, и далёкий переезд идут с одинаково
   * спокойной скоростью.
   *
   * Любое действие игрока — колесо, палец, клавиша — прокрутку отменяет:
   * перебивать человека, который уже сам куда-то поехал, нельзя.
   */
  var scrollAnim = 0;

  function smoothScrollTo(y) {
    var maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    var to = Math.max(0, Math.min(y, maxY));
    var from = window.scrollY;
    var dist = to - from;
    if (scrollAnim) cancelAnimationFrame(scrollAnim);
    if (Math.abs(dist) < 2) return;
    if (reducedMotion() || !window.requestAnimationFrame) { window.scrollTo(0, to); return; }

    var dur = Math.max(400, Math.min(1800, Math.abs(dist) * 0.7));
    var t0 = null;
    function stop() { if (scrollAnim) cancelAnimationFrame(scrollAnim); scrollAnim = 0; drop(); }
    function drop() {
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
      window.removeEventListener('keydown', stop);
    }
    window.addEventListener('wheel', stop, { passive: true });
    window.addEventListener('touchstart', stop, { passive: true });
    window.addEventListener('keydown', stop);

    scrollAnim = requestAnimationFrame(function step(now) {
      if (t0 === null) t0 = now;
      var k = Math.min(1, (now - t0) / dur);
      // Плавный разгон и такое же плавное торможение.
      var e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      window.scrollTo(0, from + dist * e);
      if (k < 1) scrollAnim = requestAnimationFrame(step);
      else { scrollAnim = 0; drop(); }
    });
  }

  /**
   * Подвести экран так, чтобы элемент оказался у верхней кромки.
   * Нужна там, где игрок переходит от рассматривания к выбору:
   * шапка уезжает, а список занимает весь экран.
   */
  function scrollElementToTop(node) {
    if (!node) return;
    smoothScrollTo(window.scrollY + node.getBoundingClientRect().top - stickyTop());
  }

  /*
   *  ВЫБОР УРОВНЯ — ОДИН ПОЛЗУНОК
   *
   *  Пять карточек занимали целый экран и требовали читать пять
   *  описаний сразу. Ползунок говорит то же самое одной линией:
   *  слева легче, справа тяжелее, а за разрывом — соревнование,
   *  которое не «ещё сложнее», а другое.
   *
   *  Кружок можно тащить, по полосе — щёлкать, по названию — тоже,
   *  и всё это работает с клавиатуры: полоса объявляет себя слайдером.
   *  Пока идёт перетаскивание, меню не пересобирается — иначе узел,
   *  за который держится палец, исчезал бы из-под него. Уровень
   *  назначается один раз, когда кружок отпустили.
   */

  /** Доля полосы, на которой стоит уровень. Перед соревнованием — разрыв. */
  function levelPercent(index, count) {
    if (count <= 1) return 0;
    var lastIsCup = C.levels[count - 1] && C.levels[count - 1].cup;
    if (!lastIsCup) return index / (count - 1);
    // Обычные ступени занимают две трети полосы, остаток — разрыв.
    var normal = count - 1;                       // сколько ступеней сложности
    if (index >= normal) return 1;
    return normal > 1 ? (index / (normal - 1)) * 0.68 : 0;
  }

  /**
   * Доля полосы → координата в CSS.
   *
   * Ноль и единица теперь не кромка полосы, а отступ от неё: крайние
   * засечки отодвинуты внутрь на --lvl-pad, и кружок в крайних положениях
   * целиком лежит на карточке. Одна и та же формула считает положение
   * засечек, кружка, заливки и подсказки — разъехаться им негде.
   */
  function lvlPos(p) {
    return 'calc(var(--lvl-pad) + var(--lvl-span) * ' + p.toFixed(4) + ')';
  }

  function buildLevelPicker() {
    var levels = C.levels;
    var count = levels.length;
    var current = 0;
    levels.forEach(function (lv, i) { if (lv.id === G.level) current = i; });

    var box = el('section', 'level-picker');
    box.setAttribute('data-level', String(levels[current].id));

    /* --- Подписи над полосой ---
       Координаты расставляет layoutLabels: подпись центрируется по своей
       засечке и прижимается к краю, только если иначе вылезет за полосу. */
    var labels = el('div', 'lvl-labels');
    levels.forEach(function (lv, i) {
      var b = el('button', 'lvl-label' + (i === current ? ' on' : '') + (lv.cup ? ' cup' : '') +
        (levelLocked(lv.id) ? ' locked' : ''));
      b.type = 'button';
      if (levelLocked(lv.id)) b.appendChild(icon('lock'));
      b.appendChild(el('span', null, lv.title));
      b.onclick = function () {
        if (G.rolling) return;
        MaxBridge.hapticSelect();
        commit(i);
      };
      labels.appendChild(b);
    });
    box.appendChild(labels);

    /* --- Полоса --- */
    var track = el('div', 'lvl-track');
    track.setAttribute('role', 'slider');
    track.setAttribute('tabindex', '0');
    track.setAttribute('aria-label', 'Уровень давления');
    track.setAttribute('aria-orientation', 'horizontal');
    track.setAttribute('aria-valuemin', '1');
    track.setAttribute('aria-valuemax', String(count));

    var rail = el('i', 'lvl-rail');
    track.appendChild(rail);
    // Пунктир перед соревнованием рисуем ДО заливки: иначе он ложится
    // поверх неё, когда кружок доехал до золотой засечки.
    if (levels[count - 1] && levels[count - 1].cup) {
      var gapLine = el('i', 'lvl-gap');
      gapLine.style.left = lvlPos(levelPercent(count - 2, count));
      track.appendChild(gapLine);
    }
    var fill = el('i', 'lvl-fill');
    track.appendChild(fill);

    var notches = [];
    levels.forEach(function (lv, i) {
      var n = el('i', 'lvl-notch' + (lv.cup ? ' cup' : '') + (levelLocked(lv.id) ? ' locked' : ''));
      n.style.left = lvlPos(levelPercent(i, count));
      track.appendChild(n);
      notches.push(n);
    });

    var knob = el('span', 'lvl-knob');
    knob.appendChild(el('i', 'lvl-knob-dot'));
    track.appendChild(knob);

    // Подсказка над кружком: на телефоне подписи спрятаны, и без неё
    // во время перетаскивания непонятно, что выбрано прямо сейчас.
    var bubble = el('span', 'lvl-bubble');
    track.appendChild(bubble);
    box.appendChild(track);

    /* --- Описание выбранного уровня: всё то же, что было в плитке --- */
    var info = el('div', 'lvl-info');
    var head = el('div', 'lvl-head');
    var name = el('h3', 'lvl-name');
    head.appendChild(name);
    var cnt = el('span', 'diff-count');
    head.appendChild(cnt);
    var dots = el('span', 'diff-dots');
    for (var d = 0; d < count; d++) dots.appendChild(el('i', 'dot'));
    head.appendChild(dots);
    info.appendChild(head);

    var desc = el('div', 'lvl-desc');
    info.appendChild(desc);
    var lockNote = null;
    if (levels.some(function (x) { return levelLocked(x.id); })) {
      lockNote = el('div', 'lvl-lock');
      lockNote.appendChild(icon('lock'));
      lockNote.appendChild(el('span', null, '«Адская жизнь» и «Соревнование» закрыты. ' + lockText()));
      info.appendChild(lockNote);
    }

    var flag = el('div', 'diff-flag lvl-flag');
    var flagIcon = el('span', 'lvl-flag-ic');
    var flagText = el('span', null, '');
    flag.appendChild(flagIcon);
    flag.appendChild(flagText);
    info.appendChild(flag);

    var risk = el('div', 'diff-risk lvl-risk');
    risk.appendChild(el('span', 'dr-lab', 'Риск'));
    var meter = el('span', 'dr-meter');
    for (var m = 0; m < count; m++) meter.appendChild(el('i'));
    risk.appendChild(meter);
    var riskVal = el('span', 'dr-val');
    risk.appendChild(riskVal);
    info.appendChild(risk);
    box.appendChild(info);

    /* --- Отрисовка состояния без пересборки меню ---
       freeP — «сырое» положение кружка под пальцем. Пока его тащат,
       кружок стоит там, где палец, а подписи и описание уже показывают
       ближайшую ступень. Отпустили — freeP нет, и кружок доезжает до
       засечки сам, обычным переходом. */
    var shown = current;

    /**
     * Цвет полосы на произвольной точке пути.
     *
     * Между засечками цвет не переключается на середине, а держится за
     * текущей ступенью и перетекает в следующую, только когда кружок
     * подошёл к ней вплотную. Смешивание отдано CSS: скрипт лишь называет
     * два соседних цвета ступеней и долю между ними, поэтому переход
     * остаётся правильным в обеих темах.
     */
    function paintColor(p) {
      var i = 0;
      while (i < count - 2 && levelPercent(i + 1, count) <= p) i++;
      var a = levelPercent(i, count), b = levelPercent(i + 1, count);
      var u = b > a ? clamp((p - a) / (b - a), 0, 1) : 0;
      // Переход начинается на подходе к следующей засечке и там же кончается.
      var t = clamp((u - 0.45) / 0.5, 0, 1);
      t = t * t * (3 - 2 * t);
      // Окружения без setProperty (проверки без браузера) просто остаются
      // на цвете из таблицы стилей: сам выбор уровня от этого не зависит.
      if (!box.style || !box.style.setProperty) return;
      box.style.setProperty('--lvl-a', 'var(--lvl-c' + (i + 1) + ')');
      box.style.setProperty('--lvl-b', 'var(--lvl-c' + (i + 2) + ')');
      box.style.setProperty('--lvl',
        t <= 0.001 ? 'var(--lvl-a)'
        : t >= 0.999 ? 'var(--lvl-b)'
        : 'color-mix(in srgb, var(--lvl-b) ' + (t * 100).toFixed(1) + '%, var(--lvl-a))');
    }

    function paint(i, freeP) {
      shown = i;
      var lv = levels[i];
      var p = freeP == null ? levelPercent(i, count) : freeP;
      var at = lvlPos(p);
      knob.style.left = at;
      fill.style.width = at;
      bubble.style.left = at;
      paintColor(p);
      box.setAttribute('data-level', String(lv.id));
      box.classList.toggle('is-cup', !!lv.cup);
      track.setAttribute('aria-valuenow', String(i + 1));
      track.setAttribute('aria-valuetext', lv.title);

      name.textContent = lv.title;
      bubble.textContent = lv.title;
      cnt.textContent = String(scenariosFor(lv.id).length);
      desc.textContent = lv.sub;
      riskVal.textContent = lv.risk || '—';

      var lbs = labels.children;
      for (var k = 0; k < lbs.length; k++) lbs[k].classList.toggle('on', k === i);
      for (var n = 0; n < notches.length; n++) notches[n].classList.toggle('done', n <= i);
      for (var q = 0; q < dots.children.length; q++) {
        dots.children[q].classList.toggle('on', q <= i);
      }
      for (var r = 0; r < meter.children.length; r++) {
        meter.children[r].classList.toggle('on', r <= i);
      }

      var warn = lv.cup
        ? 'Один сценарий на всех, случайности одинаковые — результат идёт в таблицу'
        : lv.id >= 4 ? 'Без подсказок, бюджет в минусе с первого месяца'
        : lv.id === 3 ? 'Без подсказок: цена решения видна, остаток считаете сами'
        : '';
      flag.classList.toggle('hidden', !warn);
      flag.classList.toggle('cup', !!lv.cup);
      flagText.textContent = warn;
      flagIcon.innerHTML = '';
      if (warn) flagIcon.appendChild(icon(lv.cup ? 'flag' : 'alert'));
    }

    /** Отступ полосы от краёв — единственное место, где он читается из CSS. */
    function padPx() {
      var raw = getComputedStyle(track).getPropertyValue('--lvl-pad');
      var v = parseFloat(raw);
      return v > 0 ? v : 22;
    }

    /**
     * Подписи над полосой.
     *
     * Раньше крайние две выравнивались правилами :first-child/:last-child
     * и уезжали от своих засечек. Теперь каждая центрируется по точке и
     * только упирается в край, если иначе вылезла бы за полосу.
     */
    function layoutLabels() {
      var w = labels.clientWidth;
      if (!w) return;
      var pad = padPx();
      var span = Math.max(0, w - pad * 2);
      for (var i = 0; i < labels.children.length; i++) {
        var lb = labels.children[i];
        var center = pad + levelPercent(i, count) * span;
        var lw = lb.offsetWidth;
        lb.style.left = clamp(center - lw / 2, 0, Math.max(0, w - lw)).toFixed(1) + 'px';
      }
    }

    /**
     * Назначить уровень по-настоящему.
     *
     * Сам ползунок при этом никуда не девается — меняется только список
     * сценариев под ним. Короткая задержка нужна не экрану, а пальцам:
     * пока игрок перебирает уровни стрелками или тащит кружок мимо
     * нескольких засечек, пятнадцать карточек не перестраиваются на
     * каждое промежуточное значение.
     */
    var commitTimer = 0;

    function currentIndex() {
      var c = 0;
      levels.forEach(function (x, k) { if (x.id === G.level) c = k; });
      return c;
    }
    function maxOpenIndex() {
      var m = 0;
      levels.forEach(function (x, k) { if (!levelLocked(x.id)) m = k; });
      return m;
    }
    var lockTimer = 0;
    function showLockHint() {
      if (!lockNote) return;
      if (!lockNote.classList.contains('on')) MaxBridge.haptic('rigid');
      lockNote.classList.add('on');
      clearTimeout(lockTimer);
      lockTimer = setTimeout(function () { lockNote.classList.remove('on'); }, 4200);
    }

    function commit(i) {
      if (G.rolling) return;
      if (levelLocked(levels[i].id)) {
        // Закрытый уровень не выбирается даже на миг: кружок остаётся на
        // текущем, а под ползунком появляется объяснение. Раньше ползунок
        // успевал показать «Адскую жизнь», и «Играть» запускало «Начало».
        clearTimeout(commitTimer); commitTimer = 0;
        paint(currentIndex());
        showLockHint();
        return;
      }
      paint(i);
      if (levels[i].id === G.level) { clearTimeout(commitTimer); commitTimer = 0; return; }
      clearTimeout(commitTimer);
      commitTimer = setTimeout(function () {
        commitTimer = 0;
        // За это время игрок мог уйти с экрана — тогда менять нечего.
        // Сравнение с false, а не «!»: в окружениях без isConnected
        // свойства просто нет, и проверка не должна отменять выбор молча.
        if (box.isConnected === false || G.screen !== 'menu') return;
        setLevel(levels[i].id);
        // Меняется только список сценариев — экран остаётся на месте.
        refreshScenarios();
      }, reducedMotion() ? 0 : 90);
    }

    /* --- Перетаскивание ---
       Кружок идёт ровно за пальцем, а не прыгает по засечкам: между ними
       он стоит там, где его держат, и только рядом с засечкой мягко к ней
       притягивается. Ступень при этом уже выбрана — ближайшая. */

    /* Границы полосы, снятые в момент нажатия. Во время перетаскивания
       карточка дрожит, и мерить её заново означало бы считать положение
       пальца относительно движущейся мишени: кружок дёргался бы вместе с
       ней. Раскладка за время одного жеста не меняется, поэтому снимок
       остаётся верным до конца жеста. */
    var dragRect = null;

    /** Точка полосы под курсором, в долях от 0 до 1. */
    function pFromX(clientX) {
      var b = dragRect || track.getBoundingClientRect();
      var pad = padPx();
      var span = b.width - pad * 2;
      if (span <= 0) return 0;
      return clamp((clientX - b.left - pad) / span, 0, 1);
    }

    function nearestIndex(p) {
      var best = 0, bestD = Infinity;
      for (var i = 0; i < count; i++) {
        var d = Math.abs(levelPercent(i, count) - p);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    }

    /**
     * Мягкий магнит.
     *
     * Жёсткое прилипание превращает движение в серию прыжков, полное его
     * отсутствие — оставляет кружок висеть между засечками. Здесь притяжение
     * появляется только вплотную к точке и тем сильнее, чем ближе кружок.
     */
    function magnet(p) {
      var np = levelPercent(nearestIndex(p), count);
      var d = np - p;
      var r = 0.05;
      if (Math.abs(d) >= r) return p;
      return p + d * (1 - Math.abs(d) / r) * 0.6;
    }

    var dragging = false;   // палец на полосе
    var moved = false;      // и он уже поехал
    var grabDelta = 0;      // насколько центр кружка смещён от точки захвата
    var pointerId = null;
    var frame = 0;
    var lastX = 0;

    function apply() {
      frame = 0;
      var p = clamp(pFromX(lastX) + grabDelta, 0, 1);
      var i = nearestIndex(p);
      // Дальше последнего открытого уровня кружок не едет
      var top = maxOpenIndex();
      if (i > top) { i = top; p = Math.min(p, levelPercent(top, count)); showLockHint(); }
      var changed = i !== shown;
      paint(i, magnet(p));
      if (changed) MaxBridge.hapticSelect();
    }

    function onMove(e) {
      if (!dragging) return;
      var x = e.clientX != null ? e.clientX
        : (e.touches && e.touches[0] ? e.touches[0].clientX : null);
      if (x == null) return;
      lastX = x;
      if (!moved) {
        moved = true;
        document.documentElement.classList.add('lvl-grabbing');
      }
      // Больше одного пересчёта на кадр не нужно: pointermove приходит чаще,
      // чем экран успевает перерисоваться.
      if (window.requestAnimationFrame) {
        if (!frame) frame = requestAnimationFrame(apply);
      } else apply();
    }

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      moved = false;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      dragRect = null;
      box.classList.remove('dragging');
      document.documentElement.classList.remove('lvl-grabbing');
      track.removeEventListener('pointermove', onMove);
      track.removeEventListener('pointerup', endDrag);
      track.removeEventListener('pointercancel', endDrag);
      document.removeEventListener('pointerup', endDrag);
      document.removeEventListener('pointercancel', endDrag);
      if (pointerId != null && track.releasePointerCapture) {
        try { track.releasePointerCapture(pointerId); } catch (err) {}
      }
      pointerId = null;
      // .dragging снят — переход вернулся, и кружок сам доезжает до засечки.
      commit(shown);
    }

    track.addEventListener('pointerdown', function (e) {
      if (G.rolling) return;
      if (e.button != null && e.button > 0) return;

      dragging = true;
      moved = false;
      lastX = e.clientX;
      pointerId = e.pointerId != null ? e.pointerId : null;
      track.focus();
      /* Пока карточка «в руке», её анимации выключены (.dragging). Когда
         класс снимали, браузер заново запускал анимацию появления меню —
         с нулевой прозрачности, и карточка на миг пропадала. Отметка
         «settled» выключает появление навсегда: оно уже отыграло. */
      box.classList.add('settled');

      var b = track.getBoundingClientRect();
      dragRect = { left: b.left, width: b.width };
      // Дрожь начинается вместе с жестом, а не с первым движением: карточка
      // отзывается на само прикосновение.
      box.classList.add('dragging');
      var pad = padPx();
      var span = b.width - pad * 2;
      var knobX = b.left + pad + levelPercent(shown, count) * span;
      var p = pFromX(e.clientX);

      if (Math.abs(e.clientX - knobX) <= 26) {
        // Взяли за сам кружок: запоминаем смещение, чтобы он не прыгнул
        // центром под курсор в первый же миг.
        grabDelta = levelPercent(shown, count) - p;
      } else {
        // Щелчок мимо кружка — он плавно переезжает на ближайшую засечку
        // (переход ещё не отключён), и дальше его можно тащить.
        grabDelta = 0;
        var i = nearestIndex(p);
        // Закрытый уровень не показываем даже на миг: раньше кружок прыгал
        // на «Адскую жизнь» и возвращался только после отпускания.
        var topOpen = maxOpenIndex();
        if (i > topOpen) { i = topOpen; showLockHint(); }
        if (i !== shown) { paint(i); MaxBridge.hapticSelect(); }
      }

      // Захват указателя: палец может уехать за пределы полосы и даже окна —
      // события всё равно придут сюда, и кружок не «отцепится» на полпути.
      if (pointerId != null && track.setPointerCapture) {
        try { track.setPointerCapture(pointerId); } catch (err) {}
      }
      track.addEventListener('pointermove', onMove);
      track.addEventListener('pointerup', endDrag);
      track.addEventListener('pointercancel', endDrag);
      document.addEventListener('pointerup', endDrag);
      document.addEventListener('pointercancel', endDrag);
      e.preventDefault();
    });

    track.addEventListener('keydown', function (e) {
      if (G.rolling) return;
      var i = shown;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') i = Math.max(0, i - 1);
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') i = Math.min(count - 1, i + 1);
      else if (e.key === 'PageDown') i = Math.max(0, i - 2);
      else if (e.key === 'PageUp') i = Math.min(count - 1, i + 2);
      else if (e.key === 'Home') i = 0;
      else if (e.key === 'End') i = count - 1;
      else return;
      e.preventDefault();
      if (i > maxOpenIndex()) { showLockHint(); i = maxOpenIndex(); }
      if (i === shown) return;
      MaxBridge.hapticSelect();
      commit(i);
    });

    /* Ширина полосы меняется — подписи пересчитываются. Слушатель снимает
       себя сам, когда меню пересобрано и этот ползунок уже не на экране. */
    function onResize() {
      if (box.isConnected === false) { window.removeEventListener('resize', onResize); return; }
      layoutLabels();
    }
    window.addEventListener('resize', onResize);

    paint(current);
    // Ширину подписей можно измерить только после того, как они попали
    // в документ, — отсюда отложенная раскладка.
    if (window.requestAnimationFrame) requestAnimationFrame(layoutLabels);
    else setTimeout(layoutLabels, 0);
    // Шрифт мог догрузиться позже: подписи стали шире, и последняя
    // («Соревнование») вылезала за край карточки. Пересчитываем.
    feature(function () { document.fonts.ready.then(function () { if (box.isConnected !== false) layoutLabels(); }); });
    return box;
  }

  /** Сценарии уровня по возрастанию тяжести: от самого мягкого к самому злому. */
  function scenariosFor(level) {
    return C.scenarios
      .filter(function (x) { return x.level === level; })
      .sort(function (a, b) { return (a.hard || 0) - (b.hard || 0); });
  }

  /*
   *  ЗАМОК СЛОЖНЫХ УРОВНЕЙ
   *
   *  Новичок не должен сразу попадать в «Адскую жизнь» или соревнование:
   *  там безопасных ходов нет, и без базовых привычек партия превращается
   *  в череду проигрышей. Поэтому сначала — две проверочные партии на
   *  уровнях 1–3, в которых выполнены все условия сценария. Это и есть
   *  проверка знаний: условия сценария требуют резерва, отсутствия
   *  просрочек, качества жизни и сил, а не просто денег.
   */
  var UNLOCK_RUNS = 2;
  var UNLOCK_FROM = 4;
  function passedRuns() {
    return (Store.data.runs || []).filter(function (r) {
      return (r.level || 1) < UNLOCK_FROM && r.goal === true;
    }).length;
  }
  function levelLocked(id) {
    return id >= UNLOCK_FROM && passedRuns() < UNLOCK_RUNS;
  }
  function lockText() {
    var left = Math.max(0, UNLOCK_RUNS - passedRuns());
    return 'Откроется после ' + UNLOCK_RUNS + ' проверочных партий на уровнях «Начало»–«Испытание», ' +
      'где выполнены все условия сценария. Осталось: ' + left + '.';
  }

  function setLevel(id) {
    if (levelLocked(id)) id = 1;
    G.level = id;
    G.picked = null;
    Store.data.level = id;
    Store.save();
  }

  /** Сценарии, которые прямо сейчас лежат на экране (с учётом фильтра). */
  function visibleScenarios() {
    var list = scenariosFor(G.level);
    if (G.filter === 'all') return list;
    var played = {};
    Store.data.runs.forEach(function (r) { played[r.scenarioId] = true; });
    var out = list.filter(function (x) {
      return G.filter === 'done' ? played[x.id] : !played[x.id];
    });
    return out.length ? out : list;
  }

  /** Перекрашивает карточки под текущий выбор, не пересобирая экран. */
  function paintPicked() {
    var list = visibleScenarios();
    var cards = document.querySelectorAll('.scenario-card');
    for (var i = 0; i < cards.length; i++) {
      var on = list[i] === G.picked;
      cards[i].classList.toggle('on', on);
      cards[i].setAttribute('aria-selected', on ? 'true' : 'false');
      var lab = cards[i].querySelector('.sc-go-text');
      if (lab) lab.textContent = on ? 'Играть' : 'Выбрать';
    }
    var nameNode = document.getElementById('cta-name');
    if (nameNode) nameNode.textContent = G.picked ? G.picked.title : '—';
    if (G.paintHero) G.paintHero();
  }

  /* Выбор — это только выбор. Экран при нём не двигается вовсе:
     карточка под курсором должна остаться под курсором, иначе второй
     клик («Играть») попадает уже в другую карточку. Прокрутка здесь
     осталась ровно в одном месте — в жеребьёвке, где игрок сам не знает,
     куда смотреть. */
  function selectScenario(sc) {
    G.picked = sc;
    paintPicked();
  }

  /**
   * Жеребьёвка.
   *
   * Кубик бросается ТОЛЬКО среди сценариев выбранного уровня: уровень
   * давления игрок выбирает сам, это решение про сложность, а не про сюжет.
   *
   * Раньше подсветка бегала по карточкам прямо в списке, а экран ехал
   * следом. На телефоне список свёрнут до четырёх карточек — и в пяти
   * бросках из восьми выпадал сценарий из свёрнутой части: подсветка
   * уходила в невидимое, и что выпало, было не понять.
   *
   * Теперь бросок — отдельное окно с барабаном: названия сценариев едут
   * под стеклянной линзой, замедляются и защёлкиваются на выпавшем.
   * Ниже раскрывается карточка выпавшего сценария и две кнопки:
   * «Играть» и «Ещё раз». Закрыли окно — сценарий выбран в списке,
   * его карточка развёрнута и выведена на середину экрана.
   */
  var ROLL_ROW = 58;

  function rollRandom() {
    if (G.rolling) return;
    var list = visibleScenarios();
    if (!list.length) return;
    MaxBridge.haptic('medium');
    G.rolling = true;
    setCtaBusy(true);

    var level = C.levels.filter(function (l) { return l.id === G.level; })[0];
    var wrap = el('div', 'modal-wrap roll-wrap');
    var card = el('div', 'roll-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', 'Случайный сценарий');

    var head = el('div', 'roll-head');
    var kick = el('div', 'modal-kicker');
    kick.appendChild(icon('dice'));
    kick.appendChild(el('span', null, 'случайный сценарий' + (level ? ' · ' + level.title : '')));
    head.appendChild(kick);
    var x = el('button', 'roll-x');
    x.setAttribute('aria-label', 'Закрыть');
    x.appendChild(icon('close'));
    head.appendChild(x);
    card.appendChild(head);

    /* Барабан: список повторён несколько раз, чтобы ему было куда ехать */
    var win = el('div', 'roll-window');
    var strip = el('div', 'roll-strip');
    var REPEAT = 7;
    for (var r = 0; r < REPEAT; r++) {
      list.forEach(function (sc, i) {
        var row = el('div', 'roll-item');
        row.appendChild(el('span', 'ri-num', String(i + 1).padStart(2, '0')));
        row.appendChild(el('span', 'ri-title', sc.title));
        row.appendChild(buildStars(sc));
        strip.appendChild(row);
      });
    }
    win.appendChild(strip);
    win.appendChild(el('i', 'roll-lens'));
    card.appendChild(win);

    var result = el('div', 'roll-result');
    card.appendChild(result);

    var acts = el('div', 'roll-actions');
    var again = el('button', 'ghost-btn roll-again');
    again.appendChild(icon('dice'));
    again.appendChild(el('span', null, 'Ещё раз'));
    var play = el('button', 'primary-btn roll-play');
    play.appendChild(el('span', null, 'Играть'));
    play.appendChild(icon('arrow'));
    acts.appendChild(again);
    acts.appendChild(play);
    card.appendChild(acts);

    wrap.appendChild(card);
    document.body.appendChild(wrap);
    lockScroll(true);
    requestAnimationFrame(function () { wrap.classList.add('in'); });

    var n = list.length;
    var pos = Math.max(0, list.indexOf(G.picked));   // строка под линзой
    var target = null;
    var spinning = false;
    var anim = null;

    function offsetFor(index) {
      // Линза — по центру окна высотой в три строки
      return -(index * ROLL_ROW) + ROLL_ROW;
    }
    function place(index) {
      strip.style.transform = 'translate3d(0,' + offsetFor(index) + 'px,0)';
    }
    place(pos);

    function paintResult(sc) {
      result.innerHTML = '';
      result.appendChild(el('div', 'rr-tag', sc.tagline));
      var meta = el('div', 'rr-meta');
      meta.appendChild(metaChip('clock', sc.months + ' мес'));
      var best = Store.data.best[sc.id];
      meta.appendChild(metaChip(best != null ? 'flag' : 'spark',
        best != null ? 'рекорд ' + fmtShort(best) : 'ещё не играли'));
      result.appendChild(meta);
      var goal = el('div', 'rr-goal');
      goal.appendChild(icon('flag'));
      goal.appendChild(el('span', null, sc.goalText));
      result.appendChild(goal);
    }

    function spin() {
      if (spinning) return;
      spinning = true;
      card.classList.remove('done');
      card.classList.add('spinning');
      again.disabled = true;
      play.disabled = true;
      var cur = list[pos % n];
      var pool = list.filter(function (sc) { return sc !== cur; });
      if (!pool.length) pool = list;
      target = pool[Math.floor(Math.random() * pool.length)];
      var finalIdx = list.indexOf(target);
      // От текущей строки — минимум три полных круга вниз по списку
      var startRow = pos % n;
      var endRow = (REPEAT - 2) * n + finalIdx;
      if (endRow - startRow < 3 * n) endRow += n;
      if (endRow >= REPEAT * n) endRow -= n;
      place(startRow);

      if (reducedMotion() || !strip.animate) {
        pos = endRow; place(pos); land(); return;
      }
      var from = offsetFor(startRow), to = offsetFor(endRow);
      anim = strip.animate(
        [{ transform: 'translate3d(0,' + from + 'px,0)' }, { transform: 'translate3d(0,' + to + 'px,0)' }],
        { duration: 2300 + Math.min(900, n * 30), easing: 'cubic-bezier(.12,.66,.14,1)', fill: 'forwards' });

      // Щелчки барабана: тактильный отклик на каждой строке под линзой
      var lastRow = startRow, lastBuzz = 0;
      (function watch() {
        if (!spinning) return;
        var m = new DOMMatrixReadOnly(getComputedStyle(strip).transform);
        var row = Math.round((ROLL_ROW - m.m42) / ROLL_ROW);
        if (row !== lastRow) {
          lastRow = row;
          var now = Date.now();
          if (now - lastBuzz > 45) { MaxBridge.hapticSelect(); lastBuzz = now; }
        }
        requestAnimationFrame(watch);
      })();

      anim.onfinish = function () { pos = endRow; place(pos); anim.cancel(); anim = null; land(); };
    }

    function land() {
      spinning = false;
      var rows = strip.children;
      for (var i = 0; i < rows.length; i++) rows[i].classList.toggle('hit', i === pos);
      card.classList.remove('spinning');
      card.classList.add('done');
      paintResult(target);
      again.disabled = false;
      play.disabled = false;
      MaxBridge.hapticNotify('success');
      selectScenario(target);
      play.focus({ preventScroll: true });
    }

    function close(thenPlay) {
      if (anim) { anim.cancel(); anim = null; }
      spinning = false;
      wrap.classList.remove('in');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () { wrap.remove(); lockScroll(false); }, 240);
      G.rolling = false;
      setCtaBusy(false);
      if (!target) { paintPicked(); return; }
      selectScenario(target);
      if (thenPlay) { startScenario(target); return; }
      revealPicked();
    }
    function onKey(e) { if (e.key === 'Escape') close(false); }

    again.onclick = function () { MaxBridge.haptic('medium'); spin(); };
    play.onclick = function () { MaxBridge.haptic('medium'); close(true); };
    x.onclick = function () { close(false); };
    wrap.onclick = function (e) { if (e.target === wrap && !spinning) close(false); };
    sheetDrag(wrap, card, function () { return !spinning; }, function () { close(false); });
    document.addEventListener('keydown', onKey);

    // Окно сначала появляется, потом барабан трогается — иначе первые
    // строки проезжают ещё до того, как окно стало видно.
    setTimeout(spin, reducedMotion() ? 0 : 260);
  }

  /** Выпавшая карточка: развернуть, если свёрнута, и вывести на середину. */
  function revealPicked() {
    var list = visibleScenarios();
    var cards = document.querySelectorAll('.scenario-card');
    var card = cards[list.indexOf(G.picked)];
    if (!card) return;
    if (card.classList.contains('sc-folded')) {
      // Свёрнутая часть списка: пересобираем блок — выбранный сценарий
      // в нём всегда развёрнут, а счётчик «Ещё N» становится честным.
      refreshScenarios();
      card = document.querySelectorAll('.scenario-card')[list.indexOf(G.picked)];
      if (!card) return;
    }
    flashPicked(card);
  }

  /** Короткая вспышка на выпавшей карточке плюс подводка к ней. */
  function flashPicked(card) {
    if (!card) return;
    card.classList.add('landed');
    setTimeout(function () { card.classList.remove('landed'); }, 700);
    // Выпавший сценарий выводим в середину экрана: искать его глазами
    // по списку из пятнадцати карточек — не то, ради чего бросают кубик.
    var box = card.getBoundingClientRect();
    var top = stickyTop();
    smoothScrollTo(window.scrollY + box.top -
      (top + (window.innerHeight - 120 - top - box.height) / 2));
  }

  /** Пока крутится барабан, начинать партию нечем: выбора ещё нет. */
  function setCtaBusy(busy) {
    var start = document.getElementById('cta-start');
    var dice = document.getElementById('cta-dice');
    if (start) start.disabled = !!busy;
    if (dice) dice.classList.toggle('rolling', !!busy);
    var heroGo = document.getElementById('hf-go');
    var heroDice = document.getElementById('bc-dice');
    if (heroGo) heroGo.disabled = !!busy;
    if (heroDice) heroDice.classList.toggle('rolling', !!busy);
    var name = document.getElementById('cta-name');
    if (name && busy) name.textContent = 'бросаем кубик…';
    if (name && name.classList) name.classList.toggle('busy', !!busy);
  }

  /* Виды событий: подпись над заголовком карточки решения. */

  var KIND_LABELS = {
    temptation: 'соблазн', shock: 'неожиданность', offer: 'предложение',
    // Мошенничество подписано как обычное предложение: распознать развод
    // игрок должен сам, по тексту, а не по ярлыку «осторожно».
    scam: 'предложение', opportunity: 'возможность', quiet: 'мелочь', social: 'люди'
  };

  /** Как называется вид события на карточке. */
  function kindName(ev) {
    if (ev.id && String(ev.id).indexOf('random-') === 0) return 'случайность';
    return KIND_LABELS[ev.kind] || 'событие';
  }

  /** Вступление на главном экране: что это за игра и как устроена партия. */
  function buildHeroIntro() {
    var box = el('div', 'hero-intro');
    box.appendChild(el('div', 'hero-kicker', 'Финансовый симулятор'));
    box.appendChild(el('h1', 'hero-title', 'Пять лет спустя'));
    box.appendChild(el('p', 'hero-sub',
      'Пять лет жизни за одну партию. Каждое решение кажется разумным — ' +
      'счёт приходит позже, и он всегда подробный.'));

    // Цифры вместо трёх одинаковых чипов: сразу видно, сколько тут игры
    var stats = el('div', 'hero-stats');
    stats.appendChild(heroStat(String(C.scenarios.length), 'сценариев'));
    stats.appendChild(heroStat(String(C.levels.length), 'уровня давления'));
    stats.appendChild(heroStat('60', 'месяцев в партии'));
    box.appendChild(stats);

    /* Как устроена партия — три шага вместо «Показа игры»: новичку
       важнее понять, что его ждёт, чем смотреть чужие ходы. */
    box.appendChild(heroSteps());
    return box;
  }

  function heroSteps() {
    var steps = el('ol', 'hero-steps');
    [
      ['Выберите жизнь', 'Сценарий задаёт зарплату, расходы и цель.'],
      ['60 месяцев решений', 'Каждый выбор меняет деньги, спокойствие и силы.'],
      ['Разбор партии', 'Видно, что было бы при другом ответе.']
    ].forEach(function (d, i) {
      var li = el('li', 'hs-step');
      // Номер шага — кружок на линии; порядок и так задаёт список <ol>
      var n = el('span', 'hs-n', String(i + 1));
      n.setAttribute('aria-hidden', 'true');
      li.appendChild(n);
      var tx = el('span', 'hs-tx');
      tx.appendChild(el('b', null, d[0]));
      tx.appendChild(el('span', null, d[1]));
      li.appendChild(tx);
      steps.appendChild(li);
    });
    return steps;
  }

  /** Карточка «Продолжить партию» на главном экране. */
  function buildResumeCard(rec) {
    var sc = rec.scenario;
    var box = el('section', 'resume-card');
    var frac = clamp((rec.month + 1) / (sc.months || 60), 0, 1);

    var svgNs = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 52 52');
    svg.setAttribute('class', 'rc-ring');
    svg.setAttribute('aria-hidden', 'true');
    var len = 2 * Math.PI * 22;
    [['rc-bg', 1], ['rc-fg', frac]].forEach(function (c) {
      var ci = document.createElementNS(svgNs, 'circle');
      ci.setAttribute('cx', '26'); ci.setAttribute('cy', '26'); ci.setAttribute('r', '22');
      ci.setAttribute('class', c[0]);
      ci.setAttribute('stroke-dasharray', len.toFixed(1));
      ci.setAttribute('stroke-dashoffset', (len * (1 - c[1])).toFixed(1));
      svg.appendChild(ci);
    });
    var ringBox = el('div', 'rc-ring-box');
    ringBox.appendChild(svg);
    ringBox.appendChild(el('span', 'rc-month', String(rec.month + 1)));
    box.appendChild(ringBox);

    var tx = el('div', 'rc-tx');
    tx.appendChild(el('div', 'rc-kicker', 'Незаконченная партия'));
    tx.appendChild(el('div', 'rc-title', sc.title));
    tx.appendChild(el('div', 'rc-sub', 'Месяц ' + (rec.month + 1) + ' из ' + sc.months +
      (rec.cash != null ? ' · на руках ' + fmt(rec.cash) : '')));
    box.appendChild(tx);

    var acts = el('div', 'rc-actions');
    var go = el('button', 'primary-btn rc-go');
    go.appendChild(el('span', null, 'Продолжить'));
    go.appendChild(icon('arrow'));
    go.onclick = function () { MaxBridge.haptic('medium'); resumeGame(rec); };
    var drop = el('button', 'rc-drop');
    drop.setAttribute('aria-label', 'Бросить партию');
    drop.setAttribute('title', 'Бросить партию');
    drop.appendChild(icon('close'));
    drop.onclick = function () {
      MaxBridge.haptic('light');
      confirmSheet({
        icon: 'trash', danger: true, kicker: 'незаконченная партия',
        title: 'Бросить «' + sc.title + '»?',
        text: 'Партия остановлена на месяце ' + (rec.month + 1) + '. Если бросить, продолжить её уже не получится.',
        ok: 'Бросить партию', cancel: 'Оставить',
        onOk: function () { Current.clear(); renderMenu(true); }
      });
    };
    acts.appendChild(go);
    acts.appendChild(drop);
    box.appendChild(acts);
    return box;
  }

  /** Правая часть главного экрана: прогресс игрока и следующий шаг. */
  function buildHeroProgress() {
    var wrap = el('div', 'hero-visual hero-progress');
    var passed = Math.min(UNLOCK_RUNS, passedRuns());
    var total = Object.keys(C.concepts).length;
    var opened = Store.data.concepts.length;
    var runs = Store.data.runs.length;
    var best = Store.data.runs.reduce(function (a, r) { return Math.max(a, r.score || 0); }, 0);

    wrap.appendChild(el('div', 'hp-kicker', runs ? 'Ваш прогресс' : 'С чего начать'));
    var ring = el('div', 'hp-ring-row');
    var frac = passed / UNLOCK_RUNS;
    var svgNs = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 64 64');
    svg.setAttribute('class', 'hp-ring');
    svg.setAttribute('aria-hidden', 'true');
    var len = 2 * Math.PI * 26;
    [['hp-bg', 1], ['hp-fg', frac]].forEach(function (c) {
      var ci = document.createElementNS(svgNs, 'circle');
      ci.setAttribute('cx', '32'); ci.setAttribute('cy', '32'); ci.setAttribute('r', '26');
      ci.setAttribute('class', c[0]);
      ci.setAttribute('stroke-dasharray', len.toFixed(1));
      ci.setAttribute('stroke-dashoffset', (len * (1 - c[1])).toFixed(1));
      svg.appendChild(ci);
    });
    ring.appendChild(svg);
    var rt = el('div', 'hp-ring-tx');
    rt.appendChild(el('b', null, passed >= UNLOCK_RUNS ? 'Все уровни открыты' : 'Проверочные партии ' + passed + ' из ' + UNLOCK_RUNS));
    rt.appendChild(el('span', null, passed >= UNLOCK_RUNS
      ? '«Адская жизнь» и соревнование доступны'
      : 'Выполните условия сценария на уровнях 1–3, чтобы открыть «Адскую жизнь» и соревнование'));
    ring.appendChild(rt);
    wrap.appendChild(ring);

    var figs = el('div', 'hp-figs');
    figs.appendChild(poFig(String(runs), plural(runs, 'партия', 'партии', 'партий')));
    figs.appendChild(poFig(best ? String(best) : '—', 'лучший балл'));
    figs.appendChild(poFig(opened + '/' + total, 'карточек знаний'));
    wrap.appendChild(figs);

    return wrap;
  }

  /*
   *  КАРТОЧКА СЦЕНАРИЯ НА ГЛАВНОМ ЭКРАНЕ
   *
   *  Раньше первым экраном было вступление, а выбор и кнопка «Играть»
   *  уезжали ниже: на телефоне игрок видел текст про игру и не понимал,
   *  куда нажать. Теперь первым стоит сам выбранный сценарий — название,
   *  цель, длительность — и кнопка «Играть». Стрелки (и свайп) листают
   *  сценарии текущего уровня, плашка уровня ведёт к выбору уровня.
   *  Карточка не пересобирается при выборе: меняются только тексты,
   *  иначе за кнопкой «Играть» не уследил бы наблюдатель нижней плашки.
   */
  function buildHeroMain() {
    var sec = el('section', 'hero3');
    var bc = el('div', 'bc');
    bc.id = 'hero-bc';

    var top = el('div', 'bc-top');
    var lvw = el('div', 'bc-lvw');
    var lvb = el('button', 'bc-lv');
    lvb.type = 'button';
    lvb.setAttribute('aria-haspopup', 'true');
    lvb.setAttribute('aria-expanded', 'false');
    var lvName = el('span');
    lvb.appendChild(lvName);
    var chev = icon('arrow');
    chev.classList.add('bc-chev');
    lvb.appendChild(chev);
    lvw.appendChild(lvb);
    var pop = buildLevelPop(lvw, lvb);
    lvw.appendChild(pop.node);
    top.appendChild(lvw);
    var cnt = el('span', 'bc-cnt');
    top.appendChild(cnt);
    bc.appendChild(top);

    var title = el('div', 'bc-title');
    title.id = 'bc-title';
    bc.appendChild(title);
    var tag = el('p', 'bc-tag');
    bc.appendChild(tag);
    var goal = el('div', 'bc-goal');
    goal.appendChild(icon('flag'));
    var goalTx = el('span');
    goal.appendChild(goalTx);
    bc.appendChild(goal);
    var chips = el('div', 'bc-chips');
    bc.appendChild(chips);
    // На компьютере карточка вровень с правой колонкой — в свободном месте
    // стартовые цифры сценария (на телефоне скрыты)
    var figs = el('div', 'bc-figs');
    var FIGS = [['Доход в месяц', 'income'], ['Обязательные траты', 'mandatory'], ['На счёте в начале', 'cash']];
    var figVals = FIGS.map(function (f) {
      var box = el('div', 'bc-fig');
      var v = el('b');
      box.appendChild(v);
      box.appendChild(el('span', null, f[0]));
      figs.appendChild(box);
      return v;
    });
    bc.appendChild(figs);

    var nav = el('div', 'bc-nav');
    var prev = el('button', 'bc-arr');
    prev.type = 'button';
    prev.setAttribute('aria-label', 'Предыдущий сценарий');
    prev.appendChild(icon('back'));
    // Сложность сценария внутри уровня — те же звёзды, что в списке
    var stars = el('div', 'bc-stars');
    stars.setAttribute('role', 'img');
    var starRow = el('span', 'bc-star-row');
    for (var si = 0; si < 5; si++) {
      var st = el('i', 'bc-star');
      st.innerHTML = STAR_SVG;
      st.style.transitionDelay = (si * 40) + 'ms';
      starRow.appendChild(st);
    }
    stars.appendChild(starRow);
    var starWord = el('span', 'bc-star-word');
    stars.appendChild(starWord);
    var next = el('button', 'bc-arr');
    next.type = 'button';
    next.setAttribute('aria-label', 'Следующий сценарий');
    next.appendChild(icon('arrow'));
    nav.appendChild(prev);
    nav.appendChild(stars);
    nav.appendChild(next);
    bc.appendChild(nav);

    var acts = el('div', 'bc-acts');
    var dice = el('button', 'ghost-btn bc-dice');
    dice.id = 'bc-dice';
    dice.type = 'button';
    dice.setAttribute('aria-label', 'Случайный сценарий');
    dice.appendChild(icon('dice'));
    dice.onclick = function () { rollRandom(); };
    var go = el('button', 'primary-btn bc-go');
    go.id = 'hf-go';
    go.type = 'button';
    go.appendChild(el('span', null, 'Играть'));
    go.appendChild(icon('arrow'));
    go.onclick = function () {
      if (G.rolling || !G.picked) return;
      MaxBridge.haptic('medium');
      startScenario(G.picked);
    };
    acts.appendChild(dice);
    acts.appendChild(go);
    bc.appendChild(acts);

    function step(dir) {
      if (G.rolling) return;
      var list = visibleScenarios();
      if (list.length < 2) return;
      var i = list.indexOf(G.picked);
      MaxBridge.hapticSelect();
      selectScenario(list[(i + dir + list.length) % list.length]);
    }
    prev.onclick = function () { step(-1); };
    next.onclick = function () { step(1); };

    // Свайп по карточке — то же, что стрелки
    var sx = null, sy = 0;
    bc.addEventListener('touchstart', function (e) {
      var t = e.touches && e.touches[0];
      sx = t ? t.clientX : null; sy = t ? t.clientY : 0;
    }, { passive: true });
    bc.addEventListener('touchend', function (e) {
      var t = e.changedTouches && e.changedTouches[0];
      if (sx == null || !t) return;
      var dx = t.clientX - sx, dy = t.clientY - sy;
      sx = null;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
    }, { passive: true });

    function paint() {
      var sc = G.picked;
      var list = visibleScenarios();
      var lv = C.levels.filter(function (l) { return l.id === G.level; })[0];
      bc.setAttribute('data-level', String(G.level));
      var about = document.querySelector('.h3-about');
      if (about) about.setAttribute('data-level', String(G.level));
      lvName.textContent = lv ? lv.title : '';
      lvb.setAttribute('aria-label', 'Уровень давления: ' + (lv ? lv.title : '') + '. Сменить уровень');
      var i = list.indexOf(sc);
      cnt.textContent = sc && i > -1 ? 'сценарий ' + (i + 1) + ' из ' + list.length : '';
      title.textContent = sc ? sc.title : 'Выберите сценарий';
      tag.textContent = sc ? (sc.tagline || '') : '';
      goalTx.textContent = sc ? 'Цель: ' + lowerFirst(sc.goalText || '') : '';
      goal.style.display = sc && sc.goalText ? '' : 'none';
      chips.innerHTML = '';
      if (sc) {
        chips.appendChild(metaChip('clock', (sc.months || 60) + ' месяцев'));
        var count = (sc.fixed || []).length + (sc.slots || []).length;
        chips.appendChild(metaChip('layers', '~' + count + ' ' + plural(count, 'решение', 'решения', 'решений')));
        var played = Store.data.runs.filter(function (r) { return r.scenarioId === sc.id; }).length;
        if (played) chips.appendChild(metaChip('refresh', played + ' ' + plural(played, 'партия', 'партии', 'партий')));
      }
      var st = sc && sc.start;
      figs.style.display = st ? '' : 'none';
      if (st) FIGS.forEach(function (f, n) { figVals[n].textContent = fmt(st[f[1]] || 0); });
      var nStars = sc ? scenarioStars(sc) : 0;
      for (var k = 0; k < starRow.children.length; k++) starRow.children[k].classList.toggle('on', k < nStars);
      starWord.textContent = nStars ? 'сложность: ' + STAR_WORDS[nStars - 1] : '';
      stars.setAttribute('aria-label', nStars ? 'Сложность внутри уровня ' + nStars + ' из 5: ' + STAR_WORDS[nStars - 1] : '');
      stars.style.visibility = nStars ? '' : 'hidden';
      nav.style.display = list.length > 1 ? '' : 'none';
      pop.paint();
      go.disabled = !sc || !!G.rolling;
      go.setAttribute('aria-label', sc ? 'Играть: ' + sc.title : 'Играть');
    }
    G.paintHero = paint;
    paint();
    sec.appendChild(bc);

    // Справа на широком экране: что это за игра и прогресс игрока
    var side = el('div', 'h3-side');
    side.appendChild(buildHeroIntro());
    side.appendChild(buildHeroProgress());
    sec.appendChild(side);
    return sec;
  }

  /* Скруглённая звезда: заливка и обводка одного цвета, углы — round */
  var STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.6l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z" ' +
    'fill="currentColor" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/></svg>';

  /*
   *  ПУЗЫРЬ БЫСТРОГО ВЫБОРА УРОВНЯ
   *
   *  Плашка уровня в карточке сценария. Мышью: навели — плашка чуть
   *  раскрывается, под ней пузырём встают все уровни давления. На
   *  телефоне — долгое нажатие (обычное касание, как и раньше, ведёт
   *  к ползунку уровня ниже). Выбор идёт через тот же ползунок, что и
   *  ниже на экране: одни правила, замки и анимация для обоих путей.
   */
  function buildLevelPop(wrap, btn) {
    var node = el('div', 'bc-pop');
    node.setAttribute('role', 'menu');
    node.setAttribute('aria-label', 'Уровень давления');
    var rows = [];
    C.levels.forEach(function (lv, i) {
      var b = el('button', 'bc-pop-row');
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('data-level', String(lv.id));
      b.appendChild(el('i', 'bc-pop-dot'));
      b.appendChild(el('span', 'bc-pop-tx', lv.title));
      var side = el('span', 'bc-pop-side');
      b.appendChild(side);
      b.onclick = function (e) {
        e.stopPropagation();
        if (levelLocked(lv.id)) { MaxBridge.haptic('light'); return; }
        MaxBridge.hapticSelect();
        close();
        pickedAt = Date.now();
        if (lv.id === G.level) return;
        // Тот же путь, что щелчок по подписи ползунка
        var labels = document.querySelectorAll('.lvl-label');
        if (labels[i]) labels[i].click();
        else { setLevel(lv.id); refreshScenarios(); }
      };
      rows.push({ b: b, lv: lv, side: side });
      node.appendChild(b);
    });

    function paint() {
      rows.forEach(function (r) {
        var on = r.lv.id === G.level, locked = levelLocked(r.lv.id);
        r.b.classList.toggle('on', on);
        r.b.classList.toggle('locked', locked);
        r.b.setAttribute('aria-checked', on ? 'true' : 'false');
        r.b.setAttribute('aria-disabled', locked ? 'true' : 'false');
        r.b.title = locked ? lockText() : r.lv.sub;
        r.side.innerHTML = '';
        if (locked) r.side.appendChild(icon('lock'));
        else if (on) r.side.appendChild(icon('check'));
      });
    }

    var openNow = false, hoverT = 0, pickedAt = 0;
    function onDoc(e) {
      if (!wrap.isConnected || !wrap.contains(e.target)) close();
    }
    function onKey(e) { if (e.key === 'Escape') { close(); btn.focus(); } }
    function open() {
      clearTimeout(hoverT);
      if (openNow || G.rolling) return;
      openNow = true;
      paint();
      wrap.classList.add('open');
      btn.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', onDoc, true);
      document.addEventListener('keydown', onKey);
    }
    function close() {
      clearTimeout(hoverT);
      if (!openNow) return;
      openNow = false;
      wrap.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onDoc, true);
      document.removeEventListener('keydown', onKey);
    }
    // Вниз к ползунку уровня — так, чтобы заголовок блока не ушёл под шапку
    function toLevels() {
      var target = document.getElementById('block-levels');
      if (!target || !target.getBoundingClientRect) return;
      var bar = document.querySelector('.appbar');
      var top = bar && bar.getBoundingClientRect ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
      smoothScrollTo(window.scrollY + target.getBoundingClientRect().top - top - 16);
    }
    var fine = feature(function () { return window.matchMedia('(hover:hover) and (pointer:fine)').matches; }, false);

    // Мышь: наведение раскрывает, уход — прячет с небольшой задержкой,
    // чтобы курсор успел дойти от плашки до пузыря
    wrap.addEventListener('mouseenter', function () {
      // Сразу после выбора пузырь не открывается заново, даже если курсор
      // остался над плашкой: игрок уже сделал то, зачем пришёл
      if (!fine || Date.now() - pickedAt < 600) return;
      clearTimeout(hoverT);
      hoverT = setTimeout(open, 70);
    });
    wrap.addEventListener('mouseleave', function () {
      if (!fine) return;
      clearTimeout(hoverT);
      hoverT = setTimeout(close, 220);
    });

    // Палец: долгое нажатие раскрывает, сдвиг пальца отменяет
    var lpT = 0, lpX = 0, lpY = 0, longDone = false;
    btn.addEventListener('touchstart', function (e) {
      var t = e.touches && e.touches[0];
      if (!t) return;
      lpX = t.clientX; lpY = t.clientY; longDone = false;
      clearTimeout(lpT);
      lpT = setTimeout(function () {
        longDone = true;
        MaxBridge.haptic('medium');
        open();
      }, 420);
    }, { passive: true });
    btn.addEventListener('touchmove', function (e) {
      var t = e.touches && e.touches[0];
      if (t && (Math.abs(t.clientX - lpX) > 10 || Math.abs(t.clientY - lpY) > 10)) clearTimeout(lpT);
    }, { passive: true });
    btn.addEventListener('touchend', function (e) {
      clearTimeout(lpT);
      // После долгого нажатия палец отпускают — это не «касание»
      if (longDone && e.cancelable) e.preventDefault();
    });
    btn.addEventListener('touchcancel', function () { clearTimeout(lpT); });
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    // Нажатие — как раньше: сразу вниз, к ползунку уровня
    btn.onclick = function () {
      if (longDone) { longDone = false; return; }
      close();
      MaxBridge.haptic('light');
      toLevels();
    };
    // С клавиатуры пузырь открывается стрелкой вниз
    btn.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      open();
      var first = node.querySelector('.bc-pop-row.on') || node.querySelector('.bc-pop-row');
      if (first) first.focus();
    });
    return { node: node, paint: paint, close: close };
  }

  function lowerFirst(t) {
    return t ? t.charAt(0).toLowerCase() + t.slice(1) : t;
  }

  /** «Как устроена игра» — на телефоне, под карточкой сценария (в CSS). */
  function buildHeroAbout() {
    var box = el('section', 'h3-about');
    // Кружки шагов — в цвете уровня, как карточка сценария над ними
    box.setAttribute('data-level', String(G.level));
    box.appendChild(el('div', 'hp-kicker', 'Как устроена игра'));
    box.appendChild(heroSteps());
    return box;
  }

  /*
   * Нижняя плашка «Выбран сценарий» прячется, пока на экране кнопка
   * «Играть» в карточке: две одинаковые кнопки сразу только путают.
   * Плашка выезжает, когда игрок пролистал к списку сценариев.
   */
  function watchHeroGo(cta) {
    var go = document.getElementById('hf-go');
    if (!go || !cta || typeof IntersectionObserver !== 'function') return;
    feature(function () {
      if (G.heroObs) G.heroObs.disconnect();
      cta.classList.add('cta-away');
      G.heroObs = new IntersectionObserver(function (list) {
        cta.classList.toggle('cta-away', list[list.length - 1].isIntersecting);
      }, { threshold: 0.01 });
      G.heroObs.observe(go);
    });
  }

  function heroStat(num, lab) {
    var c = el('span', 'hero-stat');
    c.appendChild(el('b', 'hs-num', num));
    c.appendChild(el('span', 'hs-lab', lab));
    return c;
  }


  function metaChip(ic, text) {
    var c = el('span', 'chip');
    c.appendChild(icon(ic));
    c.appendChild(el('span', null, text));
    return c;
  }

  function poFig(val, lab) {
    var f = el('div', 'po-fig');
    f.appendChild(el('div', 'po-val', val));
    f.appendChild(el('div', 'po-lab', lab));
    return f;
  }

  function blockHead(num, title, hint, id) {
    var h = el('div', 'block-head');
    if (id) h.id = id;
    h.appendChild(el('span', 'bh-num', num));
    h.appendChild(el('h2', 'bh-title section-label', title));
    if (hint) h.appendChild(el('span', 'bh-hint', hint));
    return h;
  }

  /**
   * Превью старта сценария: три числа, по которым сразу видно,
   * во что игрок входит. Данные берутся из описания сценария как есть.
   */
  function buildScenarioPreview(sc) {
    var st = sc.start || {};
    var box = el('div', 'sc-preview');
    /* Подписи короткие: на компактной карточке три колонки, и длинное
       «Обязательное в месяц» обрезалось многоточием вместе со значением.
       Что доход и расход месячные, видно по самим числам. */
    box.appendChild(previewCell('Доход', fmtShort(st.income || 0) + ' ₽'));
    box.appendChild(previewCell('Расход', fmtShort(st.mandatory || 0) + ' ₽'));
    var debt = (st.debts || []).reduce(function (a, d) { return a + d.balance; }, 0);
    if (debt > 0) box.appendChild(previewCell('Долг', fmtShort(debt) + ' ₽', 'neg'));
    else box.appendChild(previewCell('На руках', fmtShort(st.cash || 0) + ' ₽'));
    return box;
  }

  function previewCell(lab, val, mod) { return labelValue('div', 'scp-cell', 'div', 'scp-lab', 'scp-val', lab, val, mod); }

  /**
   * Hero-визуализация: путь денег во времени. Не график данных, а мотив —
   * линия, которая идёт вверх, проседает и снова идёт вверх, с отметками лет.
   */
  /*
   *  ГРАФИК НА ГЛАВНОЙ
   *
   *  Показывает, о чём игра: одна и та же жизнь идёт двумя путями.
   *  Сплошная линия — путь с решениями, пунктир — «ничего не менять».
   *  Расходятся они не сразу: первый год почти совпадает, и в этом весь
   *  смысл — цена решения приходит позже.
   *
   *  График живой: под курсором едет вертикаль, ближайшая точка каждой
   *  линии подсвечивается, а рядом всплывает месяц и обе суммы. Это не
   *  украшение — иначе кривая остаётся картинкой, а так по ней видно,
   *  что разрыв к пятому году измеряется сотнями тысяч.
   */

  var SVGNS = 'http://www.w3.org/2000/svg';

  function svgEl(tag, attrs) {
    var n = document.createElementNS(SVGNS, tag);
    for (var k in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    }
    return n;
  }

  /*
   *  ЗНАК ИГРЫ
   *
   *  Монета со стрелкой часов и растущей линией: пять лет и деньги —
   *  ровно то, из чего состоит партия. Рисуется кодом, чтобы одинаково
   *  выглядеть в обеих темах и не тянуть за собой файл картинки.
   */

  /* Знак игры: монета с цифрой «5» и растущей линией. Цифра нарисована
     контуром, а не набрана шрифтом, — иначе знак менялся бы вместе с
     набором шрифтов у игрока. Координаты те же, что в PNG-аватаре бота. */
  var BRAND_PATHS = [
    'M 178.8 179.4 L 282.1 179.4',                       // верхняя перекладина «5»
    'M 178.8 179.4 L 178.8 264.7',                       // стойка
    'M 178.8 261.4 C 264.1 246.7 301.8 281.1 298.5 318.8'
      + ' C 295.2 356.6 260.8 381.2 221.4 381.2'
      + ' C 193.6 381.2 175.5 369.7 164 353.3',          // чаша
    'M 318 222 L 392 130',                               // растущая линия
    'M 352 130 L 394 130 L 394 172'                      // наконечник
  ];

  function buildBrandMark() {
    var svg = svgEl('svg', { viewBox: '0 0 512 512', 'class': 'brand-svg', 'aria-hidden': 'true' });
    svg.appendChild(svgEl('circle', { cx: 256, cy: 256, r: 240, 'class': 'bm-face' }));
    svg.appendChild(svgEl('circle', { cx: 256, cy: 256, r: 204, 'class': 'bm-ring' }));
    var g = svgEl('g', { transform: 'translate(41 41) scale(.84)' });
    for (var i = 0; i < BRAND_PATHS.length; i++) {
      g.appendChild(svgEl('path', { d: BRAND_PATHS[i], 'class': 'bm-line' }));
    }
    svg.appendChild(g);
    var mark = el('span', 'brand-mark');
    mark.appendChild(svg);
    return mark;
  }

  /* Сложность сценария звёздами — внутри своего уровня.
     Сравнивать через звёзды разные уровни смысла нет: за это отвечает
     полоса «Риск» в карточке уровня. А на экране всегда виден ровно один
     уровень, и там важно другое: какой сценарий полегче, какой потяжелее.
     Карточки уже отсортированы от простых к тяжёлым, поэтому звёзды —
     это просто место в этом списке, разложенное по пяти ступеням. */
  var STAR_WORDS = ['очень просто', 'просто', 'средне', 'тяжело', 'на грани'];

  function scenarioStars(sc) {
    var list = scenariosFor(sc.level);
    var rank = list.indexOf(sc);
    if (rank < 0) rank = 0;
    return Math.min(5, Math.max(1, Math.ceil((rank + 1) / (list.length / 5))));
  }

  function buildStars(sc) {
    var n = scenarioStars(sc);
    var box = el('div', 'sc-stars');
    box.setAttribute('title', 'Сложность внутри уровня: ' + STAR_WORDS[n - 1]);
    box.setAttribute('aria-label',
      'Сложность внутри уровня ' + n + ' из 5: ' + STAR_WORDS[n - 1]);
    for (var i = 0; i < 5; i++) box.appendChild(el('i', i < n ? 'on' : ''));
    return box;
  }

  function buildAppbar(mode) {
    var bar = el('header', 'appbar');
    var brand = el('button', 'brand');
    brand.appendChild(buildBrandMark());
    var bt = el('span', 'brand-text');
    bt.appendChild(el('span', 'brand-name', 'Пять лет спустя'));
    bt.appendChild(el('span', 'brand-sub', 'финансовый симулятор'));
    brand.appendChild(bt);
    brand.onclick = function () { if (G.screen !== 'menu' && G.screen !== 'game') renderMenu(); };
    bar.appendChild(brand);
    bar.appendChild(buildAppTabs());

    var nav = el('nav', 'app-nav');
    nav.appendChild(buildThemeBtn('nav-btn theme-btn'));

    var library = el('button', 'nav-btn nav-help');
    library.appendChild(icon('help'));
    library.appendChild(el('span', null, 'Справка'));
    library.onclick = function () { MaxBridge.haptic('light'); renderLibrary(); };
    nav.appendChild(library);

    var about = el('button', 'nav-btn');
    about.appendChild(icon('gear'));
    about.appendChild(el('span', null, 'Настройки'));
    about.onclick = function () { MaxBridge.haptic('light'); renderAbout(); };
    nav.appendChild(about);

    // Профиль: кольцо с долей открытых карточек плюс вход в свою карточку
    var total = Object.keys(C.concepts).length;
    var opened = Store.data.concepts.length;
    var prof = el('button', 'app-profile');
    prof.setAttribute('aria-label', 'Профиль игрока');
    prof.setAttribute('title', 'Профиль: рекорды, место в таблице, прогресс');
    prof.appendChild(icon('user', 'ap-icon'));
    prof.appendChild(buildRing(total ? opened / total : 0));
    var pm = el('div', 'ap-meta');
    pm.appendChild(el('span', 'ap-val', opened + '/' + total));
    pm.appendChild(el('span', 'ap-lab', 'прогресс'));
    prof.appendChild(pm);
    prof.onclick = function () { MaxBridge.haptic('light'); renderProfile(); };
    nav.appendChild(prof);

    bar.appendChild(nav);
    return bar;
  }

  /*
   *  РАЗДЕЛЫ В ШАПКЕ (компьютер и планшет)
   *
   *  На телефоне разделы — в нижней панели. На широком экране её нет, и
   *  до рейтинга и наград было не добраться иначе как через профиль.
   *  Здесь те же пять разделов, что внизу на телефоне, и та же стеклянная
   *  «линза» выделения. Шапка строится заново на каждом экране, поэтому
   *  линза стартует с места прошлого раздела и переезжает к новому.
   */
  var APP_TAB_OF = { menu: 'menu', library: 'library', leaders: 'leaders', achievements: 'achievements', profile: 'profile', history: 'profile' };
  var appTabPrev = -1;
  function buildAppTabs() {
    var nav = el('nav', 'app-tabs');
    nav.setAttribute('aria-label', 'Разделы');
    var lens = el('i', 'at-lens');
    lens.setAttribute('aria-hidden', 'true');
    nav.appendChild(lens);
    var active = APP_TAB_OF[G.screen] || null;
    var idx = -1;
    TABS.forEach(function (t, i) {
      var b = el('button', 'at-item' + (t[0] === active ? ' on' : ''));
      b.type = 'button';
      b.appendChild(icon(t[1]));
      b.appendChild(el('span', null, t[2]));
      if (t[0] === active) { idx = i; b.setAttribute('aria-current', 'page'); }
      b.onclick = function () {
        if (t[0] === active) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
        MaxBridge.haptic('light');
        TabBar.setActive(t[0]);
        t[3]();
        window.scrollTo(0, 0);
      };
      nav.appendChild(b);
    });
    if (idx < 0) nav.classList.add('no-lens');
    var from = appTabPrev >= 0 && idx >= 0 ? appTabPrev : idx;
    function place(n) { if (lens.style && lens.style.setProperty) lens.style.setProperty('--i', String(Math.max(0, n))); }
    place(from);
    if (from !== idx && window.requestAnimationFrame) {
      requestAnimationFrame(function () { requestAnimationFrame(function () { place(idx); }); });
    }
    if (idx >= 0) appTabPrev = idx;
    return nav;
  }

  function buildRing(frac) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('class', 'ap-ring');
    svg.setAttribute('aria-hidden', 'true');
    var r = 15.5, cx = 18, cy = 18, len = 2 * Math.PI * r;
    var bg = document.createElementNS(ns, 'circle');
    bg.setAttribute('cx', cx); bg.setAttribute('cy', cy); bg.setAttribute('r', r);
    bg.setAttribute('class', 'apr-bg');
    svg.appendChild(bg);
    var fg = document.createElementNS(ns, 'circle');
    fg.setAttribute('cx', cx); fg.setAttribute('cy', cy); fg.setAttribute('r', r);
    fg.setAttribute('class', 'apr-fg');
    fg.setAttribute('stroke-dasharray', len.toFixed(1));
    fg.setAttribute('stroke-dashoffset', (len * (1 - clamp(frac, 0, 1))).toFixed(1));
    svg.appendChild(fg);
    return svg;
  }

  /* ЭКРАН: карточки знаний */

  /* Шуточные карточки со страницы 404: в счёт коллекции не идут */
  var EGG_CARDS = {
    'err-404': { title: 'Ошибка 404', short: 'Найдена на странице, которой нет',
      text: 'Так сайт отвечает, когда по адресу ничего нет. Как перевод по неверным реквизитам: перед отправкой проверьте адрес.' },
    'time-147': { title: 'Ценой времени', short: 'Забрал карточку, но какой ценой?',
      text: '147 месяцев ожидания — больше 12 лет. Деньги можно заработать снова, а потраченное время не вернуть.' }
  };
  function buildEggs(ids) {
    var box = el('div', 'eggs');
    box.appendChild(el('div', 'section-label', 'Вне коллекции'));
    var grid = el('div', 'library-grid');
    ids.forEach(function (id) {
      var c = EGG_CARDS[id];
      if (!c) return;
      var card = el('div', 'concept known egg tappable');
      var t = el('div', 'concept-top');
      t.appendChild(el('div', 'concept-title', c.title));
      t.appendChild(el('span', 'egg-tag', '404'));
      card.appendChild(t);
      card.appendChild(el('div', 'concept-short', c.short));
      var body = el('div', 'concept-body', c.text);
      body.style.display = 'none';
      card.appendChild(body);
      card.onclick = function () {
        var open = body.style.display !== 'none';
        body.style.display = open ? 'none' : 'block';
        card.classList.toggle('open', !open);
        MaxBridge.hapticSelect();
      };
      grid.appendChild(card);
    });
    box.appendChild(grid);
    return box;
  }

  function renderLibrary(focusId) {
    var focusCard = null;
    G.screen = 'library';
    MaxBridge.backButton(true, goBack);
    root.innerHTML = '';
    var w = el('div', 'screen library-screen');
    w.appendChild(buildAppbar());
    var wrap = el('div', 'menu-wrap');
    wrap.appendChild(header('Карточки знаний',
      'Темы открываются по мере того, как вы сталкиваетесь с ними в своей истории'));
    var ids = Object.keys(C.concepts);
    var openedCount = ids.filter(function (id) { return Store.data.concepts.indexOf(id) !== -1; }).length;

    var counter = el('div', 'lib-counter');
    counter.appendChild(el('span', 'lc-num', openedCount + ' / ' + ids.length));
    counter.appendChild(el('span', 'lc-lab', 'тем открыто'));
    var lcTrack = el('div', 'lc-track');
    var lcFill = el('i');
    lcFill.style.width = (100 * openedCount / ids.length).toFixed(1) + '%';
    lcTrack.appendChild(lcFill);
    counter.appendChild(lcTrack);
    wrap.appendChild(counter);

    var grid = el('div', 'library-grid');

    ids.forEach(function (id, index) {
      var c = C.concepts[id];
      var known = Store.data.concepts.indexOf(id) !== -1;
      var card = el('div', 'concept' + (known ? ' known' : ' locked'));
      if (!known) {
        // Закрытая тема — слот коллекции, а не карточка с повторяющимся текстом
        card.appendChild(el('span', 'concept-slot', String(index + 1).padStart(2, '0')));
        card.appendChild(icon('lock', 'slot-lock'));
        grid.appendChild(card);
        return;
      }
      var t = el('div', 'concept-top');
      t.appendChild(el('div', 'concept-title', c.title));
      var mark = el('div', 'concept-mark');
      mark.appendChild(icon('check'));
      t.appendChild(mark);
      card.appendChild(t);
      card.appendChild(el('div', 'concept-short', c.short));
      if (known) {
        var body = el('div', 'concept-body', c.text);
        body.style.display = 'none';
        card.appendChild(body);
        card.classList.add('tappable');
        card.onclick = function () {
          var open = body.style.display !== 'none';
          body.style.display = open ? 'none' : 'block';
          card.classList.toggle('open', !open);
          MaxBridge.hapticSelect();
        };
      }
      // Из разбора партии можно прийти сразу к нужной теме: она
      // открывается развёрнутой, а экран подводится к ней.
      if (focusId === id && known) {
        card.classList.add('open', 'focus');
        var openBody = card.querySelector ? card.querySelector('.concept-body') : null;
        if (openBody) openBody.style.display = 'block';
        focusCard = card;
      }
      grid.appendChild(card);
    });
    wrap.appendChild(grid);
    var eggs = Store.eggs();
    if (eggs.length) wrap.appendChild(buildEggs(eggs));
    wrap.appendChild(backBtn());
    w.appendChild(wrap);
    addTabbar(w, 'library');
    mountScreen(w);
    resetScroll();
    if (focusCard) {
      var node = focusCard;
      setTimeout(function () { scrollElementToTop(node); }, 60);
    }
  }

  function renderAbout() {
    G.screen = 'about';
    MaxBridge.backButton(true, renderMenu);
    root.innerHTML = '';
    var w = el('div', 'screen about-screen');
    w.appendChild(buildAppbar());
    var wrap = el('div', 'menu-wrap');
    wrap.appendChild(header('Настройки', 'Оформление, данные и сведения о приложении'));

    wrap.appendChild(el('div', 'section-label', 'Оформление'));
    var lookSec = prGroup(null);
    var lookRow = prRow('spark', 'Тема', Look.title(), function () {
      showLookSheet(function () {
        var v = lookRow.querySelector('.pr-rval');
        if (v) v.textContent = Look.title();
      });
    });
    lookSec.list.appendChild(lookRow);
    lookSec.classList.add('look-section');
    wrap.appendChild(lookSec);
    wrap.appendChild(el('div', 'section-label', 'О приложении'));

    function block(title, text) {
      var b = el('div', 'about-block');
      b.appendChild(el('div', 'about-title', title));
      b.appendChild(el('div', 'about-text', text));
      return b;
    }

    var cols = el('div', 'about-grid');
    cols.appendChild(block('Что это',
      'Симулятор показывает, как решения о деньгах выглядят в момент выбора и чем оказываются через несколько месяцев. ' +
      'Все расчёты детерминированы: одинаковые решения при одинаковом старте всегда дают одинаковый результат.'));

    cols.appendChild(block('Важное предупреждение',
      'Это обучающая модель, а не финансовая консультация и не рекомендация. Все банки, продукты и предложения в игре вымышлены. ' +
      'Ставки и цены выбраны для наглядности и не отражают конкретные рыночные условия.'));

    cols.appendChild(block('Данные',
      'Прогресс хранится на вашем устройстве. Если игра открыта в MAX, партии, награды и карточки знаний ' +
      'сохраняются ещё и на сервере игры — чтобы не потеряться при смене телефона. Из профиля MAX берутся только ' +
      'имя и аватарка (их можно скрыть в таблице лидеров), номер телефона не запрашивается. ' +
      'Удалить всё — и на устройстве, и на сервере — можно кнопкой ниже.'));

    cols.appendChild(block('Разработчик',
      'Учебный проект. Перед публикацией в MAX здесь должны быть указаны реальные сведения о правообладателе, ' +
      'контактные данные, политика обработки персональных данных и возрастная классификация — это требование правил платформы.'));
    wrap.appendChild(cols);

    var danger = el('div', 'danger-zone');
    danger.appendChild(el('div', 'dz-title', 'Сброс прогресса'));
    danger.appendChild(el('div', 'dz-text',
      'Будут удалены открытые карточки, сыгранные партии и рекорды. Действие необратимо.'));
    var del = el('button', 'danger-btn');
    del.appendChild(icon('trash'));
    del.appendChild(el('span', null, 'Удалить мой прогресс'));
    del.onclick = function () { MaxBridge.haptic('light'); showDeleteSheet(); };
    danger.appendChild(del);
    wrap.appendChild(danger);

    wrap.appendChild(backBtn());
    w.appendChild(wrap);
    mountScreen(w);
    resetScroll();
  }

  function header(title, sub) {
    var h = el('div', 'page-head');
    h.appendChild(el('h2', 'page-title', title));
    if (sub) h.appendChild(el('div', 'page-sub', sub));
    return h;
  }

  /**
   * Куда возвращает «Назад».
   *
   * Раньше любой экран уводил в меню, и это ломало разбор партии: игрок
   * открывал карточку знания или таблицу лидеров прямо с экрана итогов —
   * и обратно к итогам попасть уже не мог, потому что заново показать их
   * было нечем. Теперь экран, с которого ушли, кладёт сюда способ на него
   * вернуться, и «Назад» ведёт именно туда.
   */
  function goBack() {
    var back = G.returnTo;
    G.returnTo = null;
    if (typeof back === 'function') { back(); return; }
    renderMenu();
  }

  /** Уйти на другой экран так, чтобы «Назад» вернуло на текущий. */
  function leaveTo(open, comeBack) {
    G.returnTo = comeBack || currentScreenAgain();
    open();
  }

  /**
   * Способ показать текущий экран заново.
   *
   * Нужен, чтобы уход по любой ссылке — карточка знания, таблица лидеров,
   * список достижений — отменялся одной кнопкой «Назад». Возвращается
   * только для экранов, которые действительно можно собрать повторно;
   * для остальных «Назад» ведёт в меню, как и раньше.
   */
  function currentScreenAgain() {
    if (G.screen === 'report') {
      var replay = G.replay;
      return function () { renderReport(replay); };
    }
    if (G.screen === 'history') return renderHistory;
    if (G.screen === 'profile') return renderProfile;
    return null;
  }

  /* На телефоне разделы переключает нижняя панель, и кнопка «Назад» в
     конце раздела её только дублирует. Остаётся она там, где ведёт не
     в меню, а обратно — например, к итогам партии (класс keep). */
  function backBtn(label) {
    var b = el('button', 'ghost-btn back-btn' + (G.returnTo ? ' keep' : ''));
    b.appendChild(icon('back'));
    b.appendChild(el('span', null, label || 'Назад'));
    b.onclick = function () { MaxBridge.haptic('light'); goBack(); };
    return b;
  }

  /* ИГРА */

  function startScenario(sc, force) {
    if (sc && levelLocked(sc.level)) { showLockNote(); return; }
    var saved = !force && Current.load();
    if (saved) {
      confirmSheet({
        icon: 'refresh', kicker: 'незаконченная партия',
        title: saved.scenario === sc ? 'Начать «' + sc.title + '» заново?' : 'Начать новую партию?',
        text: '«' + saved.scenario.title + '» остановлена на месяце ' + (saved.month + 1) + ' из ' + saved.scenario.months +
          '. Если начать ' + (saved.scenario === sc ? 'заново' : 'новую') + ', та партия пропадёт.',
        ok: saved.scenario === sc ? 'Начать заново' : 'Начать «' + sc.title + '»',
        cancel: saved.scenario === sc ? 'Продолжить с месяца ' + (saved.month + 1) : 'Продолжить ту',
        onOk: function () { Current.clear(); startScenario(sc, true); },
        onCancel: function () { resumeGame(saved); }
      });
      return;
    }
    G.scenario = sc;
    G.animating = false;
    G.startedAt = Date.now();
    /* У соревновательного сценария seed закреплён в самом сценарии:
       события, их порядок и все жеребьёвки у всех игроков одинаковые.
       Иначе сравнивать результаты в таблице было бы нечестно. */
    G.seed = sc.seed || newSeed();
    G.choices = [];
    G.forecastErrors = [];
    G.openSheet = null;
    G.timelineFull = false;
    recompute();
    Current.save();
    renderGame(true);
  }

  /** Выйти из партии в меню. Партия сохранена — спрашивать не о чем. */
  function leaveGame() {
    Current.save();
    MaxBridge.haptic('light');
    renderMenu();
  }

  function renderGame(fresh) {
    G.screen = 'game';
    MaxBridge.backButton(true, leaveGame);

    if (fresh || !document.getElementById('game-root')) {
      root.innerHTML = '';
      var w = el('div', 'screen game');
      w.id = 'game-root';

      /* Верхняя полоса: время и деньги */
      var top = el('div', 'hud');

      var when = el('div', 'hud-when');
      var wy = el('div', 'hud-year');
      wy.id = 'hud-year';
      when.appendChild(wy);
      var wm = el('div', 'hud-month');
      wm.id = 'hud-month';
      when.appendChild(wm);
      var wn = el('div', 'hud-monthname');
      wn.id = 'hud-monthname';
      when.appendChild(wn);
      if (!hintsOn()) {
        var hard = el('div', 'hud-hard');
        hard.appendChild(icon('alert'));
        hard.appendChild(el('span', null, 'Без подсказок'));
        hard.setAttribute('title',
          'Режим «Испытание»: цена решения видна, но остаток и последствия интерфейс за вас не считает');
        when.appendChild(hard);
      }
      top.appendChild(when);

      // Лента месяцев: прошлое приглушено, текущий выделен, будущее едва видно.
      var strip = el('div', 'month-strip');
      strip.id = 'month-strip';
      strip.setAttribute('aria-hidden', 'true');
      top.appendChild(strip);

      var money = el('div', 'hud-money');
      money.appendChild(el('div', 'hud-lab', 'Наличные'));
      var cashv = el('div', 'hud-cash');
      cashv.id = 'hud-cash';
      money.appendChild(cashv);
      var sub = el('div', 'hud-sub');
      sub.id = 'hud-sub';
      money.appendChild(sub);
      top.appendChild(money);

      // Кнопки шапки живут в одной ячейке сетки: добавить пятую колонку
      // значило бы переписывать раскладку HUD на всех размерах экрана.
      var tools = el('div', 'hud-tools');
      tools.appendChild(buildThemeBtn('hud-exit theme-btn'));

      var exit = el('button', 'hud-exit');
      exit.setAttribute('aria-label', 'Выйти в меню — партия сохранится');
      exit.setAttribute('title', 'В меню. Партия сохранится, продолжить можно с того же месяца');
      exit.appendChild(icon('close'));
      exit.onclick = leaveGame;
      tools.appendChild(exit);
      top.appendChild(tools);

      w.appendChild(top);

      /* Тело: сцена решения + правая колонка состояния и хроники */
      var body = el('div', 'game-body');

      var main = el('main', 'game-main');
      var mount = el('div', 'stage-mount');
      mount.id = 'sheet-mount';
      main.appendChild(mount);
      var idle = el('div', 'stage-idle');
      idle.id = 'stage-idle';
      idle.appendChild(icon('clock', 'idle-ic'));
      idle.appendChild(el('div', 'idle-title', 'Время идёт'));
      idle.appendChild(el('div', 'idle-text', 'Месяцы проходят сами. Игра остановится, когда потребуется решение.'));
      main.appendChild(idle);
      body.appendChild(main);

      var side = el('aside', 'game-side');

      // Компактная панель состояния: название, значение, изменение, индикатор.
      var stats = el('section', 'status-panel' + (Store.data.statusOpen ? '' : ' collapsed'));
      stats.id = 'bars';
      /* На телефоне состояние стоит над событием и по умолчанию свёрнуто
         в одну строку: четыре значения видны сразу, а варианты ответа —
         без прокрутки. Нажатие разворачивает плитки с полосами. */
      var spHead = el('button', 'panel-label sp-head');
      spHead.type = 'button';
      spHead.appendChild(el('span', null, 'Состояние'));
      var spMore = el('span', 'sp-more');
      spMore.appendChild(el('span', 'sp-more-t', Store.data.statusOpen ? 'Свернуть' : 'Подробнее'));
      spMore.appendChild(icon('arrow'));
      spHead.appendChild(spMore);
      spHead.setAttribute('aria-expanded', Store.data.statusOpen ? 'true' : 'false');
      spHead.onclick = function () {
        if (stats.classList.contains('stuck')) return;
        var open = stats.classList.contains('collapsed');
        animateHeight(stats, function () { stats.classList.toggle('collapsed', !open); });
        spHead.setAttribute('aria-expanded', open ? 'true' : 'false');
        var t = spMore.querySelector('.sp-more-t');
        if (t) t.textContent = open ? 'Свернуть' : 'Подробнее';
        Store.data.statusOpen = open;
        Store.save();
        MaxBridge.haptic('light');
      };
      stats.appendChild(spHead);
      var barsBox = el('div', 'bars bars-4');
      [
        ['money', 'Резерв', 'wallet'],
        ['calm', 'Спокойствие', 'shield'],
        ['quality', 'Жизнь', 'heart'],
        ['energy', 'Силы', 'bolt']
      ].forEach(function (def) {
        var k = def[0];
        var b = el('div', 'bar bar-' + k);
        var head = el('div', 'bar-head');
        var nameWrap = el('span', 'bar-name');
        nameWrap.appendChild(icon(def[2]));
        nameWrap.appendChild(el('span', null, def[1]));
        head.appendChild(nameWrap);
        var right = el('span', 'bar-right');
        var val = el('strong', 'bar-value');
        val.id = 'bar-value-' + k;
        right.appendChild(val);
        var delta = el('span', 'bar-delta');
        delta.id = 'bar-delta-' + k;
        right.appendChild(delta);
        head.appendChild(right);
        b.appendChild(head);

        // График истории показателя: видно не только текущее значение,
        // но и направление, в котором игрок двигался последние месяцы.
        var spark = el('div', 'bar-spark');
        spark.id = 'bar-spark-' + k;
        b.appendChild(spark);

        var track = el('div', 'bar-track');
        var fill = el('i');
        fill.id = 'bar-' + k;
        track.appendChild(fill);
        b.appendChild(track);
        barsBox.appendChild(b);
      });
      stats.appendChild(barsBox);
      side.appendChild(stats);
      statusStick();

      // Жизнь: работа, образование, жильё, машина, дорога
      side.appendChild(buildSidePanel('life-panel', 'Жизнь', 'lf-sub', 'lf-body'));

      // Кошелёк и портфель: доступны в любой месяц, а не только по событию
      side.appendChild(buildWalletPanel());
      side.appendChild(buildPortfolioPanel());

      // Хроника: лента месяцев со всем, что произошло
      var chron = el('section', 'chronicle');
      var ch = el('div', 'panel-label');
      ch.appendChild(el('span', null, 'Хроника'));
      var scName = el('span', 'panel-sub', G.scenario.title);
      ch.appendChild(scName);
      chron.appendChild(ch);
      var tl = el('div', 'timeline');
      tl.id = 'timeline';
      chron.appendChild(tl);
      side.appendChild(chron);

      body.appendChild(side);
      w.appendChild(body);

      mountScreen(w);
      resetScroll();
    }

    updateHud();
    buildTimeline();
    buildMonthStrip();
    refreshWallet();
    refreshPortfolio();
    refreshLife();

    if (G.run.awaiting) {
      // Разгон времени до момента решения — визуальная пауза перед остановкой
      scrollToMonth(G.run.awaiting.month, function () {
        showEvent(G.run.awaiting);
      });
    } else if (G.run.finished) {
      if (G.run.gameOver) {
        setTimeout(function () { renderGameOver(); }, 520);
      } else {
        setTimeout(function () { renderReport(); }, 520);
      }
    }
  }

  /** Панель «Жизнь»: кем работает игрок, где живёт и сколько едет до работы. */
  function refreshLife() {
    var body = document.getElementById('lf-body');
    if (!body || !G.run) return;
    var st = G.run.state, L = st.life;
    body.innerHTML = '';
    if (!L) return;
    var sub = document.getElementById('lf-sub');
    if (sub) sub.textContent = G.scenario ? G.scenario.title : '';
    var road = L.commute - (L.commute0 || L.commute);
    var rows = [
      ['briefcase', 'Работа', L.job, fmt(Math.round(st.income)) + '/мес'],
      ['book', 'Образование', L.edu, L.eduRank >= 3 ? 'потолок снят' : 'до «' + E.JOB_LADDER[E.jobCap(L.eduRank)] + '»'],
      ['home', 'Жильё', L.home, null],
      ['coin', 'Машина', L.car || 'Нет', null],
      ['clock', 'Дорога', L.commute + ' мин в одну сторону',
        road > 0 ? 'дольше — силы тают' : road < 0 ? 'короче — сил больше' : null]
    ];
    rows.forEach(function (r) {
      var row = el('div', 'lf-row');
      var ic = el('span', 'lf-ic');
      ic.appendChild(icon(r[0]));
      row.appendChild(ic);
      var tx = el('div', 'lf-tx');
      tx.appendChild(el('span', 'lf-lab', r[1]));
      tx.appendChild(el('span', 'lf-val', r[2]));
      row.appendChild(tx);
      if (r[3]) row.appendChild(el('span', 'lf-note' + (/тают/.test(r[3]) ? ' bad' : /больше/.test(r[3]) ? ' good' : ''), r[3]));
      body.appendChild(row);
    });
  }

  function updateHud() {
    var st = G.run.state;
    var cash = document.getElementById('hud-cash');
    var sub = document.getElementById('hud-sub');
    var mo = document.getElementById('hud-month');
    var yr = document.getElementById('hud-year');
    var mn = document.getElementById('hud-monthname');
    if (!cash) return;

    var prevCash = cash._v;
    cash.textContent = fmt(st.cash);
    cash.className = 'hud-cash' + (st.cash < 0 ? ' neg' : '');
    cash._v = st.cash;
    // Деньги изменились: в «Бирже» сумма вспыхивает, как котировка
    if (prevCash != null && Math.round(prevCash) !== Math.round(st.cash) && Look.skin()) {
      var up = st.cash > prevCash;
      cash.classList.add(up ? 'tick-up' : 'tick-down');
    }

    var parts = [];
    parts.push('зарплата ' + fmtShort(st.income) + '/мес');
    parts.push('резерв ' + fmtShort(st.reserve));
    parts.push('продукты ' + fmtShort(st.foodBudget) + '/мес');
    var debt = E.debtBalanceTotal(st);
    if (debt > 0) parts.push('долг ' + fmtShort(debt));
    var rm = E.reserveMonths(st);
    if (rm > 0) parts.push(rm.toFixed(1) + ' мес запаса');
    // Кредитный рейтинг виден всегда: иначе он остаётся невидимой величиной,
    // которая однажды молча превращается в отказ банка или в ставку побольше.
    parts.push('рейтинг ' + Math.round(st.creditScore) + ' · ' + E.creditTier(st.creditScore).label);
    sub.textContent = parts.join('  ·  ');

    var m = Math.min(st.month, G.scenario.months - 1);
    if (yr) yr.textContent = 'Год ' + (1 + Math.floor(m / 12));
    if (mo) mo.textContent = 'Месяц ' + ((m % 12) + 1);
    if (mn) mn.textContent = MONTHS_FULL[m % 12];

    // Шкала денег: положение резерва относительно цели «3 месяца».
    var moneyPct = clamp(rm / 3 * 100, 0, 100);
    setBar('bar-money', moneyPct, rm.toFixed(1) + ' мес');
    setBar('bar-calm', st.calm, Math.round(st.calm));
    setBar('bar-quality', st.quality, Math.round(st.quality));
    setBar('bar-energy', st.energy, Math.round(st.energy));

    // Графики истории по каждому показателю
    var hist = G.run.history || [];
    drawSpark('money', hist.map(function (h) {
      var need = st.mandatory + st.foodBudget;
      return clamp(need > 0 ? (h.reserve / need) / 3 * 100 : 0, 0, 100);
    }));
    drawSpark('calm', hist.map(function (h) { return h.calm; }));
    drawSpark('quality', hist.map(function (h) { return h.quality; }));
    drawSpark('energy', hist.map(function (h) { return h.energy; }));
  }

  function setBar(id, pct, label) {
    var n = document.getElementById(id);
    if (!n) return;
    var first = n.dataset.pct == null || n.dataset.pct === '';
    var was = first ? pct : parseFloat(n.dataset.pct);
    var change = first ? 0 : pct - was;
    n.style.width = clamp(pct, 0, 100) + '%';
    var key = id.replace('bar-', '');
    var value = document.getElementById('bar-value-' + key);
    var delta = document.getElementById('bar-delta-' + key);
    if (value) value.textContent = label == null ? Math.round(pct) : label;
    if (delta) {
      delta.textContent = Math.abs(change) < .5 ? '·' : (change > 0 ? '+' : '−') + Math.round(Math.abs(change));
      delta.className = 'bar-delta ' + (change > .5 ? 'up' : change < -.5 ? 'down' : 'flat');
    }
    if (Math.abs(change) > 4) {
      n.classList.remove('pulse');
      void n.offsetWidth;
      n.classList.add('pulse');
      n.classList.toggle('down', pct < was);
    }
    n.dataset.pct = String(pct);
  }

  /**
   * Мини-график показателя: линия по истории партии.
   * Рисуется через SVG, потому что вся графика в проекте делается кодом.
   */
  function drawSpark(key, values) {
    var host = document.getElementById('bar-spark-' + key);
    if (!host) return;
    host.innerHTML = '';
    // Пока истории нет, место под график не занимаем: пустая полоса
    // в панели состояния выглядит как ошибка вёрстки.
    if (!values || values.length < 2) {
      if (host.classList) host.classList.add('empty');
      return;
    }
    if (host.classList) host.classList.remove('empty');

    var W = 100, H = 26;
    var pts = values.map(function (v, i) {
      var x = W * (i / (values.length - 1));
      var y = H - (H - 3) * (clamp(v, 0, 100) / 100) - 1.5;
      return { x: x, y: y };
    });
    var d = pts.map(function (p, i) {
      return (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1);
    }).join(' ');

    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'spark-svg');
    svg.setAttribute('aria-hidden', 'true');

    var area = document.createElementNS(ns, 'path');
    area.setAttribute('d', d + ' L' + W + ' ' + H + ' L0 ' + H + ' Z');
    area.setAttribute('class', 'spark-area');
    svg.appendChild(area);

    var line = document.createElementNS(ns, 'path');
    line.setAttribute('d', d);
    line.setAttribute('class', 'spark-line');
    svg.appendChild(line);

    var last = pts[pts.length - 1];
    var dot = document.createElementNS(ns, 'path');
    dot.setAttribute('d', 'M' + last.x.toFixed(1) + ' ' + last.y.toFixed(1) + 'l0 0');
    dot.setAttribute('class', 'spark-dot');
    svg.appendChild(dot);

    host.appendChild(svg);
  }

  /* Полоса месяцев в шапке */

  function buildMonthStrip() {
    var strip = document.getElementById('month-strip');
    if (!strip) return;
    var st = G.run.state;
    var total = G.scenario.months;
    if (strip.children && strip.children.length === total) {
      // Обновляем состояние без пересборки — так работает анимация перехода
      for (var i = 0; i < total; i++) {
        var t = strip.children[i];
        if (!t || !t.classList) continue;
        t.classList.toggle('past', i < st.month);
        t.classList.toggle('now', i === st.month);
        t.classList.toggle('future', i > st.month);
      }
      return;
    }
    strip.innerHTML = '';
    for (var m = 0; m < total; m++) {
      var tick = el('i', 'ms-tick' +
        (m % 12 === 0 ? ' year' : '') +
        (m < st.month ? ' past' : m === st.month ? ' now' : ' future'));
      strip.appendChild(tick);
    }
  }

  /* Лента месяцев (хроника) */

  /**
   * Помесячный итог: сколько пришло, сколько ушло и почему остаток изменился
   * именно так. Это прямой ответ на вопрос «я же потратил, почему денег больше».
   */
  function monthRecord(st, m) { return findIn(st.monthly || [], 'month', m); }

  function monthSummaryNode(rec) {
    var up = rec.delta >= 0;
    var box = el('details', 'tl-month-sum' + (up ? ' up' : ' down'));
    var sum = el('summary', 'tl-sum-head');
    sum.appendChild(el('span', 'tl-sum-lab', 'Итог месяца'));
    sum.appendChild(el('span', 'tl-sum-val', (up ? '+' : '−') + fmtShort(Math.abs(rec.delta))));
    box.appendChild(sum);

    var rows = [
      ['Доход', rec.income],
      ['Взято в долг', rec.borrowed || 0],
      ['Обязательные расходы', -rec.mandatory],
      ['Продукты', -rec.food],
      ['Подписки', -rec.subs],
      ['Бытовые расходы', -rec.living],
      ['Платежи по долгам', -rec.debt],
      ['Штрафы и минус на счёте', -rec.fees],
      ['Ушло во вложения', -(rec.invested || 0)],
      ['Решения этого месяца', -rec.events],
      ['Прочее', rec.other || 0]
    ];
    rows.forEach(function (r) {
      if (Math.abs(r[1]) < 1) return;
      var line = el('div', 'tl-sum-row' + (r[1] < 0 ? ' out' : ' in'));
      line.appendChild(el('span', 'tl-sum-key', r[0]));
      line.appendChild(el('span', 'tl-sum-num', fmt(Math.round(r[1]))));
      box.appendChild(line);
    });
    var tail = el('div', 'tl-sum-row total');
    tail.appendChild(el('span', 'tl-sum-key', 'Было ' + fmtShort(rec.open) + ' → стало'));
    tail.appendChild(el('span', 'tl-sum-num', fmt(Math.round(rec.close))));
    box.appendChild(tail);
    return box;
  }

  function buildTimeline() {
    var tl = document.getElementById('timeline');
    if (!tl) return;
    tl.innerHTML = '';
    tl.classList.toggle('full', !!G.timelineFull);
    var st = G.run.state;

    // Группируем записи по месяцам
    var byMonth = {};
    st.timeline.forEach(function (t) {
      (byMonth[t.month] = byMonth[t.month] || []).push(t);
    });

    for (var m = 0; m < G.scenario.months; m++) {
      var cell = el('div', 'tl-month');
      cell.id = 'tlm-' + m;
      if (m % 12 === 0) cell.classList.add('year-start');
      if (m < st.month) cell.classList.add('past');
      if (m === st.month) cell.classList.add('now');
      if (m > st.month) cell.classList.add('future');
      // На телефоне у ленты нет своего скроллера, и за 60 месяцев страница
      // вырастает до нескольких тысяч пикселей. Далёкие месяцы помечаем,
      // чтобы свернуть их до нажатия «показать всю хронику».
      if (m < st.month - 11) cell.classList.add('far-past');
      if (m > st.month + 2) cell.classList.add('far-future');

      var spine = el('div', 'tl-spine');
      spine.appendChild(el('i', 'tl-node'));
      cell.appendChild(spine);

      var body = el('div', 'tl-body');
      if (m % 12 === 0) body.appendChild(el('div', 'tl-year', 'Год ' + (1 + Math.floor(m / 12))));
      var nameRow = el('div', 'tl-name-row');
      nameRow.appendChild(el('span', 'tl-name', MONTHS[m % 12]));
      if (m === st.month) nameRow.appendChild(el('span', 'tl-badge', 'сейчас'));
      body.appendChild(nameRow);

      var recs = byMonth[m] || [];

      if (m <= st.month) {
        var snap = G.run.history[m + 1];
        if (snap) {
          var row = el('div', 'tl-figures');
          row.appendChild(el('span', 'fig', fmtShort(snap.cash + snap.reserve)));
          if (snap.debt > 0) row.appendChild(el('span', 'fig neg', '−' + fmtShort(snap.debt)));
          body.appendChild(row);
        }
        recs.forEach(function (r) {
          // Итог месяца — не рядовая запись, а объяснение движения остатка,
          // поэтому он рисуется отдельной раскрывающейся строкой.
          if (r.type === 'month-up' || r.type === 'month-down') return;
          var chip = el('div', 'tl-rec ' + r.type);
          chip.appendChild(el('span', 'rec-text', r.label));
          if (r.amount) chip.appendChild(el('span', 'rec-amt', fmt(r.amount)));
          body.appendChild(chip);
        });
        var mrec = monthRecord(st, m);
        if (mrec) body.appendChild(monthSummaryNode(mrec));
      }

      cell.appendChild(body);
      tl.appendChild(cell);
    }

    // Кнопка появляется только там, где часть месяцев скрыта (телефон)
    if (!G.timelineFull && st.month > 12) {
      var more = el('button', 'tl-more');
      more.appendChild(el('span', null, 'Показать всю хронику'));
      more.appendChild(icon('arrow'));
      more.onclick = function () {
        G.timelineFull = true;
        MaxBridge.hapticSelect();
        buildTimeline();
      };
      tl.appendChild(more);
    }
  }

  /**
   * Пауза «время идёт» перед следующим решением.
   *
   * Ленту больше не прокручиваем: у неё нет своей прокрутки, а дёргать
   * страницу под игроком нельзя — он в этот момент читает карточку.
   * Текущий месяц и так всегда виден: далёкие месяцы свёрнуты.
   */
  function scrollToMonth(m, done) {
    var tl = document.getElementById('timeline');
    if (tl && tl.classList) tl.classList.add('rushing');
    setTimeout(function () {
      if (tl && tl.classList) tl.classList.remove('rushing');
      MaxBridge.haptic('soft');
      if (done) done();
    }, 460);
  }

  /*
   *  Предварительная стоимость варианта
   *
   *  Игрок должен видеть, сколько денег стоит вариант, ДО того как выберет.
   *  Считается не в UI: копия состояния прогоняется через настоящий Engine.api,
   *  затем берётся разница. Поэтому цифры не могут разойтись с движком.
   *
   *  Жеребьёвки (gamble) и отложенные последствия (defer) НЕ выполняются:
   *  это скрытая часть механики, раскрывать её заранее нельзя.
   */

  function clonePlain(o, depth) {
    if (o === null || typeof o !== 'object') return o;
    if ((depth || 0) > 8) return null;
    if (Array.isArray(o)) {
      var arr = [];
      for (var i = 0; i < o.length; i++) arr.push(clonePlain(o[i], (depth || 0) + 1));
      return arr;
    }
    var r = {};
    for (var k in o) {
      if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
      var v = o[k];
      r[k] = (typeof v === 'function') ? v : clonePlain(v, (depth || 0) + 1);
    }
    return r;
  }

  function previewChoice(ch) {
    if (!ch || typeof ch.apply !== 'function' || !E.api) return null;
    var before = G.run.state;
    var s = clonePlain(before);
    if (!s) return null;

    var mock = {};
    Object.keys(E.api).forEach(function (k) { mock[k] = E.api[k]; });
    mock.gamble = function () { return null; };   // скрытое остаётся скрытым
    mock.peek = function () { return 0; };
    mock.defer = function () { };                 // последствия в будущем не раскрываем
    mock.schedule = function () { };              // и сюжетные повороты тоже

    /* Единственная обёртка на всю оценку: событие пишется вручную, и
       ошибка в его apply не должна ронять экран целиком. Но и молчать
       о ней нельзя — иначе строка цены просто исчезает, а почему,
       не знает никто. */
    try {
      ch.apply(s, mock, E);
    } catch (e) {
      Fail.report('Не удалось посчитать цену варианта «' + (ch.label || ch.id) + '»', e);
      return null;
    }

    var fb = before.flows, fa = s.flows;
    function fd(k) { return (fa[k] || 0) - (fb[k] || 0); }

    var spentNow = fd('fun') + fd('shocks') + fd('living') + fd('food') +
      fd('mandatory') + fd('invested') + fd('debtPaid') + fd('fees') + fd('interest');
    var borrowed = fd('borrowed');
    var earned = fd('income');
    var saved = fd('saved');

    var beforeIds = {};
    before.debts.forEach(function (d) { beforeIds[d.id] = d; });
    var newDebts = s.debts.filter(function (d) { return !beforeIds[d.id]; });

    var changedDebts = 0;
    s.debts.forEach(function (d) {
      var b = beforeIds[d.id];
      if (b && Math.abs(d.payment - b.payment) > 1) changedDebts += d.payment - b.payment;
    });

    var out = {
      spentNow: Math.round(spentNow),
      borrowed: Math.round(borrowed),
      earned: Math.round(earned),
      saved: Math.round(saved),
      newDebts: newDebts,
      paymentDelta: Math.round(changedDebts),
      income: Math.round(s.income - before.income),
      mandatory: Math.round(s.mandatory - before.mandatory),
      food: Math.round(s.foodBudget - before.foodBudget),
      subs: Math.round(E.subsTotal(s) - E.subsTotal(before)),
      autoSave: s.autoSave - before.autoSave,
      autoSaveAmount: Math.round((s.autoSave - before.autoSave) * before.income),
      living: Math.round((s.livingShare - before.livingShare) * before.income),
      assets: Math.round(E.assetsTotal(s) - E.assetsTotal(before)),
      debtPaid: Math.round(E.debtBalanceTotal(before) - E.debtBalanceTotal(s) +
        newDebts.reduce(function (a, d) { return a + d.balance; }, 0)),
      refused: (s.stats.creditRefused - before.stats.creditRefused) > 0,
      // Как решение сразу меняет состояние игрока. Отложенные последствия
      // и жеребьёвки сюда не входят — они остаются сюрпризом.
      calm: Math.round((s.calm || 0) - (before.calm || 0)),
      quality: Math.round((s.quality || 0) - (before.quality || 0)),
      energy: Math.round((s.energy || 0) - (before.energy || 0)),
      // Ответ банка: сколько просили и сколько на самом деле дадут.
      // Обращение опознаём по счётчику, а не по сравнению объектов:
      // копия состояния создаёт новый объект, и сравнение всегда было бы
      // истинным. Формула та же, что и в настоящем расчёте, поэтому
      // предупреждение не может разойтись с исходом.
      credit: (s.creditSeq || 0) !== (before.creditSeq || 0) ? s.lastCredit : null,
      // Состояние сразу после решения: главный вопрос игрока — «что у меня
      // останется», а не только «сколько это стоит».
      after: {
        cash: Math.round(s.cash),
        reserve: Math.round(s.reserve),
        free: freeMonthly(s)
      }
    };
    return out;
  }

  /** Строит строку конкретики под вариантом решения. */
  function buildCostLine(ch) {
    var p = previewChoice(ch);
    if (!p) return null;

    var row = el('div', 'choice-cost');
    var items = [];

    function add(text, cls, ic) { items.push({ text: text, cls: cls || '', ic: ic }); }

    /* Ответ банка — первым, до всех остальных цифр.
       Раньше игрок выбирал «взять кредит», банк отказывал по рейтингу,
       и не происходило ничего: ни денег, ни долга, ни объяснения.
       Теперь отказ и урезанная сумма видны ещё до выбора — а заодно
       это и есть тот самый урок про кредитный рейтинг. */
    if (p.credit && p.credit.refused) {
      add(p.credit.limit > 0
        ? 'банк откажет: одобрят не больше ' + fmt(p.credit.limit) +
          ' при рейтинге ' + Math.round(G.run.state.creditScore)
        : 'банк откажет: с рейтингом ' + Math.round(G.run.state.creditScore) +
          ' кредит не дадут', 'out', 'alert');
    } else if (p.credit && p.credit.cut) {
      add('банк одобрит только ' + fmt(p.credit.given) + ' из ' + fmt(p.credit.asked),
          'debt', 'alert');
    }

    if (p.spentNow > 0) add('−' + fmt(p.spentNow) + ' сразу', 'out', 'wallet');
    if (p.borrowed > 0) add('+' + fmt(p.borrowed) + ' на руки', 'debt', 'coin');
    if (p.earned > 0) add('+' + fmt(p.earned) + ' разово', 'in', 'coin');
    if (p.saved > 0) add(fmt(p.saved) + ' в резерв', 'in', 'shield');
    if (p.debtPaid > 0) add('−' + fmt(p.debtPaid) + ' долга', 'in', 'check');
    if (p.assets > 0 && p.spentNow <= 0) add(fmt(p.assets) + ' во вложения', 'in', 'chart');

    p.newDebts.forEach(function (d) {
      var months = d.months || 0;
      var total = Math.round(d.payment * months);
      var over = Math.round(total - d.balance);
      var txt = fmt(Math.round(d.payment)) + '/мес × ' + months + ' мес';
      if (total > 0) txt += ' · всего ' + fmt(total);
      if (over > 500) txt += ' · переплата ' + fmt(over);
      add(txt, 'debt', 'clock');
    });

    if (p.paymentDelta !== 0 && !p.newDebts.length) {
      add('платёж по долгам ' + (p.paymentDelta > 0 ? '+' : '−') +
        fmt(Math.abs(p.paymentDelta)) + '/мес', p.paymentDelta > 0 ? 'debt' : 'in', 'clock');
    }
    if (p.income !== 0) {
      add('доход ' + (p.income > 0 ? '+' : '−') + fmt(Math.abs(p.income)) + '/мес',
        p.income > 0 ? 'in' : 'out', 'chart');
    }
    if (p.mandatory !== 0) {
      add('обязательные ' + (p.mandatory > 0 ? '+' : '−') + fmt(Math.abs(p.mandatory)) + '/мес',
        p.mandatory > 0 ? 'out' : 'in', 'alert');
    }
    if (p.food !== 0) {
      // Цвет — сравнение с тем, что тратится сейчас: дороже нынешнего
      // бюджета — красный, дешевле — зелёный. Разница подписана цифрой,
      // иначе непонятно, почему «С запасом» красный, а «Экономно» зелёный.
      // Разница меньше 1% бюджета — это округление пересчёта сумм, а не выбор
      var same = Math.abs(p.food) < Math.max(100, G.run.state.foodBudget * 0.01);
      add('продукты ' + fmt(Math.abs(G.run.state.foodBudget + p.food)) + '/мес · ' +
        (same ? 'как сейчас' : (p.food > 0 ? '+' : '−') + fmt(Math.abs(p.food)) + ' к сейчас'),
        same ? 'flat' : (p.food > 0 ? 'out' : 'in'), 'wallet');
    }
    if (p.subs !== 0) {
      add('подписки ' + (p.subs > 0 ? '+' : '−') + fmt(Math.abs(p.subs)) + '/мес',
        p.subs > 0 ? 'out' : 'in', 'refresh');
    }
    if (Math.abs(p.autoSave) > 0.001) {
      add('автоперевод ' + Math.round((G.run.state.autoSave + p.autoSave) * 100) + '% ≈ ' +
        fmt(Math.abs(Math.round((G.run.state.autoSave + p.autoSave) * G.run.state.income))) + '/мес',
        'in', 'shield');
    }
    if (p.living !== 0) {
      add('быт ' + (p.living > 0 ? '+' : '−') + fmt(Math.abs(p.living)) + '/мес',
        p.living > 0 ? 'out' : 'in', 'wallet');
    }

    if (!items.length) add('Без прямых денежных затрат', 'flat', 'check');

    items.slice(0, 4).forEach(function (it) {
      var c = el('span', 'cost ' + it.cls);
      if (it.ic) c.appendChild(icon(it.ic));
      c.appendChild(el('span', null, it.text));
      row.appendChild(c);
    });

    /* Влияние на состояние: спокойствие, жизнь, силы. Раньше вариант
       «без денежных затрат» выглядел так, будто ничего не меняет, хотя
       он двигал эти показатели — и игрок узнавал об этом только по
       панели справа уже после выбора. */
    // Только на «Начале» и «Развитии»: на сложных уровнях игрок должен
    // сам предвидеть, как решение скажется на самочувствии.
    var showState = !!(G.scenario && (G.scenario.level || 1) <= 2);
    [['calm', 'спокойствие', 'shield'], ['quality', 'жизнь', 'heart'], ['energy', 'силы', 'bolt']].forEach(function (k) {
      if (!showState) return;
      var d = p[k[0]];
      if (!d) return;
      var c = el('span', 'cost st ' + (d > 0 ? 'st-up' : 'st-down') + ' st-' + k[0]);
      c.appendChild(icon(k[2]));
      c.appendChild(el('span', null, k[1] + ' ' + (d > 0 ? '+' : '−') + Math.abs(d)));
      row.appendChild(c);
    });

    // Что останется после решения. Показываем только когда деньги
    // действительно двигаются — иначе строка была бы шумом.
    // В «Испытании» не показываем совсем: это единственная часть строки,
    // которая не называет цену, а делает за игрока вывод о его положении.
    var moves = hintsOn() && (p.spentNow > 0 || p.borrowed > 0 || p.earned > 0 || p.saved > 0 ||
      p.newDebts.length > 0 || p.income !== 0 || p.mandatory !== 0 ||
      p.subs !== 0 || p.food !== 0 || Math.abs(p.autoSave) > 0.001 || p.living !== 0);
    if (moves) {
      var st = G.run.state;
      var after = el('div', 'choice-after');
      after.appendChild(afterCell('останется на руках', fmt(p.after.cash), p.after.cash < 0));
      if (Math.round(p.after.reserve) !== Math.round(st.reserve)) {
        after.appendChild(el('i', 'ca-sep'));
        after.appendChild(afterCell('резерв', fmt(p.after.reserve), false));
      }
      if (p.after.free !== freeMonthly(st)) {
        after.appendChild(el('i', 'ca-sep'));
        after.appendChild(afterCell('свободно в месяц', fmt(p.after.free), p.after.free < 0));
      }
      row.appendChild(after);
    }
    return row;
  }

  function afterCell(lab, val, bad) { return labelValue('span', 'ca', 'span', 'ca-lab', 'ca-val', lab, val, bad ? 'bad' : ''); }

  /*
   *  БИРЖА И ПОРТФЕЛЬ
   *
   *  Игрок может покупать и продавать в любой месяц, а не только когда
   *  выпало событие про вложения. Это принципиально: половина ошибок
   *  с деньгами делается не в момент предложения, а между ними.
   *
   *  Сделка записывается в тот же поток, что и решения, с пометкой
   *  «сколько решений было принято до неё». Движок вставляет её ровно
   *  в это место при пересчёте партии, поэтому цена сделки совпадает
   *  с той, что игрок видел на экране.
   */

  /** Сколько решений принято к этому моменту — позиция сделки в потоке. */
  function tradeAfter() {
    var n = 0;
    G.choices.forEach(function (c) { if (!c.type) n++; });
    return n;
  }

  function instrumentById(id) { return findIn(C.instruments || [], 'id', id); }

  function riskLabel(r) {
    var labels = C.riskLabels || [];
    return labels[r] || '—';
  }

  /** Цена инструмента в текущем месяце партии. */
  function instPrice(id, month) {
    var st = G.run.state;
    return E.priceAt(st.scenarioId, G.seed, id, month == null ? st.month : month);
  }

  /*
   *  Свечной график
   *
   *  Движок считает одну цену на месяц — этого достаточно для сделок,
   *  но не для графика: свеча требует открытия, максимума, минимума
   *  и закрытия. Промежуточные точки достраиваются здесь, детерминированно
   *  из того же seed. Это ТОЛЬКО отображение: сделки по-прежнему проходят
   *  по месячной цене движка, поэтому «внутри месяца» ничего не купить.
   */

  /* Точек внутри месяца. Их восемь, а не четыре, по одной причине: из двух
     точек свеча получиться не может. При коротком окне на свечу приходилось
     ровно две точки, и тогда открытие совпадало с минимумом, а закрытие с
     максимумом — тени исчезали, и график превращался в ряд голых
     прямоугольников. Восемь точек дают тень при любом периоде. */
  var STEPS_PER_MONTH = 8;

  function subNoise(instId, m, w) {
    var h = E.hashSeed(String(G.seed) + '|' + instId + '|' + m + '|' + w);
    return E.mulberry32(h)() * 2 - 1;
  }

  /** Цены с шагом в четверть месяца от fromMonth до toMonth включительно. */
  function subPrices(instId, fromMonth, toMonth) {
    var inst = instrumentById(instId);
    /* Размах внутри периода. Он и рисует тени свечей: при слишком малом
       значении свеча превращалась в голый прямоугольник без теней, и
       график терял половину смысла — по тени видно, куда цену дёргало
       внутри месяца. Небольшая добавка держит тень заметной даже у самых
       спокойных бумаг. */
    var wiggle = inst ? Math.min(0.5, (inst.vol || 0) * 0.95 + 0.005) : 0;
    var out = [];
    for (var m = Math.max(0, fromMonth); m <= toMonth; m++) {
      var prev = instPrice(instId, Math.max(0, m - 1));
      var now = instPrice(instId, m);
      for (var w = 0; w < STEPS_PER_MONTH; w++) {
        var t = (w + 1) / STEPS_PER_MONTH;
        var base = prev + (now - prev) * t;
        // Последняя точка месяца — ровно цена движка: график и сделка сходятся.
        var v = (w === STEPS_PER_MONTH - 1) ? now : base * (1 + wiggle * subNoise(instId, m, w));
        out.push(Math.max(base * 0.2, v));
      }
    }
    return out;
  }

  /**
   * Сворачивает точки в свечи: открытие, максимум, минимум, закрытие.
   * Вместе со свечой запоминается месяц, к которому она относится, —
   * иначе подсказке нечего сказать о том, КОГДА это было.
   */
  function toCandles(points, target, fromMonth) {
    var n = points.length;
    if (!n) return [];
    /* Не меньше четырёх точек на свечу: из двух точек тени не получится
       ни при каком периоде. */
    var per = Math.max(4, Math.ceil(n / (target || 42)));
    var out = [];
    for (var i = 0; i < n; i += per) {
      var chunk = points.slice(i, i + per);
      if (!chunk.length) break;
      out.push({
        o: chunk[0],
        c: chunk[chunk.length - 1],
        h: Math.max.apply(null, chunk),
        l: Math.min.apply(null, chunk),
        m: (fromMonth || 0) + Math.floor((i + chunk.length - 1) / STEPS_PER_MONTH)
      });
    }
    return out;
  }
  /** Изменение цены за последние n месяцев, в долях. */
  function instChange(id, back) {
    var st = G.run.state;
    var now = st.month;
    var from = Math.max(0, now - (back || 12));
    var a = instPrice(id, from), b = instPrice(id, now);
    if (!(a > 0)) return 0;
    return b / a - 1;
  }

  function fmtUnits(inst, units) {
    if (units >= 1000) return Math.round(units).toLocaleString('ru-RU').replace(/ /g, ' ');
    if (units >= 100) return units.toFixed(1);
    if (units >= 1) return units.toFixed(2);
    return units.toFixed(4);
  }

  /** Цена бумаги: у дешёвых инструментов копейки имеют значение. */
  function fmtPrice(x) {
    if (Math.abs(x) >= 100) return fmt(Math.round(x));
    var v = Math.round(x * 100) / 100;
    return v.toFixed(2).replace('.', ',') + ' ₽';
  }

  function fmtPct(x) {
    return (x >= 0 ? '+' : '−') + (Math.abs(x) * 100).toFixed(1) + '%';
  }

  /**
   * Выполнить сделку. Партия пересчитывается целиком — это дешевле, чем
   * держать отдельную ветку состояния, и гарантирует, что портфель
   * не разойдётся с движком.
   */
  function doTrade(t) {
    t.type = 'trade';
    t.after = tradeAfter();
    t.month = G.run.state.month;
    G.choices.push(t);
    recompute();
    Current.save();
    updateHud();
    buildTimeline();
    buildMonthStrip();
    refreshWallet();
    refreshPortfolio();
    // Стоимость вариантов на открытой карте считается от наличных,
    // а они только что изменились — пересобираем строки цены.
    if (G.openSheet && G.openSheet.stage === 'choices') {
      showChoices(G.openSheet.ev, G.openSheet.body, G.openSheet.overlay);
    }
    MaxBridge.haptic('rigid');
  }

  function canTrade() {
    return G.screen === 'game' && G.run && !G.run.finished;
  }

  /**
   * «Испытание» проходит без подсказок интерфейса.
   *
   * Граница проходит между ЦЕНОЙ и ВЫВОДОМ.
   *
   * Цена остаётся всегда: сколько спишется сразу, какой платёж и на какой срок,
   * сколько выйдет всего и сколько из этого переплата, как изменятся доход,
   * обязательные расходы и подписки. Это условия предложения — их в жизни
   * тоже видно, и прятать их значило бы заставлять угадывать вслепую.
   *
   * Скрывается вывод — то, что игра считает за игрока: каким станет остаток
   * на руках и сколько после этого останется свободных денег в месяц, сводка
   * положения на карточке, запас резерва в месяцах и поясняющие реплики.
   * Эту арифметику в «Испытании» игрок делает сам.
   */
  function hintsOn() {
    var lvl = G.scenario ? G.scenario.level : G.level;
    return lvl < 3;
  }

  /*
   *  КОШЕЛЁК: резерв и досрочное погашение
   *
   *  Раньше распоряжаться резервом и гасить долг можно было только тогда,
   *  когда об этом спросило событие. Это неверно по сути: и то, и другое —
   *  решения, которые в жизни принимают когда захотят, а не по расписанию.
   */

  /*
   * Каркас панели правой колонки: заголовок с подписью и пустое тело.
   * Наполняют его потом refreshWallet и refreshPortfolio — по id.
   */
  function buildSidePanel(id, title, subId, bodyId) {
    var box = el('section', id);
    box.id = id;
    var head = el('div', 'panel-label');
    head.appendChild(el('span', null, title));
    var sub = el('span', 'panel-sub');
    sub.id = subId;
    head.appendChild(sub);
    box.appendChild(head);
    var body = el('div', bodyId);
    body.id = bodyId;
    box.appendChild(body);
    return box;
  }

  function buildWalletPanel() { return buildSidePanel('wallet-panel', 'Кошелёк', 'wl-cash', 'wl-body'); }

  function refreshWallet() {
    var body = document.getElementById('wl-body');
    if (!body) return;
    var st = G.run.state;
    var cashNode = document.getElementById('wl-cash');
    if (cashNode) cashNode.textContent = fmt(Math.round(st.cash)) + ' на счету';

    body.innerHTML = '';

    /* --- Резерв --- */
    var res = el('div', 'wl-row');
    var rTop = el('div', 'wl-top');
    var rName = el('span', 'wl-name');
    rName.appendChild(icon('shield'));
    rName.appendChild(el('span', null, 'Резерв'));
    rTop.appendChild(rName);
    var rv = el('span', 'wl-val', fmt(Math.round(st.reserve)));
    rTop.appendChild(rv);
    res.appendChild(rTop);
    if (hintsOn()) {
      res.appendChild(el('div', 'wl-hint',
        E.reserveMonths(st).toFixed(1) + ' месяца обязательных расходов'));
    }

    var rActs = el('div', 'wl-acts');
    var toRes = el('button', 'wl-act');
    toRes.appendChild(icon('plus'));
    toRes.appendChild(el('span', null, 'Отложить'));
    toRes.disabled = !canTrade() || st.cash < 500;
    toRes.onclick = function () {
      openAmountForm(res, {
        title: 'Отложить в резерв',
        min: 500, max: Math.floor(st.cash),
        hint: 'Деньги останутся вашими, но перестанут быть «свободными».',
        confirm: 'Отложить',
        onDone: function (amount) { doTrade({ op: 'toReserve', amount: amount }); refreshWallet(); }
      });
    };
    rActs.appendChild(toRes);

    var fromRes = el('button', 'wl-act');
    fromRes.appendChild(icon('minus'));
    fromRes.appendChild(el('span', null, 'Снять'));
    fromRes.disabled = !canTrade() || st.reserve < 500;
    fromRes.onclick = function () {
      openAmountForm(res, {
        title: 'Снять из резерва',
        min: 500, max: Math.floor(st.reserve),
        hint: 'Резерв для того и нужен. Но каждый раз стоит спросить: это та самая ситуация?',
        confirm: 'Снять',
        onDone: function (amount) { doTrade({ op: 'fromReserve', amount: amount }); refreshWallet(); }
      });
    };
    rActs.appendChild(fromRes);
    res.appendChild(rActs);
    body.appendChild(res);

    /* --- Долги --- */
    // Долг, погашенный до копейки, движок убирает в начале следующего
    // месяца. До этого он висел в кошельке с нулём — выглядело как баг.
    var debts = (st.debts || []).filter(function (d) { return d.balance >= 1; });
    if (debts.length) {
      debts.forEach(function (d) {
        var row = el('div', 'wl-row debt');
        var top = el('div', 'wl-top');
        var nm = el('span', 'wl-name');
        nm.appendChild(icon('alert'));
        nm.appendChild(el('span', null, d.label));
        top.appendChild(nm);
        top.appendChild(el('span', 'wl-val neg', fmt(Math.round(d.balance))));
        row.appendChild(top);
        row.appendChild(el('div', 'wl-hint',
          'платёж ' + fmt(Math.round(d.payment)) + '/мес · ставка ' +
          (E.monthlyToAnnual(d.monthlyRate) * 100).toFixed(1) + '% годовых'));

        var acts = el('div', 'wl-acts');
        var pay = el('button', 'wl-act strong');
        pay.appendChild(icon('check'));
        pay.appendChild(el('span', null, 'Погасить'));
        // Минимальный платёж — 500 ₽, но хвост меньше 500 ₽ гасится целиком
        var need = Math.min(500, Math.ceil(d.balance));
        pay.disabled = !canTrade() || (st.cash < need && st.reserve < 500);
        pay.onclick = function () {
          var maxCash = Math.min(Math.ceil(d.balance), Math.max(0, Math.floor(st.cash)));
          openAmountForm(row, {
            title: 'Погасить: ' + d.label,
            min: Math.min(500, maxCash || 500),
            max: Math.max(Math.min(500, maxCash), maxCash),
            // «Весь долг» гасит остаток до копейки, а не округлённую сумму:
            // иначе оставались копейки, и кредит висел ещё месяц.
            // Движок округляет сумму вниз до рубля, поэтому остаток с копейками
            // гасим округлением вверх: лишнее движок не спишет, он берёт не больше долга.
            exact: Math.ceil(d.balance) <= st.cash ? Math.ceil(d.balance) : null,
            exactLabel: 'Весь долг',
            hint: 'Каждый досрочно погашенный рубль убирает проценты, которые на него ещё начислялись бы.',
            confirm: 'Погасить',
            disabled: maxCash < need,
            disabledText: 'На счету нет свободных денег. Сначала снимите из резерва.',
            onDone: function (amount) { doTrade({ op: 'repay', amount: amount, debtId: d.id }); refreshWallet(); }
          });
        };
        acts.appendChild(pay);
        row.appendChild(acts);
        body.appendChild(row);
      });
    } else {
      var none = el('div', 'wl-empty');
      none.appendChild(icon('check'));
      none.appendChild(el('span', null, 'Долгов нет'));
      body.appendChild(none);
    }
  }

  /**
   * Универсальная форма «выбрать сумму». Используется и для резерва,
   * и для погашения долга: механика одна, меняются только подписи.
   */
  function openAmountForm(host, opt) {
    var old = host.querySelector ? host.querySelector('.amount-form') : null;
    if (old) { old.remove(); return; }
    var forms = document.querySelectorAll('.amount-form');
    if (forms) for (var i = 0; i < forms.length; i++) forms[i].remove();

    var form = el('div', 'amount-form');
    form.appendChild(el('div', 'af-title', opt.title));

    if (opt.disabled) {
      form.appendChild(el('div', 'af-hint', opt.disabledText || 'Действие сейчас недоступно'));
      var close0 = el('button', 'link-btn', 'Понятно');
      close0.onclick = function () { form.remove(); };
      form.appendChild(close0);
      host.appendChild(form);
      return;
    }

    var min = Math.max(1, Math.floor(opt.min));
    var max = Math.max(min, Math.floor(opt.max));
    var val = el('div', 'af-val');
    var slider = el('input');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(Math.max(100, Math.round((max - min) / 200 / 100) * 100 || 100));
    slider.value = String(Math.round((min + max) / 2));
    slider.className = 'fc-slider';
    slider.setAttribute('aria-label', opt.title);

    var amount = parseFloat(slider.value);
    var exact = false;   // сумма задана точно (поле или «весь долг»), а не ползунком
    var input = el('input', 'af-input');
    input.type = 'text';
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('aria-label', 'Сумма в рублях');
    /* Ползунок ходит шагами, и его крайнее правое положение — последний
       шаг, а не сам максимум: «до конца» оставалось несколько сотен
       рублей, а у кредита — копейки, и он висел ещё месяц. Поэтому
       правый край ползунка — это ровно максимум, а у долга — весь долг. */
    var stepN = parseFloat(slider.step) || 100;
    var topStop = min + Math.floor((max - min) / stepN) * stepN;
    function render(fromInput) {
      if (!exact) {
        var raw = parseFloat(slider.value) || min;
        amount = raw >= topStop ? max : Math.max(min, Math.min(max, Math.round(raw)));
        if (raw >= topStop && opt.exact != null && opt.exact >= max) amount = opt.exact;
      }
      val.textContent = fmt(amount);
      if (!fromInput) input.value = String(Math.round(amount));
    }
    slider.oninput = function () { exact = false; render(); MaxBridge.hapticSelect(); };
    input.oninput = function () {
      var v = parseFloat(String(input.value).replace(/[^\d]/g, ''));
      if (!(v > 0)) return;
      exact = true;
      amount = Math.max(min, Math.min(opt.exact != null ? Math.max(max, opt.exact) : max, v));
      if (opt.exact != null && amount >= Math.floor(opt.exact)) amount = opt.exact;
      slider.value = String(Math.min(max, amount));
      render(true);
    };

    form.appendChild(val);
    var inRow = el('label', 'af-in-row');
    inRow.appendChild(el('span', null, 'Сумма'));
    inRow.appendChild(input);
    inRow.appendChild(el('span', 'af-rub', '₽'));
    form.appendChild(inRow);
    form.appendChild(slider);
    var scale = el('div', 'fc-scale');
    scale.appendChild(el('span', null, fmt(min)));
    scale.appendChild(el('span', null, fmt(max)));
    form.appendChild(scale);

    var presets = el('div', 'bf-presets');
    [['Четверть', Math.round(max * .25)], ['Половина', Math.round(max * .5)],
     opt.exact != null ? [opt.exactLabel || 'Всё', opt.exact, true] : ['Всё', max]]
      .forEach(function (def) {
        if (def[1] < min) return;
        var b = el('button', 'bf-preset');
        b.appendChild(el('span', null, def[0]));
        b.onclick = function () {
          slider.value = String(Math.min(max, def[1]));
          exact = !!def[2];
          if (exact) amount = def[1];
          render(); MaxBridge.hapticSelect();
        };
        presets.appendChild(b);
      });
    form.appendChild(presets);

    if (opt.hint && hintsOn()) form.appendChild(el('div', 'af-hint', opt.hint));

    var go = el('button', 'primary-btn small');
    go.appendChild(el('span', null, opt.confirm || 'Подтвердить'));
    go.appendChild(icon('check'));
    go.onclick = function () { form.remove(); opt.onDone(amount); };
    form.appendChild(go);

    var cancel = el('button', 'link-btn', 'Отмена');
    cancel.onclick = function () { form.remove(); };
    form.appendChild(cancel);

    render();
    host.appendChild(form);
  }

  /* Панель портфеля в правой колонке */

  function buildPortfolioPanel() { return buildSidePanel('portfolio-panel', 'Портфель', 'pf-total', 'pf-body'); }

  function refreshPortfolio() {
    var body = document.getElementById('pf-body');
    if (!body) return;
    var st = G.run.state;
    var total = E.portfolioValue(st);

    var totalNode = document.getElementById('pf-total');
    if (totalNode) totalNode.textContent = total > 0 ? fmt(Math.round(total)) : 'пусто';

    var groot = document.getElementById('game-root');
    if (groot && groot.classList) {
      groot.classList.toggle('has-portfolio', !!(st.portfolio && st.portfolio.length));
    }

    body.innerHTML = '';

    if (!st.portfolio || !st.portfolio.length) {
      var empty = el('div', 'pf-empty');
      empty.appendChild(icon('trend', 'pf-empty-ic'));
      empty.appendChild(el('div', 'pf-empty-text',
        'Свободные деньги лежат без движения. Их можно вложить — или сознательно не вкладывать.'));
      body.appendChild(empty);
    } else {
      var list = el('div', 'pf-list');
      st.portfolio.forEach(function (h) {
        list.appendChild(buildHolding(h));
      });
      body.appendChild(list);

      var invested = st.portfolio.reduce(function (a, h) { return a + h.cost; }, 0);
      var pnl = total - invested;
      var sumRow = el('div', 'pf-sum' + (pnl >= 0 ? ' up' : ' down'));
      sumRow.appendChild(el('span', 'pf-sum-lab', 'Всего вложено ' + fmt(Math.round(invested))));
      sumRow.appendChild(el('span', 'pf-sum-val',
        (pnl >= 0 ? '+' : '−') + fmt(Math.abs(Math.round(pnl))).replace('−', '')));
      body.appendChild(sumRow);
    }

    var open = el('button', 'pf-open');
    open.appendChild(icon('briefcase'));
    open.appendChild(el('span', null, st.portfolio && st.portfolio.length ? 'Открыть биржу' : 'Перейти на биржу'));
    open.appendChild(icon('arrow'));
    open.disabled = !canTrade();
    open.onclick = function () { MaxBridge.haptic('light'); openExchange(); };
    body.appendChild(open);
  }

  function buildHolding(h) {
    var st = G.run.state;
    var inst = instrumentById(h.instId);
    if (!inst) return el('div');
    var value = E.holdingValue(st, h);
    var pnl = value - h.cost;
    var pct = h.cost > 0 ? pnl / h.cost : 0;

    var row = el('div', 'pf-row' + (pnl >= 0 ? ' up' : ' down'));
    var main = el('div', 'pf-main');
    main.appendChild(el('span', 'pf-name', inst.name));
    main.appendChild(el('span', 'pf-units', fmtUnits(inst, h.units) + ' ' + inst.unit +
      ' · куплено на ' + fmtShort(h.cost) + ' ₽'));
    row.appendChild(main);

    var right = el('div', 'pf-right');
    right.appendChild(el('span', 'pf-val', fmt(Math.round(value))));
    right.appendChild(el('span', 'pf-pnl', fmtPct(pct)));
    row.appendChild(right);

    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.onclick = function () {
      row.classList.toggle('open');
      MaxBridge.hapticSelect();
    };

    var acts = el('div', 'pf-acts');
    var half = el('button', 'pf-act');
    half.appendChild(el('span', null, 'Продать половину'));
    half.disabled = !canTrade();
    half.onclick = function (e) {
      if (e && e.stopPropagation) e.stopPropagation();
      doTrade({ op: 'sell', instId: h.instId, share: 0.5 });
    };
    acts.appendChild(half);
    var all = el('button', 'pf-act strong');
    all.appendChild(el('span', null, 'Продать всё'));
    all.disabled = !canTrade();
    all.onclick = function (e) {
      if (e && e.stopPropagation) e.stopPropagation();
      doTrade({ op: 'sell', instId: h.instId, share: 1 });
    };
    acts.appendChild(all);
    row.appendChild(acts);
    return row;
  }

  /* Модальное окно биржи */

  function openExchange() {
    if (!canTrade()) return;
    var st = G.run.state;

    var wrap = el('div', 'modal-wrap exchange-wrap');
    var m = el('div', 'modal exchange');

    var head = el('div', 'ex-head');
    var ht = el('div', 'ex-title');
    ht.appendChild(icon('briefcase'));
    ht.appendChild(el('span', null, 'Биржа'));
    head.appendChild(ht);
    var hm = el('div', 'ex-when', MONTHS_FULL[st.month % 12] + ' · год ' + (1 + Math.floor(st.month / 12)));
    head.appendChild(hm);
    var cash = el('div', 'ex-cash');
    cash.appendChild(el('span', 'ex-cash-lab', 'Свободные деньги'));
    var cashVal = el('strong', 'ex-cash-val', fmt(Math.round(st.cash)));
    cashVal.id = 'ex-cash-val';
    cash.appendChild(cashVal);
    head.appendChild(cash);
    var close = el('button', 'ex-close');
    close.setAttribute('aria-label', 'Закрыть биржу');
    close.appendChild(icon('close'));
    head.appendChild(close);
    m.appendChild(head);

    // Период графиков — общий для всех бумаг, как вкладки на бирже
    var periods = el('div', 'ex-periods');
    periods.setAttribute('role', 'tablist');
    EX_PERIODS.forEach(function (pd) {
      var b = el('button', 'ex-period' + (pd.id === G.exPeriod ? ' on' : ''), pd.label);
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', pd.id === G.exPeriod ? 'true' : 'false');
      b.onclick = function () {
        G.exPeriod = pd.id;
        MaxBridge.hapticSelect();
        var all = periods.children;
        for (var i = 0; i < all.length; i++) {
          all[i].classList.toggle('on', all[i] === b);
          all[i].setAttribute('aria-selected', all[i] === b ? 'true' : 'false');
        }
        refreshExchange();
      };
      periods.appendChild(b);
    });
    m.appendChild(periods);

    var scroller = el('div', 'ex-scroll');
    scroller.id = 'ex-scroll';
    m.appendChild(scroller);

    var note = el('div', 'ex-note');
    note.appendChild(icon('alert'));
    note.appendChild(el('span', null,
      'Все бумаги и монеты вымышлены. Комиссия брокера ' +
      ((E.TRADE_FEE || 0.003) * 100).toFixed(1).replace('.0', '') +
      '% берётся и при покупке, и при продаже.'));
    scroller.appendChild(note);

    renderExchangeBody(scroller);

    wrap.appendChild(m);
    var shutDone = false;
    function shut() {
      if (shutDone) return;
      shutDone = true;
      wrap.classList.remove('in');
      lockScroll(false);
      setTimeout(function () { wrap.remove(); }, 220);
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') shut(); }
    close.onclick = shut;
    wrap.onclick = function (e) { if (e.target === wrap) shut(); };
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    lockScroll(true);
    requestAnimationFrame(function () { wrap.classList.add('in'); });
  }

  function renderExchangeBody(scroller) {
    var st = G.run.state;
    // Всё после заметки пересобирается: после сделки цифры меняются везде.
    var old = document.getElementById('ex-content');
    if (old) old.remove();
    var content = el('div');
    content.id = 'ex-content';

    // Безрисковые деньги — первым делом: это ответ на вопрос «а куда
    // положить, чтобы не потерять», который иначе уводит в покупку бумаг.
    content.appendChild(buildSavingsCard());

    if (st.portfolio && st.portfolio.length) {
      content.appendChild(exSection('Ваши вложения'));
      // Сводка по всему портфелю: одна строка вместо складывания в уме.
      var value = E.portfolioValue(st);
      var cost = st.portfolio.reduce(function (a, h) { return a + h.cost; }, 0);
      var pnl = value - cost;
      var tot = el('div', 'ex-total' + (pnl >= 0 ? ' up' : ' down'));
      tot.appendChild(exCell('Вложено', fmt(Math.round(cost))));
      tot.appendChild(exCell('Стоит сейчас', fmt(Math.round(value))));
      tot.appendChild(exCell(pnl >= 0 ? 'Прибыль на бумаге' : 'Убыток на бумаге',
        (pnl >= 0 ? '+' : '−') + fmt(Math.abs(Math.round(pnl))).replace('−', ''),
        pnl >= 0 ? 'good' : 'bad'));
      tot.appendChild(exCell('Доля от капитала',
        (100 * value / Math.max(1, Math.abs(E.netWorth(st)))).toFixed(0) + '%'));
      content.appendChild(tot);
      var pos = el('div', 'ex-positions');
      st.portfolio.forEach(function (h) { pos.appendChild(buildExPosition(h)); });
      content.appendChild(pos);
    }

    content.appendChild(exSection('Что можно купить'));
    var groups = {};
    var order = [];
    (C.instruments || []).forEach(function (inst) {
      if (!groups[inst.group]) { groups[inst.group] = []; order.push(inst.group); }
      groups[inst.group].push(inst);
    });
    order.forEach(function (g) {
      content.appendChild(el('div', 'ex-group', g));
      groups[g].forEach(function (inst) { content.appendChild(buildExItem(inst)); });
    });

    scroller.appendChild(content);
  }

  function exSection(title) {
    return el('div', 'ex-section', title);
  }

  function refreshExchange() {
    var scroller = document.getElementById('ex-scroll');
    if (scroller) renderExchangeBody(scroller);
    var cv = document.getElementById('ex-cash-val');
    if (cv) cv.textContent = fmt(Math.round(G.run.state.cash));
  }

  function buildExPosition(h) {
    var st = G.run.state;
    var inst = instrumentById(h.instId);
    if (!inst) return el('div');
    var value = E.holdingValue(st, h);
    var pnl = value - h.cost;
    var pct = h.cost > 0 ? pnl / h.cost : 0;
    var avg = h.units > 0 ? h.cost / h.units : 0;

    var row = el('div', 'ex-pos' + (pnl >= 0 ? ' up' : ' down'));
    var top = el('div', 'exp-top');
    top.appendChild(el('span', 'exp-name', inst.name));
    top.appendChild(el('span', 'exp-pct', fmtPct(pct)));
    row.appendChild(top);

    var grid = el('div', 'exp-grid');
    grid.appendChild(exCell('Куплено', fmtUnits(inst, h.units) + ' ' + inst.unit));
    grid.appendChild(exCell('Средняя цена', fmtPrice(avg)));
    grid.appendChild(exCell('Цена сейчас', fmtPrice(instPrice(h.instId))));
    grid.appendChild(exCell('Стоит сейчас', fmt(Math.round(value))));
    grid.appendChild(exCell(pnl >= 0 ? 'Прибыль на бумаге' : 'Убыток на бумаге',
      (pnl >= 0 ? '+' : '−') + fmt(Math.abs(Math.round(pnl))).replace('−', ''), pnl >= 0 ? 'good' : 'bad'));
    row.appendChild(grid);

    if (hintsOn()) {
      row.appendChild(el('div', 'exp-hint',
        pnl >= 0
          ? 'Пока бумага не продана, это не деньги: цена может вернуться назад.'
          : 'Убыток становится настоящим только в момент продажи — но и ждать можно бесконечно.'));
    }

    var acts = el('div', 'exp-acts');
    [['Продать четверть', .25], ['Продать половину', .5], ['Продать всё', 1]].forEach(function (def) {
      var b = el('button', 'ghost-btn small' + (def[1] === 1 ? ' danger' : ''));
      b.appendChild(el('span', null, def[0]));
      b.onclick = function () {
        doTrade({ op: 'sell', instId: h.instId, share: def[1] });
        refreshExchange();
      };
      acts.appendChild(b);
    });
    row.appendChild(acts);
    return row;
  }

  function exCell(lab, val, mod) { return labelValue('div', 'exp-cell', 'span', 'expc-lab', 'expc-val', lab, val, mod); }

  /** Период графика: сколько месяцев показываем. */
  var EX_PERIODS = [
    { id: '6m', label: '6М', months: 6 },
    { id: '1y', label: '1Г', months: 12 },
    { id: '3y', label: '3Г', months: 36 },
    { id: 'all', label: 'Всё', months: 999 }
  ];

  function exPeriod() {
    var p = EX_PERIODS.filter(function (x) { return x.id === G.exPeriod; })[0];
    return p || EX_PERIODS[1];
  }

  function buildExItem(inst) {
    var st = G.run.state;
    var px = instPrice(inst.id);
    var per = exPeriod();
    var back = Math.max(1, Math.min(per.months, st.month));
    var change = st.month > 0 ? instChange(inst.id, back) : 0;
    var up = change >= 0;

    var item = el('div', 'ex-item' + (up ? ' up' : ' down'));

    var head = el('div', 'exi-head');
    var nameWrap = el('div', 'exi-name-wrap');
    nameWrap.appendChild(el('span', 'exi-name', inst.name));
    nameWrap.appendChild(el('span', 'exi-ticker', inst.ticker));
    head.appendChild(nameWrap);
    item.appendChild(head);

    /* Цена крупно и отдельной строкой, а под ней — изменение за период,
       как в биржевом приложении. Раньше цена жила в правом верхнем углу
       мелким текстом: главное число карточки читалось последним. */
    var priceBox = el('div', 'exi-price');
    priceBox.appendChild(el('span', 'exip-val', fmtPrice(px)));
    if (st.month > 0) {
      var was = instPrice(inst.id, Math.max(0, st.month - back));
      var chg = el('span', 'exip-chg ' + (up ? 'up' : 'down'));
      chg.appendChild(icon(up ? 'trend' : 'trendDown'));
      chg.appendChild(el('span', 'exip-pct', fmtPct(change)));
      chg.appendChild(el('span', 'exip-abs',
        (px - was >= 0 ? '+' : '−') + fmtPrice(Math.abs(px - was))));
      chg.appendChild(el('span', 'exip-per', per.label));
      priceBox.appendChild(chg);
    }
    item.appendChild(priceBox);

    item.appendChild(el('div', 'exi-desc', inst.short));

    // Риск показан рядом с ценой, а не спрятан в описании: это второе
    // число, по которому бумаги вообще сравнивают.
    var riskRow = el('div', 'exi-risk r' + (inst.risk || 0));
    riskRow.appendChild(el('span', 'exir-lab', 'Риск'));
    var meter = el('span', 'exir-meter');
    for (var rk = 0; rk < 6; rk++) {
      meter.appendChild(el('i', rk < (inst.risk || 0) ? 'on' : null));
    }
    riskRow.appendChild(meter);
    riskRow.appendChild(el('span', 'exir-val', riskLabel(inst.risk || 0)));
    item.appendChild(riskRow);

    item.appendChild(buildCandleChart(inst.id, back));

    var desc = el('div', 'exi-full', inst.text);
    desc.style.display = 'none';

    var foot = el('div', 'exi-foot');
    var more = el('button', 'exi-more');
    more.appendChild(icon('help'));
    more.appendChild(el('span', null, 'Что это'));
    more.onclick = function () {
      var open = desc.style.display !== 'none';
      desc.style.display = open ? 'none' : 'block';
      more.classList.toggle('on', !open);
    };
    foot.appendChild(more);

    var buyWrap = el('div', 'exi-buy');
    var affordable = st.cash >= (inst.min || 1000);
    var openBtn = el('button', 'primary-btn small');
    openBtn.appendChild(icon('plus'));
    openBtn.appendChild(el('span', null, affordable ? 'Купить' : 'Не хватает денег'));
    openBtn.disabled = !affordable;
    openBtn.onclick = function () {
      buyWrap.innerHTML = '';
      foot.classList.add('open');
      buyWrap.appendChild(buildBuyForm(inst));
      MaxBridge.hapticSelect();
    };
    buyWrap.appendChild(openBtn);
    foot.appendChild(buyWrap);

    item.appendChild(foot);
    item.appendChild(desc);

    return item;
  }

  /** Форма покупки: сумма, что за неё дадут и сколько возьмёт брокер. */
  function buildBuyForm(inst) {
    var st = G.run.state;
    var min = inst.min || 1000;
    var max = Math.floor(st.cash);
    var form = el('div', 'buy-form');

    var amount = Math.min(max, Math.max(min, Math.round(max * 0.25 / 500) * 500));

    var val = el('div', 'bf-val');
    var calc = el('div', 'bf-calc');

    var slider = el('input');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.step = '500';
    slider.value = String(amount);
    slider.className = 'fc-slider bf-slider';
    slider.setAttribute('aria-label', 'Сумма покупки');

    function render() {
      amount = Math.max(min, Math.min(max, parseFloat(slider.value) || min));
      val.textContent = fmt(amount);
      var fee = Math.round(amount * (E.TRADE_FEE || 0.003));
      var px = instPrice(inst.id);
      var units = px > 0 ? (amount - fee) / px : 0;
      calc.innerHTML = '';
      calc.appendChild(bfRow('Получите', fmtUnits(inst, units) + ' ' + inst.unit));
      calc.appendChild(bfRow('Комиссия брокера', fmt(fee)));
      calc.appendChild(bfRow('Останется наличными', fmt(Math.round(st.cash - amount)),
        st.cash - amount < 0 ? 'bad' : null));
    }
    slider.oninput = function () { render(); MaxBridge.hapticSelect(); };

    var presets = el('div', 'bf-presets');
    [['5 000', 5000], ['10 000', 10000], ['25 000', 25000], ['Четверть', Math.round(max * .25)], ['Половина', Math.round(max * .5)]]
      .forEach(function (def) {
        if (def[1] < min || def[1] > max) return;
        var b = el('button', 'bf-preset');
        b.appendChild(el('span', null, def[0]));
        b.onclick = function () { slider.value = String(def[1]); render(); MaxBridge.hapticSelect(); };
        presets.appendChild(b);
      });

    form.appendChild(el('div', 'bf-lab', 'Сколько вложить'));
    form.appendChild(val);
    form.appendChild(slider);
    var scale = el('div', 'fc-scale');
    scale.appendChild(el('span', null, fmt(min)));
    scale.appendChild(el('span', null, fmt(max)));
    form.appendChild(scale);
    if (presets.children && presets.children.length) form.appendChild(presets);
    form.appendChild(calc);

    var go = el('button', 'primary-btn');
    go.appendChild(el('span', null, 'Купить'));
    go.appendChild(icon('check'));
    go.onclick = function () {
      doTrade({ op: 'buy', instId: inst.id, amount: amount });
      refreshExchange();
    };
    form.appendChild(go);

    var cancel = el('button', 'link-btn', 'Отмена');
    cancel.onclick = function () {
      var wrap = form.parentNode;
      if (!wrap) return;
      wrap.innerHTML = '';
      var again = el('button', 'primary-btn small');
      again.appendChild(icon('plus'));
      again.appendChild(el('span', null, 'Купить'));
      again.onclick = function () { wrap.innerHTML = ''; wrap.appendChild(buildBuyForm(inst)); };
      wrap.appendChild(again);
      if (wrap.parentNode && wrap.parentNode.classList) wrap.parentNode.classList.remove('open');
    };
    form.appendChild(cancel);

    render();
    return form;
  }

  function bfRow(lab, value, mod) { return labelValue('div', 'bf-row', 'span', 'bf-row-lab', 'bf-row-val', lab, value, mod); }

  /** График цены инструмента от начала партии до текущего месяца. */
  /** Подпись на ценовой шкале: без потери точности на узком диапазоне. */
  function axisLabel(v) {
    var a = Math.abs(v);
    if (a >= 100000) return Math.round(v / 1000) + 'к';
    if (a >= 10000) return (v / 1000).toFixed(1).replace('.', ',') + 'к';
    if (a >= 100) return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    if (a >= 10) return v.toFixed(1).replace('.', ',');
    return v.toFixed(2).replace('.', ',');
  }

  /**
   * Свечной график цены — в том виде, в каком его рисуют биржевые
   * приложения: только свечи на чистом фоне.
   *
   * Что убрано и почему: заливка под линией закрытий и сама эта линия
   * перекрывали свечи и мешали читать тени, а рамка ценовой шкалы
   * съедала ширину. Осталось ровно то, по чему график и читают:
   *  - свечи: зелёная — период закрылся выше открытия, красная — ниже,
   *    тень показывает размах внутри периода;
   *  - редкая пунктирная сетка и цены справа, за пределами поля свечей;
   *  - линия текущей цены с ярлыком её цвета — сразу видно, где «сейчас»;
   *  - время только по краям: начало и конец отрезка;
   *  - наведение: перекрестье, подсветка свечи и подсказка с открытием,
   *    максимумом, минимумом и закрытием.
   */
  function buildCandleChart(instId, back) {
    var st = G.run.state;
    var wrap = el('div', 'exi-chart');
    if (st.month < 1) {
      wrap.appendChild(el('div', 'chart-empty', 'История появится со второго месяца'));
      return wrap;
    }
    var from = Math.max(0, st.month - back);
    var pts = subPrices(instId, from, st.month);
    var candles = toCandles(pts, 40, from);
    if (candles.length < 2) {
      wrap.appendChild(el('div', 'chart-empty', 'Данных пока мало'));
      return wrap;
    }

    var hi = Math.max.apply(null, candles.map(function (c) { return c.h; }));
    var lo = Math.min.apply(null, candles.map(function (c) { return c.l; }));
    if (hi - lo < 1e-9) { hi = lo * 1.02 + 1; lo = lo * 0.98; }
    var pad = (hi - lo) * 0.12;
    hi += pad; lo -= pad;

    /* Как на биржах (Binance, Bybit): у свечи постоянный шаг, новые свечи
       прижаты к правому краю, а слева остаётся пустое место, пока истории
       мало. Раньше четыре свечи растягивались на всю ширину и стояли
       далеко друг от друга — график выглядел пустым и странным.
       На телефоне холст уже, чтобы подписи не мельчали при сжатии. */
    var narrow = feature(function () { return window.matchMedia('(max-width: 720px)').matches; }, false);
    var W = narrow ? 360 : 620, H = narrow ? 200 : 220, padR = narrow ? 50 : 62, padB = 20, padT = 10;
    var innerW = W - padR - 6;
    var SLOTS = narrow ? 28 : 40;
    var step = innerW / Math.max(candles.length, SLOTS);
    var bodyW = Math.max(2.2, Math.min(14, step * 0.72));
    var last = candles[candles.length - 1].c;
    var rising = last >= candles[0].o;
    var shift = innerW - step * candles.length;

    function X(i) { return shift + step * (i + 0.5); }
    function Y(v) { return padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo)); }

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      'class': 'candle-svg' + (rising ? ' up' : ' down'),
      role: 'img',
      'aria-label': 'График цены за выбранный период'
    });

    // Сетка и цены справа
    [0, 0.25, 0.5, 0.75, 1].forEach(function (t) {
      var v = lo + (hi - lo) * (1 - t);
      var y = Y(v);
      svg.appendChild(svgEl('line', {
        x1: 0, x2: innerW, y1: y.toFixed(1), y2: y.toFixed(1), 'class': 'candle-grid'
      }));
      // Подпись, которую закрыл бы ярлык текущей цены, не рисуем
      if (Math.abs(y - Y(last)) < 13) return;
      var tx = svgEl('text', { x: W - 6, y: (y + 3.6).toFixed(1), 'class': 'candle-axis' });
      tx.textContent = axisLabel(v);
      svg.appendChild(tx);
    });

    // Свечи
    candles.forEach(function (c, i) {
      var x = X(i);
      var cls = 'candle ' + (c.c >= c.o ? 'up' : 'down');
      svg.appendChild(svgEl('line', {
        x1: x.toFixed(1), x2: x.toFixed(1),
        y1: Y(c.h).toFixed(1), y2: Y(c.l).toFixed(1),
        'class': cls + ' wick'
      }));
      var top = Y(Math.max(c.o, c.c));
      var bot = Y(Math.min(c.o, c.c));
      svg.appendChild(svgEl('rect', {
        x: (x - bodyW / 2).toFixed(1), y: top.toFixed(1),
        width: bodyW.toFixed(1), height: Math.max(1.4, bot - top).toFixed(1),
        rx: 1,
        'class': cls + ' body'
      }));
    });

    // Время под свечами: три-четыре метки на месте реальных свечей
    var marks = Math.min(candles.length, narrow ? 3 : 4);
    var usedM = {}, prevX = -1e9;
    for (var q = marks - 1; q >= 0; q--) {
      var ci = marks === 1 ? candles.length - 1 :
        Math.round(q * (candles.length - 1) / (marks - 1));
      var c = candles[ci];
      var xx = X(ci);
      // Справа налево: самая свежая дата всегда видна, остальные — если
      // не налезают на соседнюю метку.
      if (usedM[c.m] || (prevX > -1e9 && prevX - xx < 46)) continue;
      usedM[c.m] = true;
      prevX = xx;
      var anchor = xx > innerW - 18 ? 'end' : (xx < 18 ? 'start' : 'middle');
      var t = svgEl('text', {
        x: Math.min(innerW, Math.max(0, xx)).toFixed(1),
        y: (H - 5).toFixed(1),
        'class': 'candle-time', 'text-anchor': anchor
      });
      t.textContent = MONTHS_SHORT[c.m % 12] + ' ' + (1 + Math.floor(c.m / 12));
      svg.appendChild(t);
    }

    // Текущая цена: пунктир по всей ширине и ярлык на шкале
    var ly = Y(last);
    svg.appendChild(svgEl('line', {
      x1: 0, x2: innerW, y1: ly.toFixed(1), y2: ly.toFixed(1), 'class': 'candle-last'
    }));
    var pill = svgEl('g', { 'class': 'candle-pill' });
    pill.appendChild(svgEl('rect', {
      x: (innerW + 3).toFixed(1), y: (ly - 8.5).toFixed(1),
      width: (padR - 6).toFixed(1), height: 17, rx: 3
    }));
    var pt = svgEl('text', { x: (W - 6).toFixed(1), y: (ly + 3.6).toFixed(1) });
    pt.textContent = axisLabel(last);
    pill.appendChild(pt);
    svg.appendChild(pill);

    /* Слой наведения */

    var hover = svgEl('g', { 'class': 'candle-hover' });
    var halo = svgEl('rect', { 'class': 'candle-halo', rx: 2 });
    var vline = svgEl('line', { x1: 0, x2: 0, y1: padT - 4, y2: H - padB + 2, 'class': 'candle-vline' });
    hover.appendChild(halo);
    hover.appendChild(vline);
    svg.appendChild(hover);

    wrap.appendChild(svg);

    var tip = el('div', 'cd-tip');
    tip.innerHTML =
      '<div class="cdt-when"></div>' +
      '<div class="cdt-row"><span>Открытие</span><b class="cdt-o"></b></div>' +
      '<div class="cdt-row"><span>Максимум</span><b class="cdt-h"></b></div>' +
      '<div class="cdt-row"><span>Минимум</span><b class="cdt-l"></b></div>' +
      '<div class="cdt-row close"><span>Закрытие</span><b class="cdt-c"></b></div>' +
      '<div class="cdt-delta"></div>';
    wrap.appendChild(tip);

    function candleAt(clientX) {
      var box = svg.getBoundingClientRect();
      if (!box.width) return null;
      var vx = (clientX - box.left) / box.width * W;
      var i = Math.floor((vx - shift) / step);
      return Math.max(0, Math.min(candles.length - 1, i));
    }

    function show(i) {
      var c = candles[i];
      var x = X(i);
      vline.setAttribute('x1', x.toFixed(1));
      vline.setAttribute('x2', x.toFixed(1));
      halo.setAttribute('x', (x - bodyW / 2 - 2.5).toFixed(1));
      halo.setAttribute('y', (Y(c.h) - 2.5).toFixed(1));
      halo.setAttribute('width', (bodyW + 5).toFixed(1));
      halo.setAttribute('height', Math.max(5, Y(c.l) - Y(c.h) + 5).toFixed(1));
      wrap.classList.add('live');

      var d = c.o > 0 ? c.c / c.o - 1 : 0;
      tip.querySelector('.cdt-when').textContent =
        MONTHS_FULL[c.m % 12] + ' · год ' + (1 + Math.floor(c.m / 12));
      tip.querySelector('.cdt-o').textContent = fmtPrice(c.o);
      tip.querySelector('.cdt-h').textContent = fmtPrice(c.h);
      tip.querySelector('.cdt-l').textContent = fmtPrice(c.l);
      tip.querySelector('.cdt-c').textContent = fmtPrice(c.c);
      var dl = tip.querySelector('.cdt-delta');
      dl.textContent = 'За период ' + fmtPct(d);
      dl.className = 'cdt-delta ' + (d >= 0 ? 'up' : 'down');

      var rel = x / W;
      tip.style.left = (rel * 100).toFixed(1) + '%';
      tip.classList.toggle('flip', rel > 0.55);
    }

    function hide() { wrap.classList.remove('live'); }

    svg.addEventListener('pointermove', function (e) {
      var i = candleAt(e.clientX);
      if (i != null) show(i);
    });
    svg.addEventListener('pointerdown', function (e) {
      var i = candleAt(e.clientX);
      if (i != null) show(i);
    });
    svg.addEventListener('pointerleave', hide);

    return wrap;
  }

  /*
   *  НАКОПИТЕЛЬНЫЙ СЧЁТ
   *
   *  На месте счёта раньше стоял «вклад» — бумага с нулевым колебанием
   *  цены. Её покупали один раз и получали бесконечный безрисковый доход:
   *  решения после этого ничего не решали. Счёт устроен как банковский и
   *  потому спорит сам с собой: повышенная ставка действует только на
   *  первые несколько сотен тысяч и только в месяц без снятий, а процент
   *  считается по минимальному остатку. Деньги остаются доступными в
   *  любой день — но за эту доступность приходится платить доходностью.
   */

  /** Сколько принесёт такой остаток за полный месяц — для прогноза «дальше». */
  function monthGainOn(balance, rates) {
    var top = Math.min(balance, rates.cap);
    var rest = Math.max(0, balance - top);
    function m(annual) { return Math.pow(1 + annual, 1 / 12) - 1; }
    return top * m(rates.boost) + rest * m(rates.base);
  }

  function buildSavingsCard() {
    var st = G.run.state;
    var acc = st.savings || { balance: 0, minMonth: 0, earned: 0, withdrew: false };
    var rates = E.savingsRates(st);
    var gain = E.savingsMonthGain(st);

    var card = el('section', 'sav-card' + (rates.boosted ? '' : ' plain'));

    var head = el('div', 'sav-head');
    var ttl = el('div', 'sav-title');
    ttl.appendChild(icon('shield'));
    ttl.appendChild(el('span', null, 'Накопительный счёт'));
    head.appendChild(ttl);
    head.appendChild(el('span', 'sav-rate',
      (rates.boost * 100).toFixed(0) + '% на первые ' + fmtShort(rates.cap) +
      ' · ' + (rates.base * 100).toFixed(1).replace('.', ',') + '% дальше'));
    card.appendChild(head);

    var sum = el('div', 'sav-sum');
    sum.appendChild(el('span', 'sav-bal', fmt(Math.round(acc.balance))));
    if (acc.earned > 0) {
      sum.appendChild(el('span', 'sav-earned', 'начислено за партию +' + fmt(Math.round(acc.earned))));
    }
    card.appendChild(sum);

    /* Состояние месяца: за что именно начислят процент и почему столько.
       Три разных случая, и каждый надо назвать своими словами — иначе
       «начислят 0 ₽» на счёте с деньгами выглядит как ошибка. */
    var fresh = acc.balance > 0 && acc.minMonth < acc.balance;
    var text, tone;
    if (!rates.boosted) {
      tone = 'warn';
      text = 'В этом месяце со счёта снимали, поэтому весь месяц пойдёт по базовой ставке: ' +
        'начислят около ' + fmt(gain) + '. С первого числа следующего месяца ставка снова повышенная.';
    } else if (acc.balance <= 0) {
      tone = 'ok';
      text = 'Повышенная ставка действует. Процент начисляется с того месяца, ' +
        'который деньги пролежали на счёте целиком.';
    } else if (fresh) {
      tone = 'ok';
      text = gain > 0
        ? 'За этот месяц начислят около ' + fmt(gain) + ': процент идёт по минимальному остатку, ' +
          'а пополнение середины месяца учтётся со следующего.'
        : 'Деньги легли на счёт в этом месяце, поэтому первый процент придёт по итогам следующего — ' +
          'около ' + fmt(Math.round(monthGainOn(acc.balance, rates))) + '.';
    } else {
      tone = 'ok';
      text = 'Повышенная ставка действует. В конце месяца начислят около ' + fmt(gain) + '.';
    }
    var stat = el('div', 'sav-state ' + tone);
    stat.appendChild(icon(tone === 'ok' ? 'check' : 'alert'));
    stat.appendChild(el('span', null, text));
    card.appendChild(stat);

    if (hintsOn()) {
      card.appendChild(el('div', 'sav-hint',
        'Процент считается по минимальному остатку за месяц: положить в последний день и получить ' +
        'за весь месяц не выйдет. Снять можно когда угодно и без потерь — кроме процента этого месяца.'));
    }

    var acts = el('div', 'sav-acts');
    var slot = el('div', 'sav-form');

    function opener(label, mode, cls, ic) {
      var b = el('button', cls);
      b.appendChild(icon(ic));
      b.appendChild(el('span', null, label));
      b.onclick = function () {
        var same = slot.getAttribute('data-mode') === mode;
        slot.innerHTML = '';
        slot.setAttribute('data-mode', same ? '' : mode);
        if (!same) slot.appendChild(buildSavingsForm(mode));
        MaxBridge.hapticSelect();
      };
      return b;
    }

    var canIn = st.cash >= 1000;
    var addBtn = opener('Пополнить', 'in', 'primary-btn small', 'plus');
    addBtn.disabled = !canIn;
    if (!canIn) addBtn.querySelector('span:last-child').textContent = 'Нечего вносить';
    acts.appendChild(addBtn);

    if (acc.balance >= 1) acts.appendChild(opener('Снять', 'out', 'ghost-btn small', 'minus'));
    card.appendChild(acts);
    card.appendChild(slot);
    return card;
  }

  /** Форма пополнения или снятия. Та же механика, что у формы покупки. */
  function buildSavingsForm(mode) {
    var st = G.run.state;
    var acc = st.savings || { balance: 0 };
    var into = mode === 'in';
    var max = Math.floor(into ? Math.max(0, st.cash) : acc.balance);
    var min = Math.min(1000, max);
    var form = el('div', 'buy-form');
    if (max < 1) {
      form.appendChild(el('div', 'bf-lab', into ? 'Свободных денег нет' : 'На счёте пусто'));
      return form;
    }

    var amount = Math.max(min, Math.round(max * 0.5 / 500) * 500);
    var val = el('div', 'bf-val');
    var calc = el('div', 'bf-calc');

    var slider = el('input');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.step = '500';
    slider.value = String(amount);
    slider.className = 'fc-slider bf-slider';
    slider.setAttribute('aria-label', into ? 'Сколько положить' : 'Сколько снять');

    function render() {
      amount = Math.max(min, Math.min(max, parseFloat(slider.value) || min));
      val.textContent = fmt(amount);
      var after = into ? acc.balance + amount : acc.balance - amount;
      calc.innerHTML = '';
      calc.appendChild(bfRow('Останется наличными',
        fmt(Math.round(into ? st.cash - amount : st.cash + amount))));
      calc.appendChild(bfRow('Будет на счёте', fmt(Math.round(after))));
      if (!into) {
        calc.appendChild(bfRow('Ставка этого месяца', 'базовая', 'bad'));
      }
    }
    slider.oninput = function () { render(); MaxBridge.hapticSelect(); };

    var presets = el('div', 'bf-presets');
    [['Четверть', Math.round(max * .25)], ['Половина', Math.round(max * .5)], ['Всё', max]]
      .forEach(function (def) {
        if (def[1] < min || def[1] > max) return;
        var b = el('button', 'bf-preset');
        b.appendChild(el('span', null, def[0]));
        b.onclick = function () { slider.value = String(def[1]); render(); MaxBridge.hapticSelect(); };
        presets.appendChild(b);
      });

    form.appendChild(el('div', 'bf-lab', into ? 'Сколько положить' : 'Сколько снять'));
    form.appendChild(val);
    form.appendChild(slider);
    var scale = el('div', 'fc-scale');
    scale.appendChild(el('span', null, fmt(min)));
    scale.appendChild(el('span', null, fmt(max)));
    form.appendChild(scale);
    form.appendChild(presets);
    form.appendChild(calc);

    var go = el('button', into ? 'primary-btn small' : 'ghost-btn small');
    go.appendChild(el('span', null, into ? 'Положить на счёт' : 'Снять со счёта'));
    go.onclick = function () {
      doTrade({ op: into ? 'saveIn' : 'saveOut', amount: amount });
      refreshExchange();
    };
    form.appendChild(go);

    render();
    return form;
  }

  /* Карта события — центральный компонент игры */

  function showEvent(ev) {
    var idle = document.getElementById('stage-idle');
    if (idle && idle.classList) idle.classList.add('hidden');

    var overlay = el('div', 'sheet-wrap');
    overlay.setAttribute('role', 'presentation');
    var sheet = el('section', 'sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'Финансовое решение: ' + ev.title);

    var kindLabel = kindName(ev);

    var head = el('div', 'sheet-head');
    var kindChip = el('span', 'kind kind-' + (ev.kind === 'scam' ? 'offer' : ev.kind));
    kindChip.appendChild(el('i', 'kind-dot'));
    kindChip.appendChild(el('span', null, kindLabel));
    head.appendChild(kindChip);
    // Межмесячные ситуации отмечены явно: игрок должен понимать, что это
    // не «событие месяца», а то, что просто случилось по дороге.
    if (ev.interstitial) head.appendChild(el('span', 'kind kind-inter', 'между делом'));
    var when = el('span', 'sheet-month');
    when.appendChild(icon('clock'));
    when.appendChild(el('span', null, MONTHS_FULL[ev.month % 12] + ' · год ' + (1 + Math.floor(ev.month / 12))));
    head.appendChild(when);
    sheet.appendChild(head);

    sheet.appendChild(el('h3', 'sheet-title', evalText(ev.title)));
    // Суммы в разных сценариях разные, и текст обязан называть те же числа,
    // которые спишет движок. Подстановку делает evalText.
    sheet.appendChild(el('p', 'sheet-text', evalText(ev.text)));

    // Контекст: с какими деньгами игрок подходит к решению.
    // В «Испытании» его нет — считать своё положение игрок должен сам.
    var st = G.run.state;
    if (hintsOn()) {
      var ctx = el('div', 'sheet-ctx');
      ctx.appendChild(ctxCell('На руках', fmt(st.cash), st.cash < 0 ? 'neg' : ''));
      ctx.appendChild(ctxCell('Резерв', fmt(st.reserve)));
      ctx.appendChild(ctxCell('Свободно в месяц', fmt(freeMonthly(st)), freeMonthly(st) < 0 ? 'neg' : ''));
      var dbt = E.debtBalanceTotal(st);
      if (dbt > 0) ctx.appendChild(ctxCell('Долг', fmt(dbt), 'neg'));
      sheet.appendChild(ctx);
    }

    var body = el('div', 'sheet-body');
    sheet.appendChild(body);

    // Ссылка на открытую карту: после сделки на бирже наличные меняются,
    // и строки стоимости вариантов нужно пересобрать.
    G.openSheet = { ev: ev, body: body, overlay: overlay, stage: 'forecast' };

    overlay.appendChild(sheet);
    var mount = document.getElementById('sheet-mount') || document.getElementById('game-root');
    var old = G.waitSheet;
    G.waitSheet = null;
    if (old && old.parentNode === mount) {
      // Высота перетекает из карточки ожидания в новую — без скачка.
      // Анимируется только min-height места под карточку: ничего не
      // обрезается (раньше overflow:hidden на время анимации срезал
      // низ новой карточки), а панели ниже плавно подъезжают.
      var h0 = old.getBoundingClientRect ? old.getBoundingClientRect().height : 0;
      old.remove();
      mount.appendChild(overlay);
      var h1 = overlay.getBoundingClientRect ? overlay.getBoundingClientRect().height : 0;
      if (h0 > h1 + 1 && mount.animate && !reducedMotion()) {
        mount.animate([{ minHeight: h0 + 'px' }, { minHeight: h1 + 'px' }],
          { duration: 460, easing: 'cubic-bezier(.22,1,.36,1)' });
      }
    } else {
      if (old && old.remove) old.remove();
      mount.appendChild(overlay);
    }
    requestAnimationFrame(function () {
      overlay.classList.add('in');
      revealSheet(overlay);
    });
    MaxBridge.haptic(ev.kind === 'shock' ? 'heavy' : 'medium');

    // Сначала прогноз, если он есть у события
    if (ev.forecast) {
      showForecast(ev, body, function () { showChoices(ev, body, overlay); });
    } else {
      showChoices(ev, body, overlay);
    }
  }

  /*
   *  ОЖИДАНИЕ МЕЖДУ ХОДАМИ
   *
   *  Раньше выбранная карточка улетала, место под ней схлопывалось, и
   *  всё, что ниже (жизнь, кошелёк, хроника), подпрыгивало вверх, а
   *  потом обратно — когда приходила следующая карточка. Теперь карточка
   *  держит свою высоту: текст и варианты гаснут, а посередине видимой
   *  её части — часы и серое «Подождите». Следующая карточка встаёт на
   *  то же место, и высота плавно перетекает в новую.
   */
  function holdSheet(overlay) {
    var sheet = overlay && overlay.children && overlay.children[0];
    if (!sheet || !sheet.getBoundingClientRect) return;
    var h = sheet.getBoundingClientRect().height;
    if (h) sheet.style.height = h + 'px';
    overlay.classList.add('waiting');
  }

  function waitSheet(overlay) {
    var sheet = overlay && overlay.children && overlay.children[0];
    if (!sheet) return;
    overlay.classList.add('waiting');
    sheet.innerHTML = '';
    sheet.setAttribute('aria-label', 'Подождите');
    var w = el('div', 'sheet-wait');
    w.setAttribute('role', 'status');
    w.appendChild(icon('clock'));
    w.appendChild(el('span', null, 'Подождите'));
    sheet.appendChild(w);
    G.waitSheet = overlay;
    // Надпись — посередине той части карточки, что видна на экране:
    // высокая карточка иначе прятала бы её за краем.
    function place() {
      if (!overlay.parentNode || G.waitSheet !== overlay) { window.removeEventListener('scroll', place); return; }
      var r = sheet.getBoundingClientRect();
      var top = stickyTop();
      var vt = Math.max(r.top, top), vb = Math.min(r.bottom, window.innerHeight);
      var c = (vb > vt ? (vt + vb) / 2 : (r.top + r.bottom) / 2) - r.top;
      w.style.top = Math.max(56, Math.min(r.height - 56, c)) + 'px';
    }
    feature(function () {
      place();
      window.addEventListener('scroll', place, { passive: true });
    });
  }

  /** Сколько сверху занято шапкой партии и прилипшей строкой состояния. */
  function stickyTop() {
    return feature(function () {
      var hud = document.querySelector('.hud');
      var top = hud ? hud.getBoundingClientRect().bottom : 0;
      var sp = document.getElementById('bars');
      if (sp && sp.classList.contains('stuck')) top = sp.getBoundingClientRect().bottom;
      return top + 12;
    }, 12);
  }

  /*
   *  СТРОКА СОСТОЯНИЯ ПРИЛИПАЕТ К ШАПКЕ
   *
   *  На телефоне свёрнутое состояние при прокрутке остаётся под шапкой:
   *  четыре числа всегда перед глазами. Пока строка прилипла, стрелка
   *  «развернуть» плавно уходит — разворачивать панель посреди ленты
   *  некуда. Вернулся наверх, строка встала на своё место — стрелка
   *  снова тут.
   */
  var statusStick = (function () {
    var raf = 0, bound = false;
    function sync() {
      raf = 0;
      var sp = document.getElementById('bars');
      if (!sp || !sp.getBoundingClientRect) return;
      var hud = document.querySelector('.hud');
      var hb = hud ? hud.getBoundingClientRect().height : 0;
      document.documentElement.style.setProperty('--hud-h', hb + 'px');
      var stuck = sp.classList.contains('collapsed') && window.scrollY > 2 &&
        sp.getBoundingClientRect().top <= hb + 12.5 &&
        getComputedStyle(sp).position === 'sticky';
      if (sp.classList.contains('stuck') !== stuck) sp.classList.toggle('stuck', stuck);
    }
    function schedule() { if (!raf) raf = requestAnimationFrame(function () { feature(sync); raf = 0; }); }
    return function () {
      feature(function () {
        if (!bound) {
          bound = true;
          window.addEventListener('scroll', schedule, { passive: true });
          window.addEventListener('resize', schedule);
        }
        schedule();
      });
    };
  })();

  /**
   * Новая карта решения появляется в потоке страницы, а не поверх неё.
   * Чтобы игрок не искал её глазами, страница сама подъезжает к карте —
   * но только если карта не видна целиком и игрок сейчас ничего не листает.
   * Прокрутку не отбираем: колесо в любой момент важнее нашей анимации.
   */
  function revealSheet(overlay) {
    var box = overlay.getBoundingClientRect();
    var hud = document.querySelector('.hud');
    var top = hud ? hud.getBoundingClientRect().height + 12 : 12;
    var spx = document.getElementById('bars');
    if (spx && spx.classList && spx.classList.contains('stuck')) top = stickyTop();
    if (box.top >= top && box.bottom <= window.innerHeight) return;
    var y = window.scrollY + box.top - top;
    /* На телефоне над карточкой стоит строка «Состояние». Раньше экран
       подтягивал к шапке саму карточку, и строка уезжала под шапку —
       выглядело так, будто карточка залезла под верхнюю панель. Если
       строка рядом, поднимаем экран только до неё: видно и состояние,
       и начало события. */
    var sp = document.getElementById('bars');
    if (sp && sp.getBoundingClientRect) {
      var sr = sp.getBoundingClientRect();
      if (sr.height && sr.top < box.top && box.top - sr.top < window.innerHeight * 0.4) {
        y = window.scrollY + sr.top - top;
      }
    }
    window.scrollTo({ top: Math.max(0, y), behavior: reducedMotion() ? 'auto' : 'smooth' });
  }

  /** Сколько денег остаётся в месяц после обязательных статей. */
  function freeMonthly(st) {
    return Math.round(st.income - st.mandatory - st.foodBudget -
      E.subsTotal(st) - E.debtPaymentsTotal(st) - st.income * st.livingShare);
  }

  function ctxCell(lab, val, mod) { return labelValue('div', 'sctx', 'span', 'sctx-lab', 'sctx-val', lab, val, mod); }

  function showForecast(ev, body, next) {
    body.innerHTML = '';
    var f = ev.forecast;
    var box = el('div', 'forecast');
    var step = el('div', 'event-step');
    step.appendChild(icon('spark'));
    step.appendChild(el('span', null, 'Сначала оцените ситуацию'));
    box.appendChild(step);
    box.appendChild(el('div', 'fc-q', evalText(f.question)));

    // Границы шкалы могут зависеть от сценария: если сумма кредита
    // пересчитана под доход, то и правильный ответ уезжает вместе с ней,
    // а на старой шкале его просто не выставить.
    var fMax = typeof f.max === 'function' ? f.max(E, G.run.state) : f.max;
    var fStep = typeof f.step === 'function' ? f.step(E, G.run.state) : f.step;

    var val = el('div', 'fc-val');
    var slider = el('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = String(fMax);
    slider.step = String(fStep);
    slider.value = String(Math.round(fMax / 4 / fStep) * fStep);
    slider.className = 'fc-slider';
    slider.setAttribute('aria-label', evalText(f.question));

    function show() {
      val.textContent = f.unit
        ? (parseFloat(slider.value).toFixed(fStep < 1 ? 1 : 0) + f.unit)
        : fmt(parseFloat(slider.value));
    }
    slider.oninput = function () { show(); MaxBridge.hapticSelect(); };
    show();

    box.appendChild(val);
    box.appendChild(slider);
    var scale = el('div', 'fc-scale');
    scale.appendChild(el('span', null, f.unit ? '0' + f.unit : fmt(0)));
    scale.appendChild(el('span', null, f.unit ? fMax + f.unit : fmt(fMax)));
    box.appendChild(scale);

    var btn = el('button', 'primary-btn');
    btn.appendChild(el('span', null, 'Это моя оценка'));
    btn.onclick = function () {
      var guess = parseFloat(slider.value);
      var actual = f.actual(E, G.run.state);
      var err = E.forecastError(guess, actual);
      G.forecastErrors.push(err);
      Store.addForecast(err);
      Current.save();
      MaxBridge.hapticNotify(err < 0.2 ? 'success' : 'warning');

      box.innerHTML = '';
      box.classList.add('revealed');
      var res = el('div', 'fc-result');
      var accurate = err < 0.2;
      var badge = el('div', 'fc-badge ' + (accurate ? 'good' : 'off'));
      badge.appendChild(icon(accurate ? 'check' : 'alert'));
      badge.appendChild(el('span', null, accurate ? 'близко' : 'мимо'));
      res.appendChild(badge);
      var cmp = el('div', 'fc-cmp');
      cmp.appendChild(fcRow('Ваша оценка', f.unit ? guess.toFixed(1) + f.unit : fmt(guess), false));
      cmp.appendChild(fcRow('На самом деле', f.unit ? actual.toFixed(1) + f.unit : fmt(actual), true));
      res.appendChild(cmp);
      res.appendChild(el('div', 'fc-reveal', f.reveal(E, G.run.state)));
      box.appendChild(res);

      var go = el('button', 'primary-btn');
      go.appendChild(el('span', null, 'Теперь решаю'));
      go.appendChild(icon('arrow'));
      go.onclick = function () { MaxBridge.haptic('light'); next(); };
      box.appendChild(go);
    };
    box.appendChild(btn);

    var skip = el('button', 'link-btn', 'Пропустить оценку');
    skip.onclick = function () { next(); };
    box.appendChild(skip);

    body.appendChild(box);
  }

  function fcRow(label, value, strong) { return labelValue('div', 'fc-row', 'span', 'fc-row-lab', 'fc-row-val', label, value, strong ? 'strong' : ''); }

  function showChoices(ev, body, overlay) {
    body.innerHTML = '';
    G.openSheet = { ev: ev, body: body, overlay: overlay, stage: 'choices' };

    var step = el('div', 'event-step');
    step.appendChild(icon('dice'));
    step.appendChild(el('span', null, 'Ваше решение'));
    body.appendChild(step);

    var list = el('div', 'choices');
    list.setAttribute('role', 'list');
    /* Показываем только то, что в этом состоянии действительно можно
       сделать: «закрыть часть долга» без долгов и «взять из резерва» при
       пустом резерве были решениями без последствий. Фильтр живёт в
       движке — тот же список видит и разбор «а если бы». */
    E.availableChoices(ev, G.run.state).forEach(function (ch, idx) {
      var b = el('button', 'choice');
      var chLabel = evalText(ch.label);
      var chSub = evalText(ch.sub);
      b.setAttribute('role', 'listitem');
      b.setAttribute('aria-label', 'Вариант ' + (idx + 1) + ': ' + chLabel + (chSub ? '. ' + chSub : ''));

      var lab = el('div', 'choice-label');
      // Горячая цифра: на ПК решения выбираются с клавиатуры.
      lab.appendChild(el('span', 'choice-key', String(idx + 1)));
      lab.appendChild(el('span', 'choice-text', chLabel));
      b.appendChild(lab);

      if (chSub) b.appendChild(el('div', 'choice-sub', chSub));

      // Конкретика денег: сколько это стоит прямо сейчас и что тянет за собой.
      // Показывается на всех уровнях — это цена, а не подсказка.
      // У мошенничества подсказок нет ни на каком уровне: цена «оплаты по
      // ссылке» и потеря спокойствия сразу выдали бы развод. Игрок решает
      // по тексту, как в жизни, а последствия видит уже после выбора.
      var cost = (ev.kind === 'scam' || ev.lesson) ? null : buildCostLine(ch);
      if (cost) b.appendChild(cost);

      var mark = el('span', 'choice-mark');
      mark.appendChild(icon('arrow'));
      b.appendChild(mark);

      b.onclick = function () {
        if (G.animating) return;
        G.animating = true;
        MaxBridge.haptic('rigid');
        b.classList.add('picked');
        // Карточка не исчезает: её содержимое гаснет, а на его месте
        // появляется «Подождите». Высота та же — страница не прыгает.
        holdSheet(overlay);
        setTimeout(function () {
          waitSheet(overlay);
          G.openSheet = null;
          // Замок снимает уже commitChoice — когда следующий ход окажется
          // на экране. Иначе между уходом карточки и появлением следующей
          // остаётся окно, в котором клик попадает в пустоту, а состояние
          // успевает уехать вперёд.
          commitChoice(ev, ch);
        }, 380);
      };
      list.appendChild(b);
    });
    body.appendChild(list);
  }

  function commitChoice(ev, ch) {
    G.choices.push({ eventId: ev.id, choiceId: ch.id });
    recompute();
    if (G.run.finished) Current.clear(); else Current.save();
    var learned = G.run.state.concepts;
    Store.learnAll(learned);
    updateHud();
    buildTimeline();
    buildMonthStrip();
    refreshWallet();
    refreshPortfolio();
    refreshLife();

    if (G.run.awaiting) {
      // Ход запоминаем сейчас, а не читаем из G в отложенном вызове:
      // за время проматывания ленты игрок мог выйти в меню или начать
      // партию заново, и тогда G.run.awaiting уже пуст.
      var next = G.run.awaiting;
      scrollToMonth(next.month, function () {
        G.animating = false;
        if (G.run && G.run.awaiting === next) showEvent(next);
      });
    } else if (G.run.finished) {
      var idle = document.getElementById('stage-idle');
      if (idle && idle.classList && !G.waitSheet) idle.classList.remove('hidden');
      var finish = G.run.gameOver ? renderGameOver : renderReport;
      scrollToMonth(G.scenario.months - 1, function () {
        setTimeout(function () { G.animating = false; finish(); }, 420);
      });
    } else {
      // Ни следующего хода, ни финала быть не может, но если такое
      // случится — экран не должен остаться запертым.
      G.animating = false;
    }
  }





  /*
   *  КАРТИНКА С ИТОГОМ
   *
   *  То же самое, что игрок видит на экране, только нарисованное на
   *  canvas: карточка итога один в один — шапка партии, балл со шкалой
   *  «из 100», ранг с расшифровкой и лестницей рангов, вывод одной
   *  фразой, четыре числа и условия сценария.
   *
   *  Раньше здесь жила своя, ни на что не похожая вёрстка: другой набор
   *  показателей, другой порядок, другие подписи. Сохранённая картинка
   *  выглядела как результат из другой игры, и сверить её с экраном было
   *  нельзя. Теперь она собирается из тех же данных, что и панель, а
   *  цвета берутся из тех же токенов темы.
   */

  function drawResultCard(data) {
    var W = 1080, PAD = 64;
    var dark = Theme.current() === 'dark';
    var col = {
      bg: dark ? '#000000' : '#F5F5F7',
      card: dark ? '#1C1C1E' : '#FFFFFF',
      card2: dark ? '#232325' : '#FBFBFD',
      line: dark ? '#2C2C2E' : '#E5E5EA',
      hair: dark ? '#3A3A3C' : '#E5E5EA',
      ink: dark ? '#000000' : '#E5E5EA',
      txt: dark ? '#F5F5F7' : '#1D1D1F',
      txt2: dark ? '#D1D1D6' : '#424245',
      txt3: dark ? '#A1A1A6' : '#6E6E73',
      txt4: dark ? '#8D8D93' : '#86868B',
      acc: dark ? '#2997FF' : '#0071E3',
      accHi: dark ? '#5EB0FF' : '#0066CC',
      accInk: '#FFFFFF',
      gold: '#FFCC00',
      pos: dark ? '#30D158' : '#248A3D',
      neg: dark ? '#FF453A' : '#E3342A',
      warn: dark ? '#FF9F0A' : '#C25E00',
      dot: 'rgba(0,0,0,0)'
    };
    var FONT = '-apple-system,"SF Pro Display",Inter,"Segoe UI",system-ui,sans-serif';

    // Измерения делаем на черновом холсте: высоту картинки нельзя задать,
    // пока не известно, во сколько строк ляжет фраза вывода.
    var probe = document.createElement('canvas').getContext('2d');
    if (!probe) return null;
    function setFont(ctx, size, weight) {
      ctx.font = (weight || 800) + ' ' + size + 'px ' + FONT;
    }
    function wrap(ctx, text, size, weight, maxW) {
      setFont(ctx, size, weight);
      var words = String(text || '').split(/\s+/), lines = [], line = '';
      words.forEach(function (w) {
        var next = line ? line + ' ' + w : w;
        if (ctx.measureText(next).width > maxW && line) { lines.push(line); line = w; }
        else line = next;
      });
      if (line) lines.push(line);
      return lines;
    }

    var cardW = W - PAD * 2;
    var innerW = cardW - 96;                    // поля внутри карточки
    /* На экране балл, ранг и фраза вывода стоят в одну строку — там для
       трёх колонок хватает ширины. На картинке шириной 1080 третья колонка
       съеживалась до пары слов, поэтому фраза переехала в свою строку под
       баллом. Порядок чтения тот же: сколько → какой ранг → что это значит. */
    var GRADE_W = 320;
    var sayLines = wrap(probe, data.say, 26, 650, innerW);
    var reqRows = Math.ceil(data.reqs.length / 2);

    var SCORE_H = 206;                          // балл и плита ранга
    var SAY_H = 30 + 30 + sayLines.length * 36;
    var LADDER_H = 62;
    var FACT_H = 122;
    var REQ_H = 68;
    var cardH = 52 + 34 + SCORE_H + SAY_H + 26 + LADDER_H + 30
      + FACT_H * 2 + 20 + REQ_H * reqRows + (reqRows - 1) * 14 + 52;
    var H = 176 + cardH + 168 + 74;

    var c = document.createElement('canvas');
    c.width = W; c.height = H;
    var g = c.getContext('2d');
    if (!g) return null;
    function font(size, weight) { setFont(g, size, weight); }
    function rrect(x, y, w, h, r) {
      g.beginPath();
      g.moveTo(x + r, y);
      g.arcTo(x + w, y, x + w, y + h, r);
      g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r);
      g.arcTo(x, y, x + w, y, r);
      g.closePath();
    }
    /** Плита-«наклейка»: сплошная тень со смещением плюс плотный контур. */
    function sticker(x, y, w, h, r, fill, stroke) {
      g.fillStyle = col.ink;
      rrect(x, y + 9, w, h, r); g.fill();
      g.fillStyle = fill || col.card;
      rrect(x, y, w, h, r); g.fill();
      g.lineWidth = 4; g.strokeStyle = stroke || col.line;
      rrect(x, y, w, h, r); g.stroke();
    }

    // Фон в точку — тот же, что на сайте
    g.fillStyle = col.bg; g.fillRect(0, 0, W, H);
    g.fillStyle = col.dot;
    for (var yy = 24; yy < H; yy += 34) {
      for (var xx = 24; xx < W; xx += 34) { g.beginPath(); g.arc(xx, yy, 2.4, 0, Math.PI * 2); g.fill(); }
    }

    // Шапка: монета и название игры
    g.save();
    g.translate(72, 74);
    g.scale(0.16, 0.16);
    g.fillStyle = col.gold;
    g.beginPath(); g.arc(256, 256, 240, 0, Math.PI * 2); g.fill();
    g.lineWidth = 22; g.strokeStyle = '#2A2012'; g.stroke();
    g.lineWidth = 38; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(178.8, 179.4); g.lineTo(282.1, 179.4);
    g.moveTo(178.8, 179.4); g.lineTo(178.8, 264.7);
    g.moveTo(178.8, 261.4);
    g.bezierCurveTo(264.1, 246.7, 301.8, 281.1, 298.5, 318.8);
    g.bezierCurveTo(295.2, 356.6, 260.8, 381.2, 221.4, 381.2);
    g.bezierCurveTo(193.6, 381.2, 175.5, 369.7, 164, 353.3);
    g.moveTo(318, 222); g.lineTo(392, 130);
    g.moveTo(352, 130); g.lineTo(394, 130); g.lineTo(394, 172);
    g.stroke();
    g.restore();

    g.textBaseline = 'alphabetic';
    g.fillStyle = col.txt; font(34);
    g.fillText('Пять лет спустя', 160, 86);
    g.fillStyle = col.txt3; font(19, 700);
    g.fillText('ФИНАНСОВЫЙ СИМУЛЯТОР', 160, 116);

    /* Карточка итога */
    var cx = PAD, cy = 176, ix = cx + 48;
    sticker(cx, cy, cardW, cardH, 40);

    // Цветная полоса сверху — как на экране
    g.save();
    rrect(cx, cy, cardW, cardH, 40); g.clip();
    g.fillStyle = data.done ? col.pos : col.neg;
    g.fillRect(cx, cy, cardW, 10);
    g.restore();

    var y = cy + 52 + 24;

    // Шапка карточки: партия и уровень
    g.fillStyle = data.done ? col.acc : col.neg; font(19, 800);
    var kick = 'ПЯТЬ ЛЕТ СПУСТЯ';
    g.fillText(kick, ix, y);
    var kw = g.measureText(kick).width;
    g.fillStyle = col.txt2; font(19, 750);
    g.fillText('  ·  ' + data.scenario + (data.level ? '  ·  ' + data.level.toUpperCase() : ''), ix + kw, y);

    // Балл
    y += 46;
    g.fillStyle = col.txt3; font(20, 800);
    g.fillText('ВАШ РЕЗУЛЬТАТ', ix, y);
    y += 118;
    g.fillStyle = data.done ? col.accHi : col.txt; font(140);
    g.fillText(String(data.score), ix, y);
    var sw = g.measureText(String(data.score)).width;
    g.fillStyle = col.txt4; font(30, 750);
    g.fillText('/ 100', ix + sw + 16, y);
    g.fillStyle = col.txt3; font(20, 700);
    g.fillText('ФИНАНСОВАЯ УСТОЙЧИВОСТЬ', ix, y + 40);

    // Плита ранга — у правого края той же строки
    var gw = GRADE_W, gh = 178;
    var gx = ix + innerW - gw;
    var gy = cy + 52 + 52;
    sticker(gx, gy, gw, gh, 26, data.done ? col.card2 : col.card,
      data.done ? col.acc : col.line);
    g.fillStyle = col.txt3; font(18, 800);
    g.fillText('РАНГ', gx + 28, gy + 42);
    g.fillStyle = col.accHi; font(62);
    g.fillText(data.grade, gx + 28, gy + 106);
    g.fillStyle = col.txt3; font(17, 650);
    wrap(g, data.gradeHint, 17, 650, gw - 56).slice(0, 2).forEach(function (ln, i) {
      g.fillText(ln, gx + 28, gy + 138 + i * 22);
    });

    // Вывод одной фразой — отдельной строкой во всю ширину
    var sy = cy + 52 + 34 + SCORE_H;
    g.strokeStyle = col.hair; g.lineWidth = 3;
    g.beginPath(); g.moveTo(ix, sy); g.lineTo(ix + innerW, sy); g.stroke();
    g.fillStyle = col.txt4; font(17, 800);
    g.fillText(String(data.sayLab).toUpperCase(), ix, sy + 34);
    g.fillStyle = col.txt2; font(26, 650);
    sayLines.forEach(function (ln, i) {
      g.fillText(ln, ix, sy + 70 + i * 36);
    });

    // Лестница рангов
    y = cy + 52 + 34 + SCORE_H + SAY_H + 26;
    var cellW = (innerW - 5 * 8) / 6;
    data.grades.forEach(function (gr, i) {
      var x = ix + i * (cellW + 8);
      var on = gr === data.grade;
      g.fillStyle = on ? (data.done ? col.acc : col.warn) : col.card2;
      rrect(x, y, cellW, LADDER_H - 12, 12); g.fill();
      g.lineWidth = 2; g.strokeStyle = on ? (data.done ? col.acc : col.warn) : col.hair;
      rrect(x, y, cellW, LADDER_H - 12, 12); g.stroke();
      g.fillStyle = on ? col.accInk : col.txt4;
      font(20, 800); g.textAlign = 'center';
      g.fillText(gr, x + cellW / 2, y + 34);
      g.textAlign = 'left';
    });

    // Четыре числа
    y += LADDER_H + 30;
    var fw = (innerW - 20) / 2;
    data.facts.slice(0, 4).forEach(function (f, i) {
      var x = ix + (i % 2) * (fw + 20);
      var fy = y + Math.floor(i / 2) * (FACT_H + 8);
      g.fillStyle = col.card2;
      rrect(x, fy, fw, FACT_H - 8, 18); g.fill();
      g.lineWidth = 2; g.strokeStyle = col.hair;
      rrect(x, fy, fw, FACT_H - 8, 18); g.stroke();
      g.fillStyle = col.txt4; font(17, 800);
      g.fillText(String(f[0]).toUpperCase(), x + 26, fy + 42);
      g.fillStyle = f[2] === 'good' ? col.pos : f[2] === 'bad' ? col.neg
        : f[2] === 'warn' ? col.warn : col.txt;
      font(34);
      g.fillText(f[1], x + 26, fy + 88);
    });

    // Условия сценария
    y += FACT_H * 2 + 20;
    data.reqs.forEach(function (r, i) {
      var x = ix + (i % 2) * (fw + 20);
      var ry = y + Math.floor(i / 2) * (REQ_H + 14);
      g.fillStyle = col.card2;
      rrect(x, ry, fw, REQ_H, 14); g.fill();
      g.lineWidth = 2; g.strokeStyle = r[0] ? col.pos : col.hair;
      rrect(x, ry, fw, REQ_H, 14); g.stroke();

      g.fillStyle = r[0] ? col.pos : col.neg;
      g.beginPath(); g.arc(x + 34, ry + REQ_H / 2, 13, 0, Math.PI * 2); g.fill();
      g.strokeStyle = col.card2; g.lineWidth = 3.4;
      g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath();
      if (r[0]) {
        g.moveTo(x + 28, ry + REQ_H / 2);
        g.lineTo(x + 32.5, ry + REQ_H / 2 + 5);
        g.lineTo(x + 40, ry + REQ_H / 2 - 5.5);
      } else {
        g.moveTo(x + 29.5, ry + REQ_H / 2 - 4.5); g.lineTo(x + 38.5, ry + REQ_H / 2 + 4.5);
        g.moveTo(x + 38.5, ry + REQ_H / 2 - 4.5); g.lineTo(x + 29.5, ry + REQ_H / 2 + 4.5);
      }
      g.stroke();

      g.fillStyle = r[0] ? col.txt2 : col.txt3; font(22, 650);
      var label = wrap(g, r[1], 22, 650, fw - 80)[0] || '';
      g.fillText(label, x + 60, ry + REQ_H / 2 + 8);
    });

    /* Подпись игрока */
    var fy2 = cy + cardH + 34;
    sticker(PAD, fy2, cardW, 118, 28);
    g.fillStyle = col.txt; font(34);
    g.fillText(data.name, PAD + 48, fy2 + 56);
    g.fillStyle = col.txt3; font(20, 700);
    g.fillText(data.sub, PAD + 48, fy2 + 90);

    g.fillStyle = col.txt4; font(20, 700); g.textAlign = 'center';
    g.fillText('обучающая игра о деньгах · все организации вымышлены', W / 2, H - 40);
    g.textAlign = 'left';
    return c;
  }

  /** Сохранить картинку. Если скачивание запрещено — открыть в новой вкладке. */
  function exportResultImage(data, label) {
    var canvas = drawResultCard(data);
    if (!canvas) { Fail.report('Не получилось нарисовать картинку итога'); return; }
    var name = 'пять-лет-спустя-' + data.score + '.png';
    saveResultImage(canvas, name, label);
  }

  /*
   *  ЧУЖАЯ ПАРТИЯ ПО ССЫЛКЕ
   *
   *  Сервер отдаёт только сценарий, seed и ходы — итог и весь разбор
   *  игра собирает сама тем же движком. Поэтому подделать по ссылке
   *  «балл 100» нельзя: показано ровно то, к чему привели эти решения.
   *  В свою историю, таблицу и награды чужая партия не попадает.
   */
  function renderSharedLoading(failed) {
    G.screen = 'shared';
    root.innerHTML = '';
    var w = el('div', 'screen shared-load');
    w.appendChild(buildAppbar());
    var box = el('div', 'menu-wrap');
    var card = el('section', 'shared-wait');
    card.appendChild(icon(failed ? 'alert' : 'clock'));
    card.appendChild(el('h2', 'sw-title', failed ? 'Не получилось открыть результат' : 'Открываем результат…'));
    card.appendChild(el('p', 'sw-text', failed
      ? (failed === 'not_found' ? 'Ссылка устарела или партию удалили.' : 'Проверьте интернет и попробуйте ещё раз.')
      : 'Партия пересчитывается заново — так видно каждое решение.'));
    if (failed) {
      var go = el('button', 'primary-btn');
      go.appendChild(el('span', null, 'Сыграть самому'));
      go.appendChild(icon('arrow'));
      go.onclick = function () { MaxBridge.haptic('light'); renderMenu(); };
      card.appendChild(go);
    }
    box.appendChild(card);
    w.appendChild(box);
    mountScreen(w);
    if (!failed) {
      // max.js не загрузился (нет сети) — не держим вечную загрузку
      setTimeout(function () { if (G.screen === 'shared' && G.pendingShare) { G.pendingShare = null; renderSharedLoading('offline'); } }, 15000);
    }
  }

  function openShared(promise) {
    var code = G.pendingShare;
    Promise.resolve(promise).then(function (res) {
      if (G.pendingShare !== code || G.screen !== 'shared') return;
      G.pendingShare = null;
      var sc = res && res.ok && scenarioById(String(res.scenario_id || ''));
      var acts = res && Array.isArray(res.actions) && res.actions.length <= 600 ? res.actions.filter(function (a) {
        return a && typeof a === 'object' && !Array.isArray(a);
      }) : null;
      if (!sc || !acts || typeof res.seed !== 'string') { renderSharedLoading(res && res.error === 'not_found' ? 'not_found' : 'offline'); return; }
      try {
        renderReport({
          scenarioId: sc.id, seed: res.seed, choices: acts, shared: true,
          name: typeof res.name === 'string' && res.name.trim() ? res.name.trim().slice(0, 40) : 'Игрок'
        });
      } catch (e) {
        Fail.report('Не получилось показать партию по ссылке', e);
        renderSharedLoading('offline');
      }
    }, function () { if (G.pendingShare === code) { G.pendingShare = null; renderSharedLoading('offline'); } });
  }

  /*
   *  СОХРАНИТЬ КАРТИНКУ
   *
   *  В MAX скачивание файла из страницы не работает: ссылку blob: телефон
   *  не скачивает, новую вкладку не открыть. Поэтому в MAX картинка уходит
   *  на сервер, а скачивает её сам MAX (WebApp.downloadFile) по обычной
   *  https-ссылке. На телефоне вне MAX — системное «Поделиться» с файлом
   *  (оттуда «Сохранить изображение»), на компьютере — обычная загрузка.
   *  Не вышло ничего — картинка открывается на экране: её можно сохранить
   *  долгим нажатием.
   */
  function saveResultImage(canvas, name, label) {
    function done(t) {
      if (!label) return;
      label.textContent = t;
      setTimeout(function () { label.textContent = 'Картинкой'; }, 2400);
    }
    var W = window.WebApp;
    var url = feature(function () { return canvas.toDataURL('image/png'); }, null);
    if (!url) { Fail.report('Не получилось нарисовать картинку итога'); return; }

    if (W && typeof W.downloadFile === 'function' && window.FylShare) {
      if (label) label.textContent = 'Готовим картинку…';
      window.FylShare.create({ image: url }).then(function (res) {
        if (!res || !res.image_url) throw new Error((res && res.error) || 'no_image');
        return Promise.resolve(W.downloadFile(res.image_url, name)).then(function () { done('Картинка сохранена'); });
      }).catch(function () { if (label) label.textContent = 'Картинкой'; showImageSheet(url); });
      return;
    }
    var touch = feature(function () { return window.matchMedia('(pointer:coarse)').matches; }, false);
    if (touch && canvas.toBlob && window.File && navigator.canShare) {
      canvas.toBlob(function (blob) {
        var file = blob && feature(function () { return new File([blob], name, { type: 'image/png' }); }, null);
        if (file && navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: 'Пять лет спустя' }).then(function () { done('Готово'); },
            function (e) { if (!e || e.name !== 'AbortError') showImageSheet(url); });
        } else download();
      }, 'image/png');
      return;
    }
    download();

    function download() {
      var a = document.createElement('a');
      if (!('download' in a)) { showImageSheet(url); return; }
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      done('Картинка сохранена');
    }
  }

  function showImageSheet(url) {
    var sh = openSheet('img-sheet');
    var c = sh.card;
    c.appendChild(el('h3', 'cs-title', 'Картинка итога'));
    c.appendChild(el('p', 'cs-text', 'Нажмите на картинку и удерживайте, чтобы сохранить или отправить.'));
    var img = el('img', 'img-sheet-pic');
    img.src = url;
    img.alt = 'Итог партии';
    c.appendChild(img);
    var acts = el('div', 'cs-actions');
    var ok = el('button', 'ghost-btn cs-no');
    ok.appendChild(el('span', null, 'Готово'));
    ok.onclick = function () { sh.close(); };
    acts.appendChild(ok);
    c.appendChild(acts);
  }

  /*
   *  РАЗБОР ПАРТИИ
   *
   *  Отчёт показывает, что получилось. Разбор объясняет, почему.
   *  Две части: решения, которые стоили дороже всего (движок честно
   *  пересчитывает партию с другим выбором), и советы — они выводятся
   *  из того, что игрок делал, а не из общих слов.
   */

  var MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн',
                      'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

  function whenLabel(month) {
    return 'год ' + (Math.floor(month / 12) + 1) + ' · ' + MONTHS_SHORT[month % 12];
  }

  /** Список решений, отсортированный по цене ошибки. */
  function buildReviewDecisions(list) {
    var box = el('div', 'review-list');
    list.forEach(function (cf, i) {
      var better = cf.delta > 0;          // альтернатива была выгоднее
      var row = el('article', 'review-item' + (better ? ' worse' : ' better'));

      var top = el('div', 'ri-top');
      top.appendChild(el('span', 'ri-num', String(i + 1)));
      var ttl = el('div', 'ri-titles');
      ttl.appendChild(el('div', 'ri-title', evalText(cf.event.title, cf.state)));
      ttl.appendChild(el('div', 'ri-when', whenLabel(cf.month)));
      top.appendChild(ttl);
      var amount = el('div', 'ri-delta');
      amount.appendChild(el('span', 'ri-delta-num',
        (better ? '+' : '') + fmtShort(Math.abs(cf.delta))));
      amount.appendChild(el('span', 'ri-delta-lab', better ? 'можно было получить' : 'вы выиграли'));
      top.appendChild(amount);
      row.appendChild(top);

      var lines = el('div', 'ri-lines');
      var mine = el('div', 'ri-line mine');
      mine.appendChild(el('span', 'ri-lab', 'Вы выбрали'));
      mine.appendChild(el('span', 'ri-val', evalText(cf.chosen.label, cf.state)));
      lines.appendChild(mine);
      var alt = el('div', 'ri-line alt');
      alt.appendChild(el('span', 'ri-lab', better ? 'Лучше было' : 'Хуже было'));
      alt.appendChild(el('span', 'ri-val', evalText(cf.alternative.label, cf.state)));
      lines.appendChild(alt);
      row.appendChild(lines);

      // Тема, к которой это решение относится: её карточку можно открыть
      var conceptId = cf.event.concept || cf.chosen.concept || cf.alternative.concept;
      if (conceptId && C.concepts[conceptId]) {
        var chip = el('button', 'ri-concept');
        chip.appendChild(icon('spark'));
        chip.appendChild(el('span', null, C.concepts[conceptId].title));
        chip.onclick = function () {
          MaxBridge.haptic('light');
          leaveTo(function () { renderLibrary(conceptId); });
        };
        row.appendChild(chip);
      }
      box.appendChild(row);
    });
    return box;
  }

  /**
   * Советы. Каждый — это правило: когда показывать, что сказать и какую
   * карточку знаний открыть. Показываются только сработавшие, сначала
   * самые дорогие.
   */
  function adviceFor(st, evaluation) {
    var stats = st.stats;
    var months = (G.scenario && G.scenario.months) || 60;
    var subsShare = st.flows && st.flows.subs ? st.flows.subs / Math.max(1, st.flows.income) : 0;
    var errAvg = (G.forecastErrors && G.forecastErrors.length)
      ? G.forecastErrors.reduce(function (a, b) { return a + b; }, 0) / G.forecastErrors.length : null;
    var reserve = E.reserveMonths(st);
    var debt = E.debtBalanceTotal(st);
    // Цена долга за пять лет — это тело и проценты вместе.
    var debtCost = (st.flows.debtPaid || 0) + (st.flows.interest || 0) + (st.flows.feesOnDebt || 0);

    var rules = [
      { on: stats.late > 0, weight: 100, concept: 'late',
        title: 'Просрочки: ' + stats.late,
        text: 'Каждая стоила пеней и кредитного рейтинга — по нему банк считает вашу ставку в следующий раз. Если платить нечем, звонить в банк надо до срока платежа, а не после.' },
      { on: stats.scamHit > 0, weight: 95, concept: 'verify',
        title: 'Попались на схему ' + stats.scamHit + ' раз',
        text: 'Общее у всех таких историй одно: решение просили принять срочно и по чужому каналу связи. Правило простое — положить трубку и перезвонить самому по номеру с карты или из приложения.' },
      { on: stats.hungryMonths >= 2 || stats.starvationMonths >= 1, weight: 92, concept: 'cashflow',
        title: 'Были месяцы без денег на еду',
        text: 'Это не про экономию, а про кассовый разрыв: обязательные платежи съели месяц раньше, чем пришёл доход. Такие месяцы лечатся резервом и пересмотром обязательных, а не силой воли.' },
      { on: reserve < 1, weight: 90, concept: 'reserve',
        title: 'Резерв меньше месяца',
        text: 'Любая поломка при таком запасе превращается в долг под проценты. Ориентир — три месяца обязательных расходов; проще всего добираться автопереводом в день зарплаты.' },
      { on: debt > 0 && debtCost > st.flows.income * 0.18, weight: 85, concept: 'avalanche',
        title: 'На долги ушло ' + fmtShort(debtCost),
        text: 'Это пятая часть всего, что вы заработали. Проценты гасятся быстрее всего, если бить по самому дорогому долгу, а не по самому большому или самому неприятному.' },
      { on: subsShare > 0.04, weight: 80, concept: 'subs',
        title: 'Подписки съели ' + fmtShort(st.flows.subs),
        text: 'Ни одно из этих списаний не проходило через ваше решение — именно поэтому они не ощущались. Раз в полгода стоит открывать список подписок и вычёркивать всё, чем не пользовались месяц.' },
      { on: errAvg != null && errAvg > 0.3, weight: 70, concept: 'effrate',
        title: 'Оценки мимо в среднем на ' + Math.round(errAvg * 100) + '%',
        text: 'Переплату и проценты вы недооценивали. Привычка считать «сколько всего заплачу» вместо «какой платёж в месяц» меняет решение о рассрочке чаще, чем любая сила воли.' },
      { on: stats.creditRefused > 0, weight: 68, concept: 'creditscore',
        title: 'Банк отказал ' + stats.creditRefused + ' раз',
        text: 'Рейтинг — это память о ваших платежах. Он растёт медленно, от аккуратных месяцев, и падает быстро, от одной просрочки. Восстанавливать его дороже, чем беречь.' },
      { on: st.energy < 40, weight: 65, concept: 'energy',
        title: 'Финиш на нуле сил (' + Math.round(st.energy) + ')',
        text: 'Силы — такой же ресурс, как деньги: на нуле человек соглашается на первое попавшееся решение и переплачивает. Подработки и вторая смена окупаются, пока не начинают стоить здоровья.' },
      { on: st.quality < 45, weight: 60, concept: 'lifestyle',
        title: 'Качество жизни просело до ' + Math.round(st.quality),
        text: 'Экономия, которая держится только на отказе от всего, обычно заканчивается срывом и крупной покупкой. Дешевле оставить себе небольшую статью «на себя» и не трогать резерв.' },
      { on: stats.gambles >= 3 && stats.badBreaks > stats.luckyBreaks, weight: 55, concept: 'risk',
        title: 'Рискованных ставок: ' + stats.gambles,
        text: 'Часть из них не сыграла — это нормально, так устроен риск. Оценивать решение стоит по тому, что было известно до броска, и по тому, переживёте ли вы худший исход.' },
      { on: (st.portfolio || []).length === 0 && st.assets.length === 0 && st.cash > 200000, weight: 50, concept: 'inflation',
        title: 'Деньги пролежали без движения',
        text: 'Наличные не стоят на месте — их обесценивает инфляция. Это не призыв рисковать: вклад или короткие облигации сохраняют покупательную способность, оставляя деньги доступными.' },
      { on: stats.loansTaken >= 3, weight: 45, concept: 'debtload',
        title: 'Кредитов взято: ' + stats.loansTaken,
        text: 'Каждый новый долг уменьшает свободный остаток и сужает выбор в следующем месяце. Долговая нагрузка выше трети дохода — это уже жизнь на условиях кредитора.' },
      { on: evaluation && evaluation.total && evaluation.met < evaluation.total, weight: 40, concept: null,
        title: 'Цели сценария выполнены не все: ' + evaluation.met + ' из ' + evaluation.total,
        text: 'Условия видны с самого начала — на карточке сценария. Держать их в голове с первого месяца выгоднее, чем вспоминать о них на пятом году.' },
      { on: stats.late === 0 && reserve >= 3 && debt === 0, weight: 20, concept: 'compound', good: true,
        title: 'Пять лет без единого срыва',
        text: 'Ни просрочек, ни долгов, резерв на месте. Дальше работает уже не дисциплина, а время: те же суммы, оставленные в долгую, растут сами.' },
      { on: stats.scamAvoided >= 3 && stats.scamHit === 0, weight: 18, concept: 'scam', good: true,
        title: 'Все схемы распознаны',
        text: 'Вы ни разу не попались, и это не везение: во всех случаях сначала торопили, а потом просили деньги. Этот признак работает и вне игры.' }
    ];

    return rules.filter(function (r) { return r.on; })
      .sort(function (a, b) { return b.weight - a.weight; })
      .slice(0, 6);
  }

  function buildAdvice(list) {
    var box = el('div', 'advice');
    list.forEach(function (a) {
      var card = el('article', 'advice-item' + (a.good ? ' good' : ''));
      var h = el('div', 'ad-head');
      h.appendChild(icon(a.good ? 'check' : 'alert'));
      h.appendChild(el('span', 'ad-title', a.title));
      card.appendChild(h);
      card.appendChild(el('div', 'ad-text', a.text));
      if (a.concept && C.concepts[a.concept]) {
        var chip = el('button', 'ri-concept');
        chip.appendChild(icon('spark'));
        chip.appendChild(el('span', null, C.concepts[a.concept].title));
        chip.onclick = function () {
          MaxBridge.haptic('light');
          leaveTo(function () { renderLibrary(a.concept); });
        };
        card.appendChild(chip);
      }
      box.appendChild(card);
    });
    return box;
  }

  /*
   *  ДОСТИЖЕНИЯ
   *
   *  Каждое достижение — это условие над итогом партии и общим
   *  прогрессом. Проверяются они в одном месте и в один момент:
   *  когда партия закончилась. Секретные до открытия показываются
   *  вопросительным знаком — иначе половина из них перестаёт быть
   *  поводом что-то попробовать.
   */

  var ACHIEVEMENTS = [
    /* --- За друзей: открываются по приглашениям, а не по итогу партии.
           Друг засчитывается, когда доиграл свою первую партию. --- */
    { id: 'friend-1', title: 'Позвал друга', social: true, need: 1,
      hint: 'Пригласить друга, который доиграет свою первую партию',
      test: function (c) { return c.invited >= 1; } },
    { id: 'friend-3', title: 'Своя компания', social: true, need: 3,
      hint: 'Три приглашённых друга доиграли первую партию',
      test: function (c) { return c.invited >= 3; } },
    { id: 'friend-10', title: 'Душа компании', social: true, hard: true, need: 10,
      hint: 'Десять приглашённых друзей доиграли первую партию',
      test: function (c) { return c.invited >= 10; } },

    /* --- Обычные: отмечают, что игрок понял правило --- */
    { id: 'finish', title: 'Пять лет спустя', hint: 'Доиграть партию до конца',
      test: function (c) { return c.finished; } },
    { id: 'no-late', title: 'Ни одной просрочки', hint: 'Пройти партию, ни разу не пропустив платёж',
      test: function (c) { return c.finished && c.stats.late === 0; } },
    { id: 'cushion', title: 'Подушка', hint: 'Финишировать с резервом не меньше трёх месяцев',
      test: function (c) { return c.reserveMonths >= 3; } },
    { id: 'debt-free', title: 'Чисто', hint: 'Закончить пять лет без единого долга',
      test: function (c) { return c.finished && c.debt === 0; } },
    { id: 'scam-proof', title: 'Не поддался', hint: 'Распознать три схемы и не попасться ни разу',
      test: function (c) { return c.stats.scamAvoided >= 3 && c.stats.scamHit === 0; } },
    { id: 'investor', title: 'Деньги работают', hint: 'Закончить партию с вложениями на счету',
      test: function (c) { return c.portfolio > 0 || c.st.assets.length > 0; } },
    { id: 'sharp-eye', title: 'Точный глаз', hint: 'Средняя ошибка оценок меньше 15%',
      test: function (c) { return c.forecasts.length >= 3 && c.forecastError < 0.15; } },
    { id: 'all-goals', title: 'Все цели', hint: 'Выполнить все условия сценария',
      test: function (c) { return c.finished && c.met === c.total && c.total > 0; } },
    { id: 'grade-a', title: 'Оценка A', hint: 'Получить высшую оценку за партию',
      test: function (c) { return c.grade === 'A'; } },
    { id: 'collector', title: 'Коллекционер', hint: 'Открыть 20 карточек знаний',
      test: function (c) { return c.concepts >= 20; } },
    { id: 'marathon', title: 'Марафонец', hint: 'Сыграть десять партий',
      test: function (c) { return c.runs >= 10; } },
    { id: 'calm', title: 'Железные нервы', hint: 'Финишировать со спокойствием не ниже 90',
      test: function (c) { return c.st.calm >= 90; } },
    { id: 'cup-run', title: 'Соревнующийся', hint: 'Доиграть соревновательный сценарий',
      test: function (c) { return c.finished && c.cup; } },
    { id: 'balanced', title: 'Всё по местам', hint: 'Финиш: спокойствие, качество и силы не ниже 60',
      test: function (c) { return c.st.calm >= 60 && c.st.quality >= 60 && c.st.energy >= 60; } },

    /* --- Сложные: требуют разыгрывать партию, а не просто дожить --- */
    { id: 'millionaire', title: 'Миллион', hard: true, hint: 'Финишировать с капиталом от 2 000 000 ₽',
      test: function (c) { return c.netWorth >= 2000000; } },
    { id: 'iron-budget', title: 'Железный бюджет', hard: true,
      hint: 'Ни одного месяца в минусе и ни одной просрочки',
      test: function (c) { return c.finished && c.stats.monthsNegative === 0 && c.stats.late === 0; } },
    { id: 'champion', title: 'Чемпион', hard: true, hint: 'Балл 90 и выше в соревновании',
      test: function (c) { return c.cup && c.score >= 90; } },
    { id: 'hell-pass', title: 'Адский зачёт', hard: true,
      hint: 'Выполнить все цели на уровне «Адская жизнь»',
      test: function (c) { return c.level === 4 && c.met === c.total && c.total > 0; } },
    { id: 'grandmaster', title: 'Гроссмейстер', hard: true,
      hint: 'Доиграть хотя бы по одной партии на каждом из пяти уровней',
      test: function (c) {
        var seen = {};
        c.runsList.forEach(function (r) { if (r.level) seen[r.level] = true; });
        return [1, 2, 3, 4, 5].every(function (l) { return seen[l]; });
      } },
    { id: 'librarian', title: 'Библиотекарь', hard: true, hint: 'Открыть все карточки знаний',
      test: function (c) { return c.concepts >= c.conceptsTotal; } },
    { id: 'perfect', title: 'Безупречно', hard: true, hint: 'Балл 95 и выше в любой партии',
      test: function (c) { return c.score >= 95; } },

    /* --- Секретные: про них нигде не написано --- */
    { id: 'ascetic', title: 'Аскет', secret: true,
      hint: 'За пять лет не потратить на удовольствия ни рубля',
      test: function (c) { return c.finished && (c.st.flows.fun || 0) === 0; } },
    { id: 'banker', title: 'Любимец банка', secret: true,
      hint: 'Довести кредитный рейтинг до 800',
      test: function (c) { return c.st.creditScore >= 800; } },
    { id: 'own-money', title: 'Только свои', secret: true,
      hint: 'Пройти партию, ни разу не взяв кредит',
      test: function (c) { return c.finished && c.stats.loansTaken === 0; } },
    { id: 'heir', title: 'Наследник', secret: true,
      hint: 'В соревновании принять наследство и закрыть чужой долг полностью',
      test: function (c) {
        if (!c.cup || !c.finished) return false;
        if (!c.st.flags.flat || c.st.flags.flat === 'no') return false;
        var heir = c.st.debts.filter(function (d) { return d.id === 'heir'; })[0];
        return !heir || heir.balance <= 0;
      } },
    { id: 'lucky', title: 'Везунчик', secret: true,
      hint: 'Пять удачных исходов подряд не бывает — а у вас было',
      test: function (c) { return c.stats.luckyBreaks >= 5 && c.stats.badBreaks === 0; } },
    { id: 'sprinter', title: 'Пять лет за полчаса', secret: true,
      hint: 'Доиграть партию меньше чем за тридцать минут',
      test: function (c) { return c.finished && c.elapsed > 0 && c.elapsed < 30 * 60 * 1000; } },
    { id: 'no-loss', title: 'Ни шагу назад', secret: true,
      hint: 'Закончить каждый из пяти лет с капиталом больше, чем начали год',
      test: function (c) {
        if (!c.finished || !c.history || c.history.length < 60) return false;
        for (var y = 0; y < 5; y++) {
          var a = y === 0 ? 0 : c.history[y * 12 - 1].netWorth;
          var b = c.history[Math.min(c.history.length - 1, (y + 1) * 12 - 1)].netWorth;
          if (b <= a) return false;
        }
        return true;
      } }
  ];

  var Achievements = (function () {
    function have() { return Store.data.achievements || (Store.data.achievements = []); }

    /** Собрать всё, что нужно условиям, в один объект. */
    function context(extra) {
      var st = extra.state;
      var d = Store.data;
      return {
        st: st,
        stats: st.stats,
        finished: !!extra.finished,
        cup: !!(G.scenario && G.scenario.cup),
        level: G.scenario ? G.scenario.level : 0,
        score: extra.score || 0,
        grade: extra.grade || '',
        met: extra.met || 0,
        total: extra.total || 0,
        netWorth: E.netWorth(st),
        debt: E.debtBalanceTotal(st),
        reserveMonths: E.reserveMonths(st),
        portfolio: E.portfolioValue ? E.portfolioValue(st) : 0,
        history: extra.history || [],
        forecasts: G.forecastErrors || [],
        forecastError: (G.forecastErrors && G.forecastErrors.length)
          ? G.forecastErrors.reduce(function (a, b) { return a + b; }, 0) / G.forecastErrors.length
          : 1,
        concepts: d.concepts.length,
        conceptsTotal: Object.keys(C.concepts).length,
        runs: d.runs.length,
        runsList: d.runs,
        invited: d.invited || 0,
        elapsed: G.startedAt ? Date.now() - G.startedAt : 0
      };
    }

    /** Достижения за друзей: считаются по данным сервера, без партии. */
    function syncInvites(n) {
      n = Math.max(0, Math.floor(Number(n) || 0));
      var d = Store.data;
      if (d.invited !== n) { d.invited = n; Store.save(); }
      var got = have(), fresh = [];
      ACHIEVEMENTS.forEach(function (a) {
        if (!a.social || got.indexOf(a.id) !== -1) return;
        if (n >= a.need) { got.push(a.id); fresh.push(a); }
      });
      if (fresh.length) Store.save();
      return fresh;
    }

    return {
      all: function () { return ACHIEVEMENTS; },
      syncInvites: syncInvites,
      social: function () { return ACHIEVEMENTS.filter(function (a) { return a.social; }); },
      unlocked: function () { return have().slice(); },
      has: function (id) { return have().indexOf(id) !== -1; },
      /** Проверить всё и вернуть только что открытые. */
      check: function (extra) {
        var ctx = context(extra);
        var got = have(), fresh = [];
        ACHIEVEMENTS.forEach(function (a) {
          if (got.indexOf(a.id) !== -1 || a.social) return;
          var ok = false;
          try { ok = !!a.test(ctx); }
          catch (e) { Fail.report('Достижение «' + a.title + '» не проверилось', e); }
          if (ok) { got.push(a.id); fresh.push(a); }
        });
        if (fresh.length) Store.save();
        return fresh;
      }
    };
  })();


  /** Карточка достижения. Секретные до открытия не раскрываются. */
  function achCard(a, unlocked) {
    var secret = a.secret && !unlocked;
    var card = el('article', 'ach' + (unlocked ? ' on' : '') +
      (a.hard ? ' hard' : '') + (a.secret ? ' secret' : '') + (a.social ? ' social' : ''));

    var mark = el('div', 'ach-mark');
    mark.appendChild(icon(unlocked ? 'check' : secret ? 'help' : 'lock'));
    card.appendChild(mark);

    var body = el('div', 'ach-body');
    body.appendChild(el('div', 'ach-title', secret ? 'Секретное достижение' : a.title));
    body.appendChild(el('div', 'ach-hint', secret
      ? 'Условие держится в тайне. Открывается само, когда случится.'
      : a.hint));
    card.appendChild(body);

    if (a.social) card.appendChild(el('span', 'ach-tag social', 'друзья'));
    else if (a.hard) card.appendChild(el('span', 'ach-tag', 'сложное'));
    else if (a.secret) card.appendChild(el('span', 'ach-tag secret', 'секретное'));
    return card;
  }

  /* ЭКРАН: достижения */

  function renderAchievements() {
    G.screen = 'achievements';
    MaxBridge.backButton(true, goBack);
    root.innerHTML = '';
    var w = el('div', 'screen ach-screen');
    w.appendChild(buildAppbar());
    var wrap = el('div', 'menu-wrap');
    wrap.appendChild(header('Достижения',
      'Открываются сами по итогам партии. Сложные требуют играть точно, секретные — просто попробовать что-то необычное'));

    var all = Achievements.all();
    var got = Achievements.unlocked();
    var open = all.filter(function (a) { return got.indexOf(a.id) !== -1; }).length;

    var counter = el('div', 'lib-counter');
    counter.appendChild(el('span', 'lc-num', open + ' / ' + all.length));
    counter.appendChild(el('span', 'lc-lab', 'открыто'));
    var track = el('div', 'lc-track');
    var fill = el('i');
    fill.style.width = (100 * open / all.length).toFixed(1) + '%';
    track.appendChild(fill);
    counter.appendChild(track);
    wrap.appendChild(counter);

    [['Обычные', function (a) { return !a.hard && !a.secret && !a.social; }],
     ['Сложные', function (a) { return a.hard && !a.social; }],
     ['За друзей', function (a) { return a.social; }],
     ['Секретные', function (a) { return a.secret; }]].forEach(function (group) {
      var list = all.filter(group[1]);
      if (!list.length) return;
      var mine = list.filter(function (a) { return got.indexOf(a.id) !== -1; }).length;
      wrap.appendChild(el('div', 'section-label', group[0] + ' · ' + mine + ' из ' + list.length));
      var grid = el('div', 'ach-grid');
      list.forEach(function (a) { grid.appendChild(achCard(a, got.indexOf(a.id) !== -1)); });
      wrap.appendChild(grid);
    });

    wrap.appendChild(backBtn());
    w.appendChild(wrap);
    addTabbar(w, 'achievements');
    mountScreen(w);
    resetScroll();
  }

  /*
   *  ЭКРАН: ИСТОРИЯ ПАРТИЙ
   *
   *  Список доигранных партий, свежие сверху. У последних двадцати
   *  сохранены seed и решения — их итог открывается целиком, вместе с
   *  графиком и разбором. У остальных остаётся строка: чем закончилось
   *  и когда. Так экран итогов перестал быть одноразовым.
   */

  function scenarioById(id) {
    for (var i = 0; i < C.scenarios.length; i++) {
      if (C.scenarios[i].id === id) return C.scenarios[i];
    }
    return null;
  }

  function renderHistory() {
    G.screen = 'history';
    G.replay = null;
    MaxBridge.backButton(true, renderMenu);
    root.innerHTML = '';
    var w = el('div', 'screen history-screen');
    w.appendChild(buildAppbar());
    var wrap = el('div', 'menu-wrap');
    wrap.appendChild(header('История партий',
      'Все партии, доигранные до конца. У недавних открывается полный итог — с графиком, разбором и советами'));

    var runs = Store.recentRuns();
    if (!runs.length) {
      var empty = el('div', 'hist-empty');
      empty.appendChild(el('div', 'he-title', 'Пока пусто'));
      empty.appendChild(el('div', 'he-text',
        'Первая доигранная партия появится здесь сразу после экрана итогов.'));
      wrap.appendChild(empty);
      wrap.appendChild(backBtn('В меню'));
      w.appendChild(wrap);
      addTabbar(w, 'profile');
      mountScreen(w);
      resetScroll();
      return;
    }

    var best = runs.reduce(function (a, r) { return Math.max(a, r.score || 0); }, 0);
    var figs = el('div', 'po-figs hist-figs');
    figs.appendChild(poFig(String(runs.length), 'партий доиграно'));
    figs.appendChild(el('i', 'po-div'));
    figs.appendChild(poFig(String(best), 'лучший балл'));
    figs.appendChild(el('i', 'po-div'));
    figs.appendChild(poFig(
      String(runs.filter(function (r) { return r.goal; }).length), 'целей выполнено'));
    wrap.appendChild(figs);

    var list = el('div', 'hist-list');
    runs.forEach(function (r) {
      var sc = scenarioById(r.scenarioId);
      var full = !!(r.choices && r.seed != null && sc);
      var row = el(full ? 'button' : 'div', 'hist-row' + (full ? ' open' : '') +
        (r.goal ? ' done' : ''));

      var when = el('div', 'hr-when');
      when.appendChild(el('span', 'hr-date', fmtDate(r.at)));
      when.appendChild(el('span', 'hr-grade', r.grade || '—'));
      row.appendChild(when);

      var mid = el('div', 'hr-mid');
      mid.appendChild(el('div', 'hr-title', r.title || (sc && sc.title) || 'Партия'));
      var meta = el('div', 'hr-meta');
      meta.appendChild(el('span', null, 'Капитал ' + fmtShort(r.netWorth)));
      meta.appendChild(el('span', null, 'Балл ' + (r.score || 0)));
      meta.appendChild(el('span', null, r.goal ? 'цель выполнена' : 'цель не выполнена'));
      mid.appendChild(meta);
      row.appendChild(mid);

      if (full) {
        var go = el('span', 'hr-go');
        go.appendChild(el('span', null, 'Итоги'));
        go.appendChild(icon('arrow'));
        row.appendChild(go);
        row.onclick = function () { MaxBridge.haptic('light'); renderReport(r); };
      } else {
        row.appendChild(el('span', 'hr-old', 'запись без разбора'));
      }
      list.appendChild(row);
    });
    wrap.appendChild(list);

    wrap.appendChild(backBtn('В меню'));
    w.appendChild(wrap);
    addTabbar(w, 'profile');
    mountScreen(w);
    resetScroll();
  }

  /* ЭКРАН: таблица лидеров */

  function fmtDate(ts) {
    var d = new Date(ts);
    function two(n) { return (n < 10 ? '0' : '') + n; }
    return two(d.getDate()) + '.' + two(d.getMonth() + 1) + '.' + String(d.getFullYear()).slice(2);
  }

  function cupScenario() {
    for (var i = 0; i < C.scenarios.length; i++) if (C.scenarios[i].cup) return C.scenarios[i];
    return null;
  }

  /**
   * Горизонтальная лента, которую листают пальцем, мышью и колесом.
   * Палец листает сам (overflow-x), мышь — перетаскиванием, колесо
   * переводится в горизонтальную прокрутку. Положение ленты переживает
   * перерисовку экрана, а выбранный пункт всегда виден.
   */
  var dragScrollPos = {};
  function dragScroll(strip, key) {
    if (!strip || !strip.addEventListener) return;
    var down = false, moved = false, x0 = 0, s0 = 0;
    strip.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      down = true; moved = false; x0 = e.clientX; s0 = strip.scrollLeft;
    });
    // Слушаем саму ленту, а не окно: экран перерисовывается часто, и
    // обработчики на window копились бы с каждой перерисовкой.
    strip.addEventListener('pointermove', function (e) {
      if (!down) return;
      var dx = e.clientX - x0;
      if (!moved && Math.abs(dx) > 4) {
        moved = true;
        strip.classList.add('dragging');
        if (strip.setPointerCapture) strip.setPointerCapture(e.pointerId);
      }
      if (moved) strip.scrollLeft = s0 - dx;
    });
    function release() {
      if (!down) return;
      down = false;
      strip.classList.remove('dragging');
    }
    strip.addEventListener('pointerup', release);
    strip.addEventListener('pointercancel', release);
    // Отпустили после перетаскивания — это не нажатие на вкладку
    strip.addEventListener('click', function (e) {
      if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; }
    }, true);
    strip.addEventListener('wheel', function (e) {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (strip.scrollWidth <= strip.clientWidth) return;
      strip.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    strip.addEventListener('scroll', function () {
      dragScrollPos[key] = strip.scrollLeft;
      strip.classList.toggle('at-start', strip.scrollLeft < 4);
      strip.classList.toggle('at-end', strip.scrollLeft + strip.clientWidth > strip.scrollWidth - 4);
    }, { passive: true });
    requestAnimationFrame(function () {
      if (dragScrollPos[key] != null) strip.scrollLeft = dragScrollPos[key];
      var on = strip.querySelector('.on');
      if (on) {
        var l = on.offsetLeft, r = l + on.offsetWidth;
        if (l < strip.scrollLeft) strip.scrollLeft = l - 12;
        else if (r > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = r - strip.clientWidth + 12;
      }
      strip.classList.toggle('at-start', strip.scrollLeft < 4);
      strip.classList.toggle('at-end', strip.scrollLeft + strip.clientWidth > strip.scrollWidth - 4);
    });
  }

  function renderLeaders(tab) {
    G.screen = 'leaders';
    G.leadersTab = tab || G.leadersTab || 'cup';
    MaxBridge.backButton(true, goBack);
    root.innerHTML = '';
    var w = el('div', 'screen leaders-screen');
    w.appendChild(buildAppbar());
    var wrap = el('div', 'menu-wrap');
    wrap.appendChild(header('Таблица лидеров',
      'Партии, доигранные до конца. Соревнование сравнивать честно: сценарий и все случайности в нём у всех одинаковые'));

    var me = Leaders.me();

    /* --- Переключатель: соревнование и четыре уровня давления ---
       Баллы разных уровней не сравнивают: 80 в «Начале» и 80 в «Адской
       жизни» — разные результаты. Поэтому у каждого уровня своя таблица,
       и в каждой у игрока одна строка — лучшая. */
    if (G.leadersTab === 'all') G.leadersTab = 'cup';
    function query(tab) {
      return tab === 'cup' ? { cupOnly: true, perPlayer: true } : { level: +String(tab).slice(1), perPlayer: true };
    }
    var loading = Leaders.pending();
    var tabs = el('div', 'sc-filters lead-tabs');
    var short = { 1: 'Начало', 2: 'Развитие', 3: 'Испытание', 4: 'Адская' };
    [['cup', 'Соревнование']].concat([1, 2, 3, 4].map(function (l) { return ['l' + l, short[l]]; })).forEach(function (t) {
      var b = el('button', 'sc-filter' + (G.leadersTab === t[0] ? ' on' : ''));
      b.appendChild(el('span', null, t[1]));
      var n = Leaders.list(query(t[0])).length;
      if (loading) b.appendChild(skel(null, 'sk-num'));
      else b.appendChild(el('span', 'scf-num', String(n)));
      b.onclick = function () { MaxBridge.hapticSelect(); renderLeaders(t[0]); };
      tabs.appendChild(b);
    });
    wrap.appendChild(tabs);
    dragScroll(tabs, 'leadTabs');

    var lq = query(G.leadersTab);
    lq.limit = 50;
    var rows = Leaders.list(lq);

    if (loading) {
      var sk = el('div', 'leaders lead-skel');
      sk.setAttribute('aria-busy', 'true');
      sk.appendChild(skelSay('Загружаем таблицу лидеров'));
      var skHead = el('div', 'lead-row lead-head');
      ['#', 'Игрок', 'Балл', 'Капитал', 'Цели', 'Дата'].forEach(function (t, i) {
        skHead.appendChild(el('span', 'lead-c c' + i, t));
      });
      sk.appendChild(skHead);
      var W = [['62%', '38%'], ['48%', '30%'], ['70%', '44%'], ['55%', '26%'], ['40%', '34%'], ['58%', '40%']];
      W.forEach(function (wd, i) {
        var row = el('div', 'lead-row sk-row');
        row.style.setProperty && row.style.setProperty('--d', (i * 90) + 'ms');
        var c0 = el('span', 'lead-c c0'); c0.appendChild(skel('18px')); row.appendChild(c0);
        var c1 = el('span', 'lead-c c1 sk-who');
        c1.appendChild(skel(null, 'sk-ava'));
        var nm = el('span', 'sk-lines');
        nm.appendChild(skel(wd[0]));
        nm.appendChild(skel(wd[1], 'sk-sm'));
        c1.appendChild(nm);
        row.appendChild(c1);
        ['34px', '64px', '26px', '48px'].forEach(function (cw, k) {
          var c = el('span', 'lead-c c' + (k + 2));
          c.appendChild(skel(cw));
          row.appendChild(c);
        });
        sk.appendChild(row);
      });
      wrap.appendChild(sk);
    } else if (!rows.length) {
      var empty = el('div', 'leaders-empty');
      empty.appendChild(icon('flag'));
      var et = el('div', null);
      et.appendChild(el('div', 'le-title', G.leadersTab === 'cup'
        ? 'Соревнование ещё никто не проходил'
        : 'На этом уровне пока ни одной партии'));
      et.appendChild(el('div', 'le-sub', G.leadersTab === 'cup'
        ? 'Уровень «Соревнование» в меню: один сценарий, одинаковый для всех.'
        : 'Партия попадает в таблицу, когда прожиты все шестьдесят месяцев.'));
      empty.appendChild(et);
      wrap.appendChild(empty);
    } else {
      var table = el('div', 'leaders');
      var head = el('div', 'lead-row lead-head');
      ['#', 'Игрок', 'Балл', 'Капитал', 'Цели', 'Дата'].forEach(function (t, i) {
        head.appendChild(el('span', 'lead-c c' + i, t));
      });
      table.appendChild(head);

      rows.forEach(function (r, i) {
        var mine = !!r.me || r.playerId === 'me' || r.playerId === me.id;
        var row = el('div', 'lead-row' + (mine ? ' mine' : '') + (i < 3 ? ' top top-' + (i + 1) : ''));
        row.appendChild(el('span', 'lead-c c0 lead-place', String(i + 1)));

        var who = el('span', 'lead-c c1 lead-who');
        // Аватарка из профиля MAX; у анонимных и без фото — нейтральный кружок
        var ava = el('span', 'lw-ava' + (r.anonymous ? ' anon' : ''));
        if (r.avatar && !r.anonymous && /^https:\/\//.test(r.avatar)) {
          var im = el('img');
          im.src = r.avatar;
          im.alt = '';
          im.setAttribute('referrerpolicy', 'no-referrer');
          im.setAttribute('loading', 'lazy');
          im.onerror = function () { im.remove(); ava.textContent = String(r.name || '?').charAt(0).toUpperCase(); };
          ava.appendChild(im);
        } else if (r.anonymous) {
          ava.appendChild(icon('user'));
        } else {
          ava.textContent = String(r.name || '?').charAt(0).toUpperCase();
        }
        who.appendChild(ava);
        var wt = el('span', 'lw-txt');
        wt.appendChild(el('span', 'lw-name', (r.name || 'Аноним') + (mine ? ' · вы' : '')));
        var rsc = r.scenarioId && scenarioById(r.scenarioId);
        wt.appendChild(el('span', 'lw-sub', G.leadersTab === 'cup'
          ? ('оценка ' + (r.grade || '—'))
          : (r.title || (rsc && rsc.title) || 'сценарий')));
        who.appendChild(wt);
        row.appendChild(who);

        row.appendChild(el('span', 'lead-c c2 lead-score', String(r.score)));
        row.appendChild(el('span', 'lead-c c3', fmtShort(r.netWorth)));
        row.appendChild(el('span', 'lead-c c4', (r.met != null ? r.met + '/' + r.total : '—')));
        row.appendChild(el('span', 'lead-c c5', fmtDate(r.at)));
        table.appendChild(row);
      });
      wrap.appendChild(table);
    }

    /* --- Приватность: «Анонимно» (только в MAX, где имя берётся из профиля) --- */
    if (me.external && window.FylPrivacy) {
      var priv = el('section', 'lead-privacy');
      var lab = el('label', 'lp-row');
      var lpTx = el('span', 'lp-tx');
      lpTx.appendChild(el('b', null, 'Анонимно'));
      lpTx.appendChild(el('span', null, 'Ваше имя и аватарка из MAX не будут видны другим в таблице лидеров. Результаты при этом засчитываются.'));
      lab.appendChild(lpTx);
      var sw = el('input', 'ios-switch');
      sw.type = 'checkbox';
      sw.setAttribute('aria-label', 'Скрыть имя и аватарку в таблице лидеров');
      /* Пока сервер не ответил, состояние неизвестно: переключатель
         ждёт, а не показывает «выключено», которое может быть неправдой. */
      var known = window.FylPrivacy.get();
      if (known === null) {
        sw.disabled = true;
        priv.classList.add('loading');
        lpTx.appendChild(el('span', 'lp-wait', 'Проверяем настройку…'));
        window.FylPrivacy.ready().then(function () {
          var v = window.FylPrivacy.get();
          priv.classList.remove('loading');
          var w8 = lpTx.querySelector('.lp-wait');
          if (w8) w8.remove();
          if (v === null) {
            lpTx.appendChild(el('span', 'lp-wait', 'Нет связи с сервером — настройку изменить пока нельзя'));
            return;
          }
          sw.checked = v;
          sw.disabled = false;
        });
      } else {
        sw.checked = known;
      }
      sw.onchange = function () {
        var want = sw.checked;
        sw.disabled = true;
        MaxBridge.haptic('light');
        window.FylPrivacy.set(want).then(function () {
          renderLeaders(G.leadersTab);
        }, function () {
          sw.checked = !want;
          sw.disabled = false;
          Fail.report('«Анонимно»', new Error('настройка не сохранилась, проверьте интернет и попробуйте ещё раз'));
        });
      };
      lab.appendChild(sw);
      priv.appendChild(lab);
      wrap.appendChild(priv);
    }

    /* --- Как вас подписывать --- */
    if (!me.external) {
      var nameBox = el('section', 'lead-name');
      nameBox.appendChild(el('div', 'section-label', 'Ваше имя в таблице'));
      var line = el('div', 'ln-line');
      var input = el('input', 'ln-input');
      input.setAttribute('type', 'text');
      input.setAttribute('maxlength', '24');
      input.setAttribute('placeholder', 'Как вас записывать');
      input.value = me.name || '';
      var save = el('button', 'ghost-btn small');
      save.appendChild(el('span', null, 'Сохранить'));
      save.onclick = function () {
        var v = Leaders.setName(input.value);
        MaxBridge.haptic('light');
        // Уже записанные партии этого устройства подписываются задним числом:
        // иначе первый результат навсегда остался бы «Анонимом».
        Leaders.list({}).forEach(function (r) {
          if (r.playerId === 'device') Leaders.rename(r.id, v || 'Аноним');
        });
        renderLeaders(G.leadersTab);
      };
      line.appendChild(input);
      line.appendChild(save);
      nameBox.appendChild(line);
      nameBox.appendChild(el('div', 'ln-hint',
        'Вне MAX таблица хранится только в этом браузере. Откройте игру в MAX — тогда имя и аватарка возьмутся из профиля, а результаты попадут в общую таблицу.'));
      wrap.appendChild(nameBox);
    }

    var acts = el('div', 'actions');
    acts.appendChild(backBtn());
    var cup = cupScenario();
    if (cup) {
      var cupLocked = levelLocked(cup.level);
      var go = el('button', 'primary-btn' + (cupLocked ? ' is-locked' : ''));
      if (cupLocked) go.appendChild(icon('lock'));
      go.appendChild(el('span', null, 'Играть соревнование'));
      go.appendChild(icon('arrow'));
      go.onclick = function () { MaxBridge.haptic('medium'); startScenario(cup); };
      acts.appendChild(go);
    }
    wrap.appendChild(acts);

    w.appendChild(wrap);
    addTabbar(w, 'leaders');
    mountScreen(w);
    resetScroll();
  }

  /* ЭКРАН: проигрыш */

  function renderGameOver() {
    G.screen = 'gameover';
    Current.clear();
    MaxBridge.backButton(true, renderMenu);
    var st = G.run.state;

    root.innerHTML = '';
    var w = el('div', 'screen report');
    w.appendChild(buildAppbar());
    var wrap = el('div', 'menu-wrap');

    var verdict = el('div', 'verdict miss');
    verdict.appendChild(el('div', 'verdict-kicker', 'Игра окончена'));
    verdict.appendChild(el('div', 'verdict-num', 'Пять лет не сложились'));
    verdict.appendChild(el('div', 'verdict-lab', st.gameOverReason || 'Условия жизни стали невыносимыми'));
    wrap.appendChild(verdict);

    MaxBridge.hapticNotify('error');

    wrap.appendChild(el('div', 'section-label', 'Что пошло не так'));
    var reasons = el('div', 'requirements');
    /* Проверяем ровно те условия, по которым движок заканчивает партию.
       Раньше голодные месяцы здесь не проверялись, и при этом финале блок
       «Что пошло не так» оставался пустым — заголовок был, строк не было. */
    var shown = 0;
    function reason(cond, text) {
      if (!cond) return;
      reasons.appendChild(reqRow(false, text));
      shown++;
    }
    reason(st.quality <= 5, 'Качество жизни: ' + Math.round(st.quality) + ' / 100');
    reason(st.calm <= 5, 'Спокойствие: ' + Math.round(st.calm) + ' / 100');
    reason(st.stats.hungryMonths >= 3,
      'Не хватало на еду ' + st.stats.hungryMonths + ' ' + plural(st.stats.hungryMonths, 'месяц', 'месяца', 'месяцев') + ' подряд');
    reason(st.stats.starvationMonths >= 2,
      'Не хватало на обязательные платежи ' + st.stats.starvationMonths + ' '
      + plural(st.stats.starvationMonths, 'месяц', 'месяца', 'месяцев') + ' подряд');
    // Подстраховка: причина всегда должна быть названа хотя бы одной строкой.
    if (!shown) reasons.appendChild(reqRow(false, st.gameOverReason || 'Условия жизни стали невыносимыми'));
    wrap.appendChild(reasons);

    // Показатели на момент проигрыша
    wrap.appendChild(el('div', 'section-label', 'Состояние на момент проигрыша'));
    var grid = el('div', 'kpi-grid');
    grid.appendChild(kpi('Наличные', fmt(st.cash), st.cash >= 0));
    grid.appendChild(kpi('Резерв', fmt(st.reserve), st.reserve >= 0));
    grid.appendChild(kpi('Спокойствие', Math.round(st.calm) + ' / 100', st.calm >= 55));
    grid.appendChild(kpi('Качество жизни', Math.round(st.quality) + ' / 100', st.quality >= 55));
    grid.appendChild(kpi('Силы', Math.round(st.energy) + ' / 100', st.energy >= 35));
    grid.appendChild(kpi('Долги', fmtShort(E.debtBalanceTotal(st)), E.debtBalanceTotal(st) === 0));
    grid.appendChild(kpi('Кредитный рейтинг',
      Math.round(st.creditScore) + ' · ' + E.creditTier(st.creditScore).label,
      st.creditScore >= 660));
    wrap.appendChild(grid);

    var actions = el('div', 'actions');
    var again = el('button', 'primary-btn');
    again.appendChild(icon('refresh'));
    again.appendChild(el('span', null, 'Попробовать снова'));
    again.onclick = function () { MaxBridge.haptic('medium'); startScenario(G.scenario); };
    actions.appendChild(again);

    var other = el('button', 'ghost-btn');
    other.appendChild(icon('layers'));
    other.appendChild(el('span', null, 'Другой сценарий'));
    other.onclick = function () { MaxBridge.haptic('light'); renderMenu(); };
    actions.appendChild(other);
    wrap.appendChild(actions);

    w.appendChild(wrap);
    mountScreen(w);
    resetScroll();
  }

  function reqRow(done, label) {
    var row = el('div', 'requirement ' + (done ? 'done' : 'miss'));
    var mark = el('span', 'req-mark');
    mark.appendChild(icon(done ? 'check' : 'close'));
    row.appendChild(mark);
    row.appendChild(el('span', 'req-label', label));
    return row;
  }

  /* ЭКРАН: итог пяти лет */

  /**
   * Итоговый балл 0–100 — только представление. Складывается из выполненных
   * условий сценария (главное) и того, в каком состоянии игрок пришёл к финалу.
   * Движок этот балл не использует: он не влияет ни на что, кроме экрана итога.
   */
  /** Лестница рангов и что каждый значит. Порядок — снизу вверх. */
  var GRADES = ['D', 'C', 'B', 'B+', 'A', 'S'];
  var GRADE_HINT = {
    D: 'ни одно условие не выполнено',
    C: 'выполнена меньше половины условий',
    B: 'выполнена часть условий',
    'B+': 'все условия выполнены',
    A: 'все условия и жизнь в порядке',
    S: 'всё до единого, без единого срыва'
  };

  /**
   * Вывод партии одной фразой.
   *
   * Собирается из того же, по чему считался балл: выполненные условия,
   * запас прочности, аккуратность с платежами и то, во что превратился
   * стартовый капитал. Никаких оценок вроде «отлично» — только факты,
   * из которых оценка следует сама.
   */
  function verdictLine(st, evaluation, nw, startNW) {
    var parts = [];
    var months = E.reserveMonths(st);
    var late = st.stats.late;
    var grew = startNW > 0 && nw > startNW ? nw / startNW : 0;

    if (!evaluation.done) {
      var missed = evaluation.requirements.filter(function (r) { return !r.done; });
      parts.push('не выполнено: ' + missed.map(function (r) {
        return String(r.label).toLowerCase();
      }).slice(0, 2).join(', '));
    }

    parts.push(months >= 3
      ? 'резерв на ' + months.toFixed(months >= 10 ? 0 : 1) + ' мес расходов'
      : months >= 1 ? 'резерва хватит на ' + months.toFixed(1) + ' мес'
      : 'подушки на чёрный день так и не появилось');

    parts.push(late === 0 ? 'ни одной просрочки'
      : 'просрочек: ' + late + (late > 3 ? ' — это и есть цена ставки по кредитам' : ''));

    if (grew >= 2) {
      var times = grew.toFixed(grew >= 10 ? 0 : 1);
      // «в 76 раза» — режет глаз. Дробное число всегда «раза», целое
      // склоняется по последней цифре, кроме второго десятка.
      var whole = times.indexOf('.') === -1 ? parseInt(times, 10) : null;
      var word = 'раза';
      if (whole != null) {
        var t2 = whole % 100, t1 = whole % 10;
        word = (t2 >= 11 && t2 <= 14) ? 'раз'
          : t1 === 1 ? 'раз' : (t1 >= 2 && t1 <= 4) ? 'раза' : 'раз';
      }
      parts.push('капитал вырос в ' + times + ' ' + word);
    }
    else if (nw < 0) parts.push('на финише вы в минусе');

    var text = parts.join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1) + '.';
  }

  /** Одно число итога: подпись сверху, значение снизу. */
  function vFact(label, value, tone) { return labelValue('div', 'vfact', 'span', 'vf-lab', 'vf-val', label, value, tone); }

  function resultScore(st, evaluation) {
    var goals = evaluation.total ? evaluation.met / evaluation.total : 0;
    var life = (clamp(st.calm, 0, 100) + clamp(st.quality, 0, 100) + clamp(st.energy, 0, 100)) / 300;
    var reserve = clamp(E.reserveMonths(st) / 3, 0, 1);
    return Math.round(clamp(100 * (goals * 0.55 + life * 0.28 + reserve * 0.17), 0, 100));
  }

  /**
   * Экран итогов.
   *
   * replay — сохранённая партия из истории. Тогда экран собирается заново
   * из seed и списка решений, но НИЧЕГО не записывает: результат уже был
   * засчитан в тот раз. Раньше запись шла прямо в начале функции, поэтому
   * повторный показ итогов удваивал бы партию в статистике и в таблице
   * лидеров — и именно поэтому вернуться на этот экран было нельзя.
   */
  function renderReport(replay) {
    G.screen = 'report';
    if (replay) {
      G.scenario = scenarioById(replay.scenarioId) || G.scenario;
      G.seed = replay.seed;
      G.choices = (replay.choices || []).map(function (c) { return c; });
      recompute();
    }
    // Возврат ведёт туда, откуда пришли: из истории — в историю, из
    // партии — в меню.
    var fromGame = !replay || replay === G.reportFresh;
    var shared = !!(replay && replay.shared);
    var home = fromGame || shared ? renderMenu : function () { renderHistory(); };
    MaxBridge.backButton(true, home);
    var reopen = function () { renderReport(replay); };
    G.replay = replay || null;
    var st = G.run.state;
    var nw = E.netWorth(st);
    var evaluation = E.evaluate(G.built, st);

    var score = resultScore(st, evaluation);
    /* Рекорд по сценарию читаем ДО записи партии: addRun ниже сам обновит
       его текущим результатом, и после записи «прошлый рекорд» всегда
       равнялся бы сегодняшнему. */
    var bestBefore = Store.data.best[G.scenario.id];
    var who = Leaders.me();
    var entry;

    if (replay) {
      // Повтор: ничего не записываем, строку в таблице ищем по её id.
      entry = Leaders.list({}).filter(function (r) { return r.id === replay.entryId; })[0]
        || { id: replay.entryId, name: replay.name || who.name || 'Аноним' };
    } else {
      Current.clear();
      var stamp = Date.now();
      var entryId = 'r' + stamp + '-' + Math.floor(Math.random() * 1e6).toString(36);

      G.reportFresh = {
        scenarioId: G.scenario.id,
        title: G.scenario.title,
        netWorth: Math.round(nw),
        calm: Math.round(st.calm),
        quality: Math.round(st.quality),
        energy: Math.round(st.energy),
        score: score,
        level: G.scenario.level,
        grade: evaluation.grade,
        goal: evaluation.done,
        at: stamp,
        // Партия целиком: по seed и решениям экран собирается заново.
        seed: G.seed,
        choices: G.choices.slice(),
        entryId: entryId
      };
      Store.addRun(G.reportFresh);

      /* Партия дошла до конца — значит, ей есть место в таблице.
         Запись уходит сразу, чтобы результат не потерялся, а подписать
         её именем можно прямо на этом экране. */
      entry = Leaders.submit({
        id: entryId,
        playerId: who.id,
        name: who.name || 'Аноним',
        scenarioId: G.scenario.id,
        title: G.scenario.title,
        level: G.scenario.level,
        cup: !!G.scenario.cup,
        score: score,
        netWorth: Math.round(nw),
        grade: evaluation.grade,
        met: evaluation.met,
        total: evaluation.total,
        at: stamp
      });
    }

    root.innerHTML = '';
    var w = el('div', 'screen report');
    w.appendChild(buildAppbar());
    var wrap = el('div', 'menu-wrap');

    /*
     * Финальный экран истории
     *       Одна карточка вместо трёх разрозненных блоков. Раньше балл, ранг и
     *       капитал стояли по краям широкой строки с провалом посередине, условия
     *       сценария висели отдельным рядом чипов под карточкой, а сам ранг был
     *       буквой без всякого масштаба: «A» — это близко к пределу или нет?
     *       Теперь всё держится вместе: шапка называет партию, крупный балл
     *       стоит рядом с рангом и шкалой рангов, под ними ряд чисел, за которые
     *       игрок и играл, и тут же — условия сценария.
     */
    var startNW = G.run.history.length ? G.run.history[0].netWorth : 0;
    var level = C.levels.filter(function (l) { return l.id === G.scenario.level; })[0];

    // Чужая партия: кто играл и что здесь можно посмотреть
    if (shared) {
      var sb = el('section', 'shared-banner');
      var sbt = el('div', 'sb-text');
      sbt.appendChild(el('div', 'sb-kicker', 'Результат по ссылке'));
      sbt.appendChild(el('div', 'sb-title', 'Партия игрока «' + replay.name + '»'));
      sbt.appendChild(el('div', 'sb-sub', 'Ниже — как менялся итог и что решалось в каждом месяце. Нажмите на график, чтобы разобрать месяц.'));
      sb.appendChild(sbt);
      if (!(Store.data.runs || []).length) {
        var sbGo = el('button', 'primary-btn');
        sbGo.appendChild(el('span', null, 'Сыграть самому'));
        sbGo.appendChild(icon('arrow'));
        sbGo.onclick = function () { MaxBridge.haptic('medium'); renderMenu(); };
        sb.appendChild(sbGo);
      }
      wrap.appendChild(sb);
    }

    var verdict = el('section', 'verdict' + (evaluation.done ? ' ok' : ' miss'));

    var vhead = el('div', 'verdict-head');
    vhead.appendChild(el('span', 'verdict-kicker', 'Пять лет спустя'));
    vhead.appendChild(el('span', 'vh-dot'));
    vhead.appendChild(el('span', 'verdict-scen', G.scenario.title));
    if (level) {
      vhead.appendChild(el('span', 'vh-dot'));
      vhead.appendChild(el('span', 'verdict-level', level.title));
    }
    verdict.appendChild(vhead);

    var scoreRow = el('div', 'score-row');
    var big = el('div', 'score-big');
    big.appendChild(el('div', 'score-lab', shared ? 'Результат игрока' : 'Ваш результат'));
    var num = el('div', 'score-num');
    num.appendChild(el('span', null, String(score)));
    num.appendChild(el('span', 'score-max', '/ 100'));
    big.appendChild(num);
    big.appendChild(el('div', 'score-name', 'Финансовая устойчивость'));
    scoreRow.appendChild(big);

    var gradeBox = el('div', 'grade-box');
    gradeBox.appendChild(el('div', 'grade-lab', 'Ранг'));
    gradeBox.appendChild(el('div', 'grade-val', evaluation.grade));
    gradeBox.appendChild(el('div', 'grade-hint', GRADE_HINT[evaluation.grade] || ''));
    scoreRow.appendChild(gradeBox);

    /* Одна фраза о том, чем всё кончилось. Балл и ранг — числа, а вывод
       по-русски игрок иначе делает сам, и не всегда верно. Заодно она
       занимает правую половину строки, которая до этого пустовала. */
    var say = el('div', 'verdict-say');
    say.appendChild(el('div', 'vs-lab', evaluation.done ? 'Что получилось' : 'Чего не хватило'));
    say.appendChild(el('div', 'vs-text', verdictLine(st, evaluation, nw, startNW)));
    scoreRow.appendChild(say);
    verdict.appendChild(scoreRow);

    // Шкала рангов: видно, куда попал результат и что было бы выше.
    var scale = el('div', 'grade-scale');
    GRADES.forEach(function (g) {
      var cell = el('span', 'gs-cell' + (g === evaluation.grade ? ' on' : ''));
      cell.appendChild(el('span', null, g));
      scale.appendChild(cell);
    });
    verdict.appendChild(scale);

    /* Числа, ради которых партия и игралась. Каждое — ответ на вопрос,
       который иначе пришлось бы считать в уме. */
    var record = bestBefore == null || nw > bestBefore;
    /* Один список — и для панели, и для картинки, которую игрок сохраняет.
       Пока они собирались порознь, картинка показывала другие показатели
       в другом порядке. */
    var verdictFacts = [
      ['Итоговый капитал', fmt(nw), nw >= 0 ? 'good' : 'bad'],
      ['Изменение за пять лет',
        (nw - startNW >= 0 ? '+' : '−') + fmt(Math.abs(Math.round(nw - startNW))).replace('−', ''),
        nw - startNW >= 0 ? 'good' : 'bad'],
      ['Условия сценария', evaluation.met + ' из ' + evaluation.total,
        evaluation.done ? 'good' : 'warn'],
      [bestBefore == null ? 'Первый результат здесь'
        : record ? 'Личный рекорд побит' : 'Ваш рекорд по сценарию',
        fmtShort(bestBefore == null ? nw : Math.max(bestBefore, nw)),
        record ? 'good' : null]
    ];
    var facts = el('div', 'verdict-facts');
    verdictFacts.forEach(function (f) { facts.appendChild(vFact(f[0], f[1], f[2])); });
    verdict.appendChild(facts);

    // Условия сценария — внутри карточки: это часть результата, а не сноска.
    var reqs = el('div', 'requirements');
    evaluation.requirements.forEach(function (r) {
      reqs.appendChild(reqRow(r.done, r.label));
    });
    verdict.appendChild(reqs);
    wrap.appendChild(verdict);

    MaxBridge.hapticNotify(evaluation.done ? 'success' : 'warning');

    /* Четыре характеристики крупно */
    wrap.appendChild(el('div', 'section-label', 'Каким вы пришли к финалу'));
    var four = el('div', 'final-stats');
    four.appendChild(finalStat('wallet', 'Резерв', E.reserveMonths(st).toFixed(1) + ' мес',
      clamp(E.reserveMonths(st) / 3 * 100, 0, 100), 'money'));
    four.appendChild(finalStat('shield', 'Спокойствие', Math.round(st.calm) + ' / 100', st.calm, 'calm'));
    four.appendChild(finalStat('heart', 'Жизнь', Math.round(st.quality) + ' / 100', st.quality, 'quality'));
    four.appendChild(finalStat('bolt', 'Силы', Math.round(st.energy) + ' / 100', st.energy, 'energy'));
    wrap.appendChild(four);

    /* Разбор считается ровно один раз и кормит сразу всё: и самое дорогое
       решение, и раздел «Разбор», и линию идеальной партии на графике. */
    var cfAll = E.counterfactualList(G.built, G.seed, G.choices, 0);
    var cfList = cfAll.slice(0, 4);
    var cf = cfAll[0] || null;

    /* «Идеальный выбор» рисуем, только если он и правда лучше вашего:
       линия, совпадающая с вашей, ничего не добавляет, а подпись рядом
       с ней читалась бы как насмешка. */
    var ideal = E.idealRun(G.built, G.seed, G.choices, null, cfAll);
    if (ideal && E.netWorth(ideal.state) - E.netWorth(st) < 1) ideal = null;
    var avg = E.averageHistory(G.built, G.seed, 5, null, G.run.history.length);

    /* Решения по месяцам: что было выбрано, что было лучшим и во сколько
       обошлась разница. Отсюда и берётся разбор по клику на график. */
    var byMonth = {};
    var known = {};
    function altOf(ev, id) {
      var list = (ev && ev.choices) || [];
      for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }
    function addDecision(month, rec) {
      if (month == null) return;
      (byMonth[month] = byMonth[month] || []).push(rec);
    }
    cfAll.forEach(function (r) {
      known[r.event.id] = true;
      addDecision(r.month, {
        event: r.event,
        chosen: r.chosen,
        best: r.up ? altOf(r.event, r.up.id) : null,
        gain: r.up ? r.up.delta : 0,
        worst: r.delta < 0 ? r : null
      });
    });
    (G.choices || []).forEach(function (c) {
      if (!c || c.type === 'trade' || known[c.eventId]) return;
      var ev = (G.built.events || []).filter(function (e) { return e.id === c.eventId; })[0];
      if (!ev) return;
      known[ev.id] = true;
      addDecision(ev.month, { event: ev, chosen: altOf(ev, c.choiceId), best: null, gain: 0 });
    });

    var decisions = [];
    Object.keys(byMonth).forEach(function (m) {
      decisions.push({
        month: +m,
        better: byMonth[m].some(function (d) { return d.best && d.gain > 0; })
      });
    });

    wrap.appendChild(el('div', 'section-label', 'Как менялся ваш итог'));
    wrap.appendChild(buildChart([
      { key: 'mine', label: 'Ваша партия', points: G.run.history },
      cf ? { key: 'alt', label: 'Если бы выбрали иначе', points: cf.history } : null,
      ideal ? { key: 'ideal', label: 'Идеальный выбор', points: ideal.history } : null,
      avg ? { key: 'avg', label: 'Среднестатистический', points: avg } : null
    ], {
      decisions: decisions,
      detail: function (m) { return buildMonthDetail(m, byMonth, st, G.run.history); }
    }));

    if (cf) {
      var alt = el('div', 'counterfactual');
      alt.appendChild(el('div', 'cf-kicker', 'Самое дорогое решение за пять лет'));
      alt.appendChild(el('div', 'cf-title', cf.event.title));
      var cfl = el('div', 'cf-lines');
      cfl.appendChild(cfRow('Вы выбрали', cf.chosen.label, false));
      cfl.appendChild(cfRow('Альтернатива', cf.alternative.label, false));
      alt.appendChild(cfl);
      var deltaBox = el('div', 'cf-delta ' + (cf.delta > 0 ? 'worse' : 'better'));
      // Знак ставим только когда альтернатива была выгоднее: минус перед
      // суммой, которую игрок выиграл своим решением, читался как потеря.
      deltaBox.appendChild(el('span', 'cf-delta-num',
        (cf.delta > 0 ? '+' : '') + fmt(Math.abs(cf.delta)).replace('−', '')));
      deltaBox.appendChild(el('span', 'cf-delta-lab',
        cf.delta > 0 ? 'столько вы бы имели, выбрав иначе' : 'ваш выбор оказался выгоднее на эту сумму'));
      alt.appendChild(deltaBox);
      wrap.appendChild(alt);
    }

    /* Разбор: что стоило дороже всего */
    if (cfList.length) {
      wrap.appendChild(el('div', 'section-label', 'Разбор: решения, которые решили итог'));
      var rnote = el('div', 'review-note');
      rnote.textContent = 'Партия пересчитана с начала для каждого варианта. Разница в капитале — это цена одного этого решения, а не совпадение.';
      wrap.appendChild(rnote);
      wrap.appendChild(buildReviewDecisions(cfList));
    }

    /* Советы по этой партии */
    var advice = adviceFor(st, evaluation);
    if (advice.length) {
      wrap.appendChild(el('div', 'section-label', 'Что стоит изменить в следующий раз'));
      wrap.appendChild(buildAdvice(advice));
    }

    /* Ключевые решения этой партии */
    var keyMoments = buildKeyMoments(st);
    if (keyMoments) {
      wrap.appendChild(el('div', 'section-label', 'Ключевые события вашей истории'));
      wrap.appendChild(keyMoments);
    }

    // Исходы рискованных решений. Показываем отдельно, чтобы игрок различал
    // качество решения и качество удачи — это главная мысль карточки «Риск».
    if (st.outcomes && st.outcomes.length) {
      wrap.appendChild(el('div', 'section-label', 'Чем закончились ваши ставки'));
      var box = el('div', 'outcomes');
      st.outcomes.forEach(function (o) {
        var row = el('div', 'outcome ' + (o.good ? 'good' : 'bad'));
        row.appendChild(el('span', 'oc-month', MONTHS[o.month % 12]));
        row.appendChild(el('span', 'oc-text', o.label));
        box.appendChild(row);
      });
      var lucky = st.stats.luckyBreaks;
      var note = el('div', 'outcomes-note');
      note.textContent = 'Удачных исходов ' + lucky + ' из ' + st.stats.gambles +
        '. Решение оценивают по тому, что было известно на момент выбора, а не по тому, чем всё кончилось.';
      box.appendChild(note);
      wrap.appendChild(box);
    }

    // Итог вложений: отдельно, потому что «выросло на бумаге» и «получено
    // деньгами» — разные вещи, и в отчёте это должно быть видно.
    if (st.stats.trades > 0 || (st.portfolio && st.portfolio.length)) {
      wrap.appendChild(el('div', 'section-label', 'Чем закончились вложения'));
      wrap.appendChild(buildInvestSummary(st));
    }

    wrap.appendChild(el('div', 'section-label', 'Куда ушли деньги за пять лет'));
    wrap.appendChild(buildFlows(st));

    // Тихие расходы отдельной строкой — самое неприятное открытие отчёта
    if (st.flows.subs > 0) {
      var quiet = el('div', 'quiet-box');
      quiet.appendChild(el('div', 'quiet-lab', 'Подписки и мелкие списания'));
      quiet.appendChild(el('div', 'quiet-num', fmt(st.flows.subs)));
      quiet.appendChild(el('div', 'quiet-note',
        'Ни одно из этих списаний не проходило через ваше решение. Именно поэтому они не ощущались.'));
      wrap.appendChild(quiet);
    }

    // Показатели
    wrap.appendChild(el('div', 'section-label', 'Итоги'));
    var grid = el('div', 'kpi-grid');
    grid.appendChild(kpi('Спокойствие', Math.round(st.calm) + ' / 100', st.calm >= 55));
    grid.appendChild(kpi('Качество жизни', Math.round(st.quality) + ' / 100', st.quality >= 55));
    grid.appendChild(kpi('Силы', Math.round(st.energy) + ' / 100', st.energy >= 35));
    grid.appendChild(kpi('Доверие близких', Math.round(st.trust) + ' / 100', st.trust >= 50));
    grid.appendChild(kpi('Резерв', E.reserveMonths(st).toFixed(1) + ' мес', E.reserveMonths(st) >= 3));
    grid.appendChild(kpi('Долги', fmtShort(E.debtBalanceTotal(st)), E.debtBalanceTotal(st) === 0));
    grid.appendChild(kpi('Проценты и штрафы', fmtShort(st.flows.interest + st.flows.fees + st.flows.feesOnDebt), (st.flows.interest + st.flows.fees + st.flows.feesOnDebt) < 15000));
    grid.appendChild(kpi('Просрочки', String(st.stats.late), st.stats.late === 0));
    grid.appendChild(kpi('Взято кредитов', String(st.stats.loansTaken || 0), (st.stats.loansTaken || 0) === 0));
    grid.appendChild(kpi('Кредитный рейтинг',
      Math.round(st.creditScore) + ' · ' + E.creditTier(st.creditScore).label,
      st.creditScore >= 660));
    if (st.stats.creditRefused > 0) {
      grid.appendChild(kpi('Отказов банка', String(st.stats.creditRefused), false));
    }
    if (st.stats.scamHit + st.stats.scamAvoided > 0) {
      grid.appendChild(kpi('Схемы распознаны', st.stats.scamAvoided + ' из ' + (st.stats.scamHit + st.stats.scamAvoided), st.stats.scamHit === 0));
    }
    var fe = G.forecastErrors.length
      ? (100 - Math.min(100, 100 * G.forecastErrors.reduce(function (a, b) { return a + b; }, 0) / G.forecastErrors.length)).toFixed(0) + '%'
      : '—';
    grid.appendChild(kpi('Точность оценок', fe, true));
    wrap.appendChild(grid);

    // Открытые карточки
    if (st.concepts.length) {
      wrap.appendChild(el('div', 'section-label', 'Открыто в этой партии'));
      var cw = el('div', 'concept-chips');
      st.concepts.forEach(function (id) {
        var c = C.concepts[id];
        if (!c) return;
        var chip = el('button', 'cchip');
        chip.appendChild(icon('spark'));
        chip.appendChild(el('span', null, c.title));
        chip.onclick = function () { MaxBridge.haptic('light'); showConceptModal(id); };
        cw.appendChild(chip);
      });
      wrap.appendChild(cw);
    }

    /*
     * Достижения, открытые этой партией
     *       При повторном просмотре проверка не запускается: достижения уже
     *       открыты, и «открыто достижений» во второй раз было бы неправдой.
     *       Зато рядом появляется вход в общий список — и возврат оттуда
     *       ведёт обратно сюда, а не в меню.
     */
    var fresh = replay ? [] : Achievements.check({
      state: st, finished: true, score: score, grade: evaluation.grade,
      met: evaluation.met, total: evaluation.total, history: G.run.history
    });
    if (fresh.length) {
      wrap.appendChild(el('div', 'section-label', 'Открыто достижений: ' + fresh.length));
      var ab = el('div', 'ach-fresh');
      fresh.forEach(function (a) { ab.appendChild(achCard(a, true)); });
      wrap.appendChild(ab);
    }
    if (!shared) {
    var achGo = el('button', 'ghost-btn small ach-go');
    achGo.appendChild(icon('spark'));
    achGo.appendChild(el('span', null, fresh.length ? 'Все достижения' : 'Достижения'));
    achGo.onclick = function () {
      MaxBridge.haptic('light');
      leaveTo(renderAchievements, reopen);
    };
    wrap.appendChild(achGo);

    /* Место в таблице */
    var place = Leaders.list({ cupOnly: !!G.scenario.cup })
      .map(function (r) { return r.id; }).indexOf(entry.id) + 1;
    var lead = el('section', 'lead-result');
    var lr = el('div', 'lr-line');
    lr.appendChild(el('span', 'lr-place', place > 0 ? '#' + place : '—'));
    var lrt = el('div', 'lr-text');
    lrt.appendChild(el('div', 'lr-title', G.scenario.cup
      ? 'Место в таблице соревнования'
      : 'Место среди всех доигранных партий'));
    lrt.appendChild(el('div', 'lr-sub', 'Балл ' + score + ' · подписано как «' + entry.name + '»'));
    lr.appendChild(lrt);
    var lrGo = el('button', 'ghost-btn small');
    lrGo.appendChild(el('span', null, 'Таблица'));
    lrGo.onclick = function () {
      MaxBridge.haptic('light');
      leaveTo(function () { renderLeaders(G.scenario.cup ? 'cup' : 'all'); }, reopen);
    };
    lr.appendChild(lrGo);
    lead.appendChild(lr);

    // Подписать результат можно прямо здесь: имя спрашивается один раз
    // и запоминается, а в MAX оно и так известно из профиля.
    if (!who.external) {
      var nline = el('div', 'ln-line');
      var ninput = el('input', 'ln-input');
      ninput.setAttribute('type', 'text');
      ninput.setAttribute('maxlength', '24');
      ninput.setAttribute('placeholder', 'Ваше имя для таблицы');
      ninput.value = who.name || '';
      var nsave = el('button', 'ghost-btn small');
      nsave.appendChild(el('span', null, 'Подписать'));
      nsave.onclick = function () {
        var v = Leaders.setName(ninput.value) || 'Аноним';
        Leaders.list({}).forEach(function (r) { if (r.playerId === 'device') Leaders.rename(r.id, v); });
        entry.name = v;
        MaxBridge.haptic('light');
        renderLeaders(G.scenario.cup ? 'cup' : 'all');
      };
      nline.appendChild(ninput);
      nline.appendChild(nsave);
      lead.appendChild(nline);
    }
    wrap.appendChild(lead);
    }

    // Действия
    var actions = el('div', 'actions');
    if (shared) {
      // Чужая партия: сыграть самому — главное действие
      var mine = el('button', 'primary-btn');
      mine.appendChild(icon('play'));
      var open = !levelLocked(G.scenario.level);
      mine.appendChild(el('span', null, open ? 'Сыграть этот сценарий' : 'Сыграть самому'));
      mine.onclick = function () { MaxBridge.haptic('medium'); if (open) startScenario(G.scenario); else renderMenu(); };
      actions.appendChild(mine);
      var toMenu = el('button', 'ghost-btn');
      toMenu.appendChild(icon('layers'));
      toMenu.appendChild(el('span', null, 'Все сценарии'));
      toMenu.onclick = function () { MaxBridge.haptic('light'); renderMenu(); };
      actions.appendChild(toMenu);
      wrap.appendChild(actions);
      w.appendChild(wrap);
      mountScreen(w);
      resetScroll();
      return;
    }
    var again = el('button', 'primary-btn');
    again.appendChild(icon('refresh'));
    again.appendChild(el('span', null, 'Пройти пять лет заново'));
    again.onclick = function () { MaxBridge.haptic('medium'); startScenario(G.scenario); };
    actions.appendChild(again);

    var other = el('button', 'ghost-btn');
    other.appendChild(icon('layers'));
    other.appendChild(el('span', null, 'Другой сценарий'));
    other.onclick = function () { MaxBridge.haptic('light'); renderMenu(); };
    actions.appendChild(other);

    // Картинкой — то, что реально показывают друзьям и вешают в отчёт
    var pngBtn = el('button', 'ghost-btn');
    pngBtn.appendChild(icon('spark'));
    var pngLabel = el('span', null, 'Картинкой');
    pngBtn.appendChild(pngLabel);
    pngBtn.onclick = function () {
      MaxBridge.haptic('light');
      /* Картинка собирается из тех же величин, что и панель наверху
         экрана: те же подписи, тот же порядок, те же цвета итога. Иначе
         сохранённый результат выглядел бы как результат другой игры. */
      exportResultImage({
        score: score,
        grade: evaluation.grade,
        gradeHint: GRADE_HINT[evaluation.grade] || '',
        grades: GRADES,
        done: evaluation.done,
        scenario: G.scenario.title,
        level: level ? level.title : '',
        sayLab: evaluation.done ? 'Что получилось' : 'Чего не хватило',
        say: verdictLine(st, evaluation, nw, startNW),
        facts: verdictFacts,
        reqs: evaluation.requirements.map(function (r) { return [!!r.done, r.label]; }),
        name: entry.name,
        sub: (G.scenario.cup ? 'соревнование · ' : '') +
             'место в таблице #' + (place > 0 ? place : '—') + ' · ' + fmtDate(Date.now())
      }, pngLabel);
    };
    actions.appendChild(pngBtn);

    var shareBtn = el('button', 'ghost-btn subtle');
    shareBtn.appendChild(icon('share'));
    var shareLabel = el('span', null, 'Поделиться');
    shareBtn.appendChild(shareLabel);
    shareBtn.onclick = function () {
      var text = 'Симулятор «Пять лет спустя», сценарий «' + G.scenario.title + '»: итог ' +
        fmt(nw) + ', спокойствие ' + Math.round(st.calm) + '/100. ' +
        (cf ? 'Самое дорогое решение обошлось в ' + fmt(Math.abs(cf.delta)) + '.' : '');
      MaxBridge.haptic('light');
      function plain() {
        shareLabel.textContent = 'Поделиться';
        var viaMax = MaxBridge.share(text);
        if (!viaMax) {
          shareLabel.textContent = 'Скопировано';
          setTimeout(function () { shareLabel.textContent = 'Поделиться'; }, 1600);
        }
      }
      // В MAX — ссылка: друг откроет итог и разбор каждого решения
      if (!window.FylShare) { plain(); return; }
      shareLabel.textContent = 'Готовим ссылку…';
      window.FylShare.create().then(function (res) {
        if (!res || !res.ok || !res.link) { plain(); return; }
        shareLabel.textContent = 'Поделиться';
        MaxBridge.shareLink(text + ' Посмотри мой разбор:', res.link).then(function (how) {
          if (how === 'copied') {
            shareLabel.textContent = 'Ссылка скопирована';
            setTimeout(function () { shareLabel.textContent = 'Поделиться'; }, 1800);
          }
        });
      }, plain);
    };
    actions.appendChild(shareBtn);
    wrap.appendChild(actions);

    w.appendChild(wrap);
    mountScreen(w);
    resetScroll();
  }

  /**
   * Итог по бирже. Отдельно показываем зафиксированный результат
   * (то, что реально стало деньгами) и то, что осталось лежать в бумагах.
   */
  function buildInvestSummary(st) {
    var box = el('div', 'invest-sum');

    var open = E.portfolioValue(st);
    var openCost = (st.portfolio || []).reduce(function (a, h) { return a + h.cost; }, 0);
    var unrealized = open - openCost;
    var realized = st.stats.realized || 0;

    var grid = el('div', 'kpi-grid');
    grid.appendChild(kpi('Вложено всего', fmtShort(st.stats.invested || 0) + ' ₽', true));
    grid.appendChild(kpi('Сделок', String(st.stats.trades || 0), true));
    grid.appendChild(kpi('Зафиксировано деньгами',
      (realized >= 0 ? '+' : '−') + fmtShort(Math.abs(Math.round(realized))) + ' ₽', realized >= 0));
    grid.appendChild(kpi('Комиссии брокера', fmtShort(Math.round(st.flows.tradeFees || 0)) + ' ₽',
      (st.flows.tradeFees || 0) < 3000));
    if (open > 0) {
      grid.appendChild(kpi('Осталось в бумагах', fmtShort(Math.round(open)) + ' ₽', true));
      grid.appendChild(kpi('Из них прибыль на бумаге',
        (unrealized >= 0 ? '+' : '−') + fmtShort(Math.abs(Math.round(unrealized))) + ' ₽', unrealized >= 0));
    }
    box.appendChild(grid);

    if (st.portfolio && st.portfolio.length) {
      var list = el('div', 'invest-list');
      st.portfolio.forEach(function (h) {
        var inst = instrumentById(h.instId);
        if (!inst) return;
        var value = E.holdingValue(st, h);
        var pct = h.cost > 0 ? (value - h.cost) / h.cost : 0;
        var row = el('div', 'invest-row ' + (pct >= 0 ? 'up' : 'down'));
        row.appendChild(el('span', 'ir-name', inst.name));
        row.appendChild(el('span', 'ir-cost', 'вложено ' + fmtShort(h.cost) + ' ₽'));
        row.appendChild(el('span', 'ir-val', fmt(Math.round(value))));
        row.appendChild(el('span', 'ir-pct', fmtPct(pct)));
        box.appendChild(list);
        list.appendChild(row);
      });
    }

    var note = el('div', 'invest-note');
    if ((st.stats.trades || 0) === 0) {
      note.textContent = 'За пять лет вы не сделали ни одной сделки. Это тоже решение: деньги на счёте не рискуют, но и не обгоняют инфляцию.';
    } else if (realized < 0 && unrealized > -realized) {
      note.textContent = 'Часть убытков вы зафиксировали продажей, хотя оставшиеся бумаги в итоге выросли. Это самая частая ошибка: продавать на падении, когда страшнее всего.';
    } else if ((st.stats.tradeLosses || 0) > (st.stats.tradeWins || 0)) {
      note.textContent = 'Убыточных продаж было больше, чем прибыльных. Дело редко в выборе бумаги — чаще в том, что деньги понадобились раньше, чем вложение успело сработать.';
    } else {
      note.textContent = 'Доход от вложений считается после комиссий и только по проданным бумагам. Пока актив не продан, прибыль существует лишь на экране.';
    }
    box.appendChild(note);
    return box;
  }

  function finalStat(ic, name, val, pct, key) {
    var c = el('div', 'fstat fstat-' + key);
    var head = el('div', 'fstat-head');
    head.appendChild(icon(ic));
    head.appendChild(el('span', 'fstat-name', name));
    c.appendChild(head);
    c.appendChild(el('div', 'fstat-val', val));
    var tr = el('div', 'fstat-track');
    var fill = el('i');
    fill.style.width = clamp(pct, 0, 100).toFixed(0) + '%';
    tr.appendChild(fill);
    c.appendChild(tr);
    return c;
  }

  /**
   * Хроника важного: берём из ленты записи, которые действительно
   * меняли ход истории (крупные суммы, долги, удачи и провалы).
   */
  function buildKeyMoments(st) {
    var picks = (st.timeline || []).filter(function (t) {
      if (t.type === 'month-up' || t.type === 'month-down') return false;
      return Math.abs(t.amount || 0) >= 15000 || t.type === 'debt' || t.type === 'bad' || t.type === 'good';
    });
    if (!picks.length) return null;
    picks.sort(function (a, b) { return Math.abs(b.amount || 0) - Math.abs(a.amount || 0); });
    picks = picks.slice(0, 8).sort(function (a, b) { return a.month - b.month; });

    var box = el('div', 'moments');
    picks.forEach(function (t) {
      var row = el('div', 'moment ' + (t.type || 'info'));
      var when = el('span', 'mo-when');
      when.appendChild(el('span', 'mo-year', 'Г' + (1 + Math.floor(t.month / 12))));
      when.appendChild(el('span', 'mo-month', MONTHS[t.month % 12]));
      row.appendChild(when);
      row.appendChild(el('i', 'mo-dot'));
      row.appendChild(el('span', 'mo-text', t.label));
      if (t.amount) row.appendChild(el('span', 'mo-amt', fmt(t.amount)));
      box.appendChild(row);
    });
    return box;
  }

  function cfRow(label, value) {
    var r = el('div', 'cf-row');
    r.appendChild(el('span', 'cf-row-lab', label));
    r.appendChild(el('span', 'cf-row-val', value));
    return r;
  }

  function kpi(label, value, good) {
    var c = el('div', 'kpi' + (good ? ' good' : ' bad'));
    c.appendChild(el('div', 'kpi-val', value));
    c.appendChild(el('div', 'kpi-lab', label));
    return c;
  }

  /*
   *  КАРТОЧКА ПРОФИЛЯ
   *
   *  Всё, что игра знает об игроке: рекорды, место в общей таблице, прогресс.
   *  Заодно честная проверка связи: строка состояния прямо говорит, взяты
   *  данные с сервера или только из памяти этого устройства.
   */

  function localProfile() {
    var runs = Store.data.runs || [];
    var best = 0, bestTitle = '';
    runs.forEach(function (r) {
      if ((r.score || 0) > best) { best = r.score || 0; bestTitle = r.title || ''; }
    });
    return {
      runs: runs.length,
      best: best,
      bestTitle: bestTitle,
      concepts: (Store.data.concepts || []).length,
      conceptsTotal: Object.keys(C.concepts).length,
      forecast: Store.avgForecastError()
    };
  }

  /*
   *  УЗКОЕ ОКНО НА КОМПЬЮТЕРЕ ИЛИ ПЛАНШЕТЕ
   *
   *  Игра открыта с компьютера, а окно браузера сжато до «телефонного»:
   *  узкое или вертикальное. Или это планшет, который держат вертикально.
   *  Телефонная вёрстка при этом работает, но играть в ней неудобно —
   *  половина экрана пустует. После заставки показываем совет по одному
   *  шагу: сначала «растяните окно» (или «поверните планшет») с мини-окном
   *  самой игры, которое растягивает курсор; как только размер подходит,
   *  совет сам переключается на «перезагрузите страницу». Это совет, а не
   *  запрет: «Продолжить» всегда под рукой и запоминается до конца сеанса.
   *
   *  Компьютер распознаётся по нескольким признакам сразу, а не по
   *  ширине окна: платформа MAX, подсказки браузера (userAgentData),
   *  строка браузера, указатель-мышь с наведением. Если сам монитор
   *  узкий и растянуть окно некуда — подсказку не показываем.
   */
  var SizeGuard = (function () {
    var MIN_W = 900;
    var SKIP_KEY = 'fin-sim-narrow-ok';
    var shown = false;

    function mq(q) { return feature(function () { return window.matchMedia(q).matches; }, false); }

    function isDesktop() {
      var W = window.WebApp;
      var plat = W && W.platform;
      if (plat === 'ios' || plat === 'android') return false;
      var uad = navigator.userAgentData;
      if (uad && uad.mobile === true) return false;
      var ua = navigator.userAgent || '';
      if (/Android|iPhone|iPad|iPod|Mobile|Windows Phone|Opera Mini|IEMobile|Silk|Kindle/i.test(ua)) return false;
      // iPad притворяется Mac, но выдаёт себя сенсорным экраном
      if (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1) return false;
      // Главный указатель — мышь или тачпад с наведением
      if (!(mq('(pointer:fine)') && mq('(hover:hover)'))) return false;
      return true;
    }

    function screenPortrait() {
      var sw = (window.screen && (screen.availWidth || screen.width)) || 0;
      var sh = (window.screen && (screen.availHeight || screen.height)) || 0;
      return sw && sh && sw < sh;
    }

    /** Окно «как у телефона»: узкое или вертикальное. */
    function narrow() {
      var w = window.innerWidth, h = window.innerHeight;
      if (w < MIN_W) return true;
      return !screenPortrait() && w < h;
    }

    /** Есть ли куда растянуть: монитор шире нужного и шире окна. */
    function canGrow() {
      var sw = (window.screen && (screen.availWidth || screen.width)) || 0;
      if (!sw) return true;
      return sw >= MIN_W && sw > window.innerWidth + 40;
    }

    function skipped() {
      return feature(function () { return sessionStorage.getItem(SKIP_KEY) === '1'; }, false);
    }

    /*
     * Планшет: сенсорный экран, у которого и короткая сторона не меньше
     * 600 px (у телефонов меньше), и длинная — от 900 px, то есть после
     * поворота игра встанет в широкую раскладку.
     */
    function isTablet() {
      var touch = (navigator.maxTouchPoints || 0) > 1 || mq('(pointer:coarse)');
      if (!touch) return false;
      var sw = (window.screen && (screen.width || screen.availWidth)) || 0;
      var sh = (window.screen && (screen.height || screen.availHeight)) || 0;
      return Math.min(sw, sh) >= 600 && Math.max(sw, sh) >= MIN_W;
    }

    function kind() {
      if (isDesktop()) return 'desktop';
      if (isTablet()) return 'tablet';
      return null;
    }

    /** Для планшета «узко» — это вертикальное положение или ширина меньше нужной. */
    function narrowFor(k) {
      if (k === 'tablet') return window.innerWidth < MIN_W || window.innerWidth < window.innerHeight;
      return narrow();
    }

    function should() {
      if (shown || skipped()) return false;
      var k = kind();
      if (k === 'desktop') return narrow() && canGrow();
      if (k === 'tablet') return narrowFor(k);
      return false;
    }

    /*
     * Мини-окно самой игры: телефонная раскладка главного экрана, курсор
     * тянет окно за углы, раскладка становится компьютерной, окно
     * перезагружается — галочка. На планшете вместо курсора окно
     * поворачивается. Разметка постоянная, без данных игрока.
     */
    var SCENE = '<div class="sgx-win"><div class="sgx-wb"><i></i><i></i><i></i><svg class="sgx-re" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg></div><div class="sgx-lay sgx-por"><div class="sgx-gab"><span class="sgx-glg">5</span><span class="sgx-sp"></span><i></i><i></i><i></i></div><div class="sgx-gcard"><div class="sgx-gk"></div><div class="sgx-gt">Пять лет<br>спустя</div><div class="sgx-gl"></div><div class="sgx-gl" style="width:80%"></div><div class="sgx-gn"><span>61</span><span>5</span><span>60</span></div><div class="sgx-gs"><b></b><i></i></div><div class="sgx-gs"><b></b><i></i></div><div class="sgx-gs"><b></b><i></i></div></div><div class="sgx-gcta"><i></i><u></u><s>Играть</s></div><div class="sgx-gtb"><i></i><i></i><i></i><i></i><i></i></div></div><div class="sgx-lay sgx-lan"><div class="sgx-gab"><span class="sgx-glg">5</span><span class="sgx-sp"></span><i></i><i></i><i></i><i></i></div><div class="sgx-gcard sgx-hr"><div class="sgx-hl"><div class="sgx-gk"></div><div class="sgx-gt">Пять лет спустя</div><div class="sgx-gl"></div><div class="sgx-gl" style="width:75%"></div><div class="sgx-gn"><span>61</span><span>5</span><span>60</span></div><div class="sgx-gs"><b></b><i></i></div><div class="sgx-gs"><b></b><i></i></div><div class="sgx-gs"><b></b><i></i></div></div><div class="sgx-pc"><div class="sgx-pr"><svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="none" stroke="var(--s3)" stroke-width="10"/><circle cx="32" cy="32" r="24" fill="none" stroke="var(--acc)" stroke-width="10" stroke-dasharray="151" stroke-dashoffset="75" transform="rotate(-90 32 32)"/></svg><div><div class="sgx-gl" style="opacity:.8;margin:0"></div><div class="sgx-gl"></div></div></div><div class="sgx-pf"><i></i><i></i><i></i></div><div class="sgx-pb2">Играть</div></div></div><div class="sgx-glv"><div class="sgx-lb"><i></i><i></i><i></i><i></i><i></i></div><div class="sgx-tk"><i></i><b></b></div></div><div class="sgx-gcta"><i></i><u></u><s>Начать партию</s></div></div><span class="sgx-ok"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg></span></div><div class="sgx-cur"><svg class="sgx-ar" viewBox="0 0 24 24"><path d="M5 3l13 8.6-6 1.3 3.6 6.8-2.6 1.3-3.6-6.8L5 18.6z" fill="#fff" stroke="#1d1a16" stroke-width="1.6" stroke-linejoin="round"/></svg><svg class="sgx-rs" viewBox="0 0 24 24"><path d="M4 4h6.5L8.2 6.3l9.5 9.5L20 13.5V20h-6.5l2.3-2.3-9.5-9.5L4 10.5z" fill="#fff" stroke="#1d1a16" stroke-width="1.5" stroke-linejoin="round"/></svg></div>';

    function show() {
      shown = true;
      var k = kind() || 'desktop';
      var tab = k === 'tablet';
      var wrap = el('div', 'sg-wrap');
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      wrap.setAttribute('aria-labelledby', 'sg-title');

      var card = el('div', 'sg-card');
      // Как большая карточка сценария: цветная плашка, счётчик шага, крупный заголовок
      var top = el('div', 'sg-top');
      var pill = el('span', 'sg-pill');
      var pIcon = el('span', 'sg-pill-ic');
      var kText = el('span');
      pill.appendChild(pIcon);
      pill.appendChild(kText);
      top.appendChild(pill);
      var kStep = el('span', 'sg-stepno');
      top.appendChild(kStep);
      card.appendChild(top);
      var title = el('h2', 'sg-title');
      title.id = 'sg-title';
      card.appendChild(title);
      var text = el('p', 'sg-text');
      card.appendChild(text);

      var stage = el('div', 'sg-stage' + (tab ? ' sgx-tab' : ''));
      stage.setAttribute('aria-hidden', 'true');
      stage.title = 'Показать ещё раз';
      var scene = el('div', 'sgx-scene');
      scene.innerHTML = SCENE;
      stage.appendChild(scene);
      card.appendChild(stage);

      var sizeBox = el('div', 'sg-size');
      var sIcon = el('span', 'sg-size-ic');
      var size = el('span');
      sizeBox.appendChild(sIcon);
      sizeBox.appendChild(size);
      card.appendChild(sizeBox);

      var reload = el('button', 'primary-btn sg-reload');
      reload.setAttribute('type', 'button');
      reload.appendChild(icon('refresh'));
      reload.appendChild(el('span', null, 'Перезагрузить'));
      reload.onclick = function () { feature(function () { location.reload(); }); };
      card.appendChild(reload);

      var stay = el('button', 'link-btn sg-stay');
      stay.setAttribute('type', 'button');
      stay.onclick = function () {
        feature(function () { sessionStorage.setItem(SKIP_KEY, '1'); });
        close();
      };
      card.appendChild(stay);
      wrap.appendChild(card);

      function fit() {
        var r = stage.getBoundingClientRect ? stage.getBoundingClientRect() : null;
        if (r && r.width && r.height) scene.style.setProperty('--k', Math.max(0.3, Math.min(r.width / 300, r.height / 190)).toFixed(3));
      }
      function play() {
        scene.classList.remove('sgx-done');
        scene.classList.remove('sgx-play');
        void scene.offsetWidth; // перезапуск CSS-анимации
        scene.classList.add('sgx-play');
      }
      stage.onclick = function () { if (!wrap.classList.contains('ready')) play(); };

      var was = null;
      function paint() {
        var good = !narrowFor(k);
        wrap.classList.toggle('ready', good);
        kText.textContent = good ? 'Размер подходит' : (tab ? 'Совет для планшета' : 'Окно узковато');
        pIcon.innerHTML = '';
        pIcon.appendChild(icon(good ? 'check' : (tab ? 'refresh' : 'alert')));
        sIcon.innerHTML = '';
        sIcon.appendChild(icon(good ? 'check' : 'layers'));
        kStep.textContent = good ? 'шаг 2 из 2' : 'шаг 1 из 2';
        title.textContent = good ? 'Теперь перезагрузите страницу'
          : (tab ? 'Поверните планшет горизонтально' : 'Растяните окно за угол');
        text.textContent = good
          ? (tab ? 'Кнопкой ниже — игра соберётся под новый размер.' : 'Кнопкой ниже или F5 — игра соберётся под новый размер.')
          : (tab ? 'Тогда решение, деньги и график встанут рядом.' : 'Или разверните его на весь экран — тогда решение, деньги и график встанут рядом.');
        size.textContent = (tab ? 'Экран ' : 'Окно ') + window.innerWidth + ' × ' + window.innerHeight +
          (good ? ' — подходит' : ' — узковато');
        stay.textContent = good ? 'Продолжить без перезагрузки' : (tab ? 'Продолжить так' : 'Продолжить в узком окне');
        if (good !== was) {
          if (good) { scene.classList.remove('sgx-play'); scene.classList.add('sgx-done'); }
          else play();
          was = good;
        }
        fit();
      }
      var rt = 0;
      function onResize() { clearTimeout(rt); rt = setTimeout(paint, 60); }
      function onKey(e) { if (e.key === 'Escape') stay.onclick(); }
      function close() {
        window.removeEventListener('resize', onResize);
        document.removeEventListener('keydown', onKey);
        wrap.classList.remove('in');
        lockScroll(false);
        setTimeout(function () { wrap.remove(); }, 220);
      }
      window.addEventListener('resize', onResize);
      document.addEventListener('keydown', onKey);

      document.body.appendChild(wrap);
      paint();
      lockScroll(true);
      requestAnimationFrame(function () {
        wrap.classList.add('in');
        fit();
        feature(function () { reload.focus({ preventScroll: true }); });
      });
    }

    return {
      isDesktop: isDesktop,
      narrow: narrow,
      /** Показать подсказку, если это компьютер с «телефонным» окном. */
      maybeShow: function () { if (should()) show(); }
    };
  })();

  /*
   *  ПРИГЛАШЕНИЕ ДРУЗЕЙ (блок в профиле)
   *
   *  Ссылку выдаёт сервер: https://max.ru/<бот>?startapp=ref_<код>.
   *  Друг открывает игру по ней, MAX подписывает start_param — и сервер
   *  знает, кто кого позвал. Засчитывается друг после первой доигранной
   *  партии: так пустые заходы по ссылке ничего не дают.
   *
   *  Пока сервер отвечает, показываем то, что помним с прошлого раза.
   */
  function plainLink(link) {
    return String(link || '').replace(/^https?:\/\//, '');
  }

  function buildReferralBox() {
    var box = el('section', 'rf-box');

    var head = el('div', 'rf-head');
    var ic = el('span', 'rf-ic');
    ic.appendChild(icon('users'));
    head.appendChild(ic);
    var ht = el('div', 'rf-htext');
    ht.appendChild(el('div', 'rf-title', 'Пригласить друга'));
    ht.appendChild(el('div', 'rf-sub', 'Друг засчитается, когда доиграет свою первую партию'));
    head.appendChild(ht);
    box.appendChild(head);

    // Счётчик и ступени значков: 1, 3, 10 друзей
    var stats = el('div', 'rf-stats');
    var num = el('div', 'rf-num', '—');
    var numLab = el('div', 'rf-num-lab', 'друзей засчитано');
    var numWrap = el('div', 'rf-count');
    numWrap.appendChild(num);
    numWrap.appendChild(numLab);
    stats.appendChild(numWrap);
    var steps = el('div', 'rf-steps');
    var stepNodes = Achievements.social().map(function (a) {
      var st = el('div', 'rf-step');
      st.title = a.title + ': ' + a.hint;
      var dotEl = el('span', 'rf-step-dot');
      dotEl.appendChild(icon('check'));
      st.appendChild(dotEl);
      st.appendChild(el('span', 'rf-step-n', String(a.need)));
      steps.appendChild(st);
      return { a: a, node: st };
    });
    stats.appendChild(steps);
    box.appendChild(stats);
    var pendingLine = el('div', 'rf-pending');
    pendingLine.hidden = true;
    box.appendChild(pendingLine);

    // Ссылка и кнопки
    var linkRow = el('div', 'rf-link');
    var linkText = el('span', 'rf-url');
    linkText.appendChild(skel('68%', 'sk-link'));
    linkText.appendChild(skelSay('Загружаем вашу ссылку…'));
    linkRow.appendChild(linkText);
    var copyBtn = el('button', 'rf-copy');
    copyBtn.setAttribute('type', 'button');
    copyBtn.setAttribute('aria-label', 'Скопировать ссылку');
    copyBtn.appendChild(icon('copy'));
    copyBtn.disabled = true;
    linkRow.appendChild(copyBtn);
    box.appendChild(linkRow);

    var shareBtn = el('button', 'primary-btn rf-share');
    shareBtn.setAttribute('type', 'button');
    shareBtn.appendChild(icon('share'));
    shareBtn.appendChild(el('span', null, 'Поделиться ссылкой'));
    shareBtn.disabled = true;
    box.appendChild(shareBtn);

    var note = el('div', 'rf-note');
    note.setAttribute('role', 'status');
    note.setAttribute('aria-live', 'polite');
    box.appendChild(note);

    var friendsBox = el('div', 'rf-friends');
    friendsBox.hidden = true;
    box.appendChild(friendsBox);

    var byLine = el('div', 'rf-by');
    byLine.hidden = true;
    box.appendChild(byLine);

    var link = null;
    var noteT = 0;
    function say(text, tone) {
      note.textContent = text;
      note.className = 'rf-note show' + (tone ? ' ' + tone : '');
      clearTimeout(noteT);
      noteT = setTimeout(function () { note.className = 'rf-note'; }, 3200);
    }

    function paintSteps(n) {
      stepNodes.forEach(function (x) { x.node.classList.toggle('on', n >= x.a.need); });
    }

    function shareText() {
      return 'Сыграй в «Пять лет спустя» — симулятор взрослой жизни: зарплата, аренда, ' +
        'кредиты и первые накопления за 20 минут. Проверь, чем кончатся твои пять лет:';
    }

    shareBtn.onclick = function () {
      if (!link) return;
      MaxBridge.haptic('light');
      MaxBridge.shareLink(shareText(), link).then(function (how) {
        if (how === 'copied') say('Ссылка скопирована — отправьте её другу', 'good');
        else if (how === 'failed') say('Не получилось поделиться. Скопируйте ссылку вручную', 'bad');
      });
    };
    copyBtn.onclick = function () {
      if (!link) return;
      copyText(link).then(function (ok) {
        MaxBridge.hapticNotify(ok ? 'success' : 'error');
        say(ok ? 'Ссылка скопирована' : 'Не получилось скопировать', ok ? 'good' : 'bad');
      });
    };

    function update(r) {
      if (!r) return;
      link = r.link || null;
      var n = Math.max(0, r.invited | 0);
      num.textContent = String(n);
      numLab.textContent = plural(n, 'друг засчитан', 'друга засчитано', 'друзей засчитано');
      paintSteps(n);
      if (link) {
        linkText.textContent = plainLink(link);
        copyBtn.disabled = false;
        shareBtn.disabled = false;
      }
      var pend = Math.max(0, r.pending | 0);
      pendingLine.hidden = !pend;
      if (pend) {
        pendingLine.textContent = pend + ' ' + plural(pend, 'друг ещё играет', 'друга ещё играют', 'друзей ещё играют') +
          ' первую партию';
      }
      var fr = r.friends || [];
      friendsBox.hidden = !fr.length;
      friendsBox.innerHTML = '';
      fr.forEach(function (f) {
        var chip = el('span', 'rf-friend' + (f.qualified ? ' on' : ''));
        if (f.qualified) chip.appendChild(icon('check'));
        chip.appendChild(el('span', null, f.name || 'Игрок'));
        friendsBox.appendChild(chip);
      });
      byLine.hidden = !r.invited_by;
      if (r.invited_by) byLine.textContent = 'Вас пригласил(а) ' + r.invited_by;

      // Запоминаем — в следующий раз блок покажется сразу.
      Store.data.referral = { link: link, invited: n, pending: pend };
      var fresh = Achievements.syncInvites(n);
      if (fresh.length) {
        MaxBridge.hapticNotify('success');
        say('Открыто достижение «' + fresh[fresh.length - 1].title + '»', 'good');
      }
    }

    // С прошлого раза
    var cached = Store.data.referral;
    if (cached) update({ link: cached.link, invited: cached.invited, pending: cached.pending });
    else paintSteps(Store.data.invited || 0);

    return {
      node: box,
      update: update,
      outside: function () {
        box.classList.add('off');
        linkText.textContent = 'Ссылка появится, когда откроете игру в MAX';
        copyBtn.disabled = true;
        shareBtn.disabled = true;
      },
      offline: function () {
        if (!link) linkText.textContent = 'Нет связи с сервером — ссылка появится позже';
      }
    };
  }

  /*
   *  ЭКРАН: ПРОФИЛЬ
   *
   *  Раньше профиль был всплывающим окном поверх меню: четыре цифры,
   *  список и кнопка «Понятно». Теперь это раздел нижней панели, как
   *  «Рейтинг» и «Награды»: кто вы, как продвигаетесь по уровням, что
   *  открыли, последние партии, приглашения и все настройки игрока.
   *
   *  Данные устройства показываются сразу, серверные — подменяют их,
   *  когда приходят. Строка связи честно говорит, откуда цифры.
   */
  function profileAvatar(name, photo) {
    var ava = el('div', 'pr-ava');
    var letter = String(name || 'И').trim().charAt(0).toUpperCase() || 'И';
    if (photo && /^https:\/\//.test(photo)) {
      var im = el('img');
      im.alt = '';
      im.src = photo;
      im.setAttribute('referrerpolicy', 'no-referrer');
      im.onerror = function () { im.remove(); ava.textContent = letter; };
      ava.appendChild(im);
    } else {
      ava.textContent = letter;
    }
    return ava;
  }

  function prGroup(title) {
    var g = el('section', 'pr-group');
    if (title) g.appendChild(el('div', 'pr-gtitle', title));
    var list = el('div', 'pr-list');
    g.appendChild(list);
    g.list = list;
    return g;
  }

  function prRow(ic, label, value, onClick, tone) {
    var row = el(onClick ? 'button' : 'div', 'pr-row' + (tone ? ' ' + tone : ''));
    var i = el('span', 'pr-ric');
    i.appendChild(icon(ic));
    row.appendChild(i);
    row.appendChild(el('span', 'pr-rlab', label));
    if (value != null) row.appendChild(el('span', 'pr-rval', value));
    if (onClick) {
      row.appendChild(icon('arrow', 'pr-chev'));
      row.onclick = function (e) { MaxBridge.haptic('light'); onClick(e); };
    }
    return row;
  }

  function renderProfile() {
    G.screen = 'profile';
    MaxBridge.backButton(true, renderMenu);
    root.innerHTML = '';
    var w = el('div', 'screen profile-screen');
    w.appendChild(buildAppbar());
    var wrap = el('div', 'menu-wrap');

    var who = Leaders.me();
    var mu = MaxBridge.user || {};
    var local = localProfile();
    var online = !!(window.FylProfile && window.FylProfile.load);

    /* --- Карточка игрока --- */
    var card = el('section', 'pr-card');
    card.appendChild(profileAvatar(who.name, mu.photo_url));
    var idBox = el('div', 'pr-id');
    var nameNode = el('h2', 'pr-name', who.name || 'Игрок');
    idBox.appendChild(nameNode);
    var status = el('div', 'pr-status' + (online ? ' wait' : ' local'));
    status.appendChild(el('i', 'pr-dot'));
    var statusText = el('span', null, online ? 'Проверяем связь с сервером…' : 'Игра открыта вне MAX: данные только на этом устройстве');
    status.appendChild(statusText);
    idBox.appendChild(status);
    card.appendChild(idBox);

    var tiles = el('div', 'pr-tiles');
    function tile(val, lab) {
      var t = el('div', 'pr-tile');
      var v = el('b', null, val);
      var l = el('span', null, lab);
      t.appendChild(v);
      t.appendChild(l);
      tiles.appendChild(t);
      return { v: v, l: l };
    }
    var tBest = tile(local.best ? String(local.best) : '—', 'лучший балл');
    var tRank = tile('—', 'место в таблице');
    var tRuns = tile(String(local.runs), plural(local.runs, 'партия', 'партии', 'партий'));
    var tKnow = tile(local.concepts + '/' + local.conceptsTotal, 'карточек');
    // Место в таблице знает только сервер: пока ждём — скелетон
    if (online) { tRank.v.textContent = ''; tRank.v.appendChild(skel('1.6em', 'sk-big')); tRank.v.appendChild(skelSay('загружаем')); }
    card.appendChild(tiles);
    wrap.appendChild(card);

    /* --- Путь по уровням --- */
    var path = prGroup('Путь по уровням');
    var passed = Math.min(UNLOCK_RUNS, passedRuns());
    C.levels.forEach(function (lv) {
      var runs = Store.data.runs.filter(function (r) { return (r.level || 1) === lv.id; });
      var best = runs.reduce(function (a, r) { return Math.max(a, r.score || 0); }, 0);
      var goals = runs.filter(function (r) { return r.goal; }).length;
      var locked = levelLocked(lv.id);
      var row = el('div', 'pr-level' + (locked ? ' locked' : '') + (runs.length ? ' played' : ''));
      var dot = el('span', 'pr-lv-dot');
      dot.appendChild(icon(locked ? 'lock' : runs.length ? 'check' : 'flag'));
      row.appendChild(dot);
      var tx = el('div', 'pr-lv-tx');
      tx.appendChild(el('b', null, lv.title));
      tx.appendChild(el('span', null, locked
        ? 'Откроется после ' + UNLOCK_RUNS + ' проверочных партий · сейчас ' + passed + ' из ' + UNLOCK_RUNS
        : runs.length
          ? runs.length + ' ' + plural(runs.length, 'партия', 'партии', 'партий') + ' · целей выполнено: ' + goals
          : 'Ещё не играли'));
      row.appendChild(tx);
      row.appendChild(el('span', 'pr-lv-best', best ? String(best) : '—'));
      path.list.appendChild(row);
    });
    wrap.appendChild(path);

    /* --- Награды --- */
    var all = Achievements.all();
    var got = Achievements.unlocked();
    var ach = prGroup(null);
    var achHead = el('button', 'pr-ach');
    var achTx = el('div', 'pr-ach-tx');
    achTx.appendChild(el('b', null, 'Награды'));
    achTx.appendChild(el('span', null, got.length + ' из ' + all.length + ' открыто'));
    achHead.appendChild(achTx);
    var badges = el('div', 'pr-badges');
    var recent = all.filter(function (a) { return got.indexOf(a.id) !== -1; }).slice(-4);
    if (!recent.length) badges.appendChild(el('span', 'pr-badge empty', '—'));
    recent.forEach(function (a) {
      var b = el('span', 'pr-badge' + (a.hard ? ' hard' : a.secret ? ' secret' : ''));
      b.title = a.title;
      b.appendChild(icon('medal'));
      badges.appendChild(b);
    });
    achHead.appendChild(badges);
    achHead.appendChild(icon('arrow', 'pr-chev'));
    achHead.onclick = function () { MaxBridge.haptic('light'); renderAchievements(); };
    ach.list.appendChild(achHead);
    var track = el('div', 'pr-ach-track');
    var fillA = el('i');
    fillA.style.width = (all.length ? 100 * got.length / all.length : 0).toFixed(1) + '%';
    track.appendChild(fillA);
    ach.list.appendChild(track);
    wrap.appendChild(ach);

    /* --- Последние партии --- */
    var hist = prGroup('Последние партии');
    var runsList = Store.recentRuns().slice(0, 3);
    if (!runsList.length) {
      hist.list.appendChild(el('div', 'pr-empty', 'Здесь появятся партии, доигранные до конца.'));
    }
    runsList.forEach(function (r) {
      var sc = scenarioById(r.scenarioId);
      var full = !!(r.choices && r.seed != null && sc);
      var row = el(full ? 'button' : 'div', 'pr-run' + (r.goal ? ' done' : ''));
      row.appendChild(el('span', 'pr-grade', r.grade || '—'));
      var tx = el('div', 'pr-run-tx');
      tx.appendChild(el('b', null, r.title || (sc && sc.title) || 'Партия'));
      tx.appendChild(el('span', null, fmtDate(r.at) + ' · балл ' + (r.score || 0) + ' · ' + fmtShort(r.netWorth)));
      row.appendChild(tx);
      if (full) {
        row.appendChild(icon('arrow', 'pr-chev'));
        row.onclick = function () { MaxBridge.haptic('light'); leaveTo(function () { renderReport(r); }, renderProfile); };
      }
      hist.list.appendChild(row);
    });
    if (Store.data.runs.length) {
      hist.list.appendChild(prRow('clock', 'Вся история', String(Store.data.runs.length), function () { renderHistory(); }));
    }
    wrap.appendChild(hist);

    /* --- Пригласить друга --- */
    var ref = buildReferralBox();
    wrap.appendChild(ref.node);

    /* --- Настройки --- */
    var set = prGroup('Настройки');
    if (who.external && window.FylPrivacy) {
      var row = el('label', 'pr-row pr-switch');
      var i1 = el('span', 'pr-ric');
      i1.appendChild(icon('user'));
      row.appendChild(i1);
      var lt = el('span', 'pr-rlab');
      lt.appendChild(el('span', null, 'Анонимно в рейтинге'));
      var hint = el('small', null, 'Скрыть имя и аватарку');
      lt.appendChild(hint);
      row.appendChild(lt);
      var sw = el('input', 'ios-switch');
      sw.type = 'checkbox';
      sw.setAttribute('aria-label', 'Скрыть имя и аватарку в таблице лидеров');
      var known = window.FylPrivacy.get();
      sw.disabled = known === null;
      sw.checked = !!known;
      if (known === null) {
        hint.textContent = 'Проверяем настройку…';
        window.FylPrivacy.ready().then(function () {
          var v = window.FylPrivacy.get();
          if (v === null) { hint.textContent = 'Нет связи с сервером'; return; }
          hint.textContent = 'Скрыть имя и аватарку';
          sw.checked = v;
          sw.disabled = false;
        });
      }
      sw.onchange = function () {
        var want = sw.checked;
        sw.disabled = true;
        MaxBridge.haptic('light');
        window.FylPrivacy.set(want).then(function () { sw.disabled = false; }, function () {
          sw.checked = !want;
          sw.disabled = false;
          Fail.report('«Анонимно»', new Error('настройка не сохранилась, проверьте интернет и попробуйте ещё раз'));
        });
      };
      row.appendChild(sw);
      set.list.appendChild(row);
    }
    var themeRow = prRow('spark', 'Оформление', Look.title(), function () {
      showLookSheet(function () {
        var v = themeRow.querySelector('.pr-rval');
        if (v) v.textContent = Look.title();
      });
    });
    // Пока секретную тему не открывали — маленький намёк, что она есть
    if (!feature(function () { return localStorage.getItem('five-years.term-seen'); }, null)) {
      themeRow.querySelector('.pr-rlab').appendChild(el('small', 'pr-hint', 'Есть секретная тема'));
    }
    set.list.appendChild(themeRow);
    set.list.appendChild(prRow('help', 'Справка и карточки знаний', null, function () { renderLibrary(); }));
    set.list.appendChild(prRow('gear', 'О приложении и данные', null, function () { leaveTo(renderAbout, renderProfile); }));
    set.list.appendChild(prRow('trash', 'Удалить прогресс', null, showDeleteSheet, 'danger'));
    wrap.appendChild(set);

    w.appendChild(wrap);
    addTabbar(w, 'profile');
    mountScreen(w);
    resetScroll();

    /* --- Серверная часть --- */
    if (!online) { ref.outside(); return; }
    window.FylProfile.load().then(function (data) {
      if (!data || !data.ok) throw new Error(data && data.error ? data.error : 'нет ответа');
      if (G.screen !== 'profile') return;
      var st = data.stats || {};
      status.className = 'pr-status online';
      statusText.textContent = 'Синхронизировано с сервером';
      if (data.referral) ref.update(data.referral);
      if (data.player && data.player.name) nameNode.textContent = data.player.name;
      if (st.best != null) tBest.v.textContent = String(Math.max(st.best, local.best || 0));
      tRank.v.textContent = st.rank != null ? String(st.rank) : '—';
      if (st.rank != null) tRank.l.textContent = st.players ? 'место из ' + st.players : 'место в таблице';
      if (st.runs != null && st.runs > local.runs) {
        tRuns.v.textContent = String(st.runs);
        tRuns.l.textContent = plural(st.runs, 'партия', 'партии', 'партий');
      }
      if (st.concepts != null && st.concepts > local.concepts) tKnow.v.textContent = st.concepts + '/' + local.conceptsTotal;
    }).catch(function (e) {
      if (G.screen !== 'profile') return;
      status.className = 'pr-status offline';
      statusText.textContent = 'Нет связи с сервером: показаны данные этого устройства';
      tRank.v.textContent = '—';
      ref.offline();
      if (window.console && console.warn) console.warn('профиль:', e);
    });
  }

  /*
   *  ОКНО ПОДТВЕРЖДЕНИЯ
   *
   *  Вместо системного confirm(): в MAX системные окна могут быть
   *  заблокированы, и кнопка тогда молча ничего не делает. Это окно —
   *  обычная разметка: шторка снизу на телефоне, карточка по центру на ПК.
   */
  /*
   *  НИЖНИЙ ЛИСТ: РУЧКА И СВАЙП ВНИЗ
   *
   *  Сверху листа — полоска-ручка. Потянул её вниз пальцем или мышью —
   *  лист едет за ней, затемнение светлеет; отпустил ниже четверти высоты
   *  или резким движением — лист уезжает и закрывается, иначе пружинит
   *  обратно. Короткое нажатие на ручку тоже закрывает. Тянуть можно и за
   *  верхний край листа, а сам список внутри при этом прокручивается
   *  как обычно.
   */
  function sheetDrag(wrap, card, canClose, doClose) {
    var grab = el('div', 'sheet-grab');
    grab.setAttribute('role', 'button');
    grab.setAttribute('aria-label', 'Свернуть');
    grab.tabIndex = 0;
    grab.appendChild(el('i'));
    card.insertBefore ? card.insertBefore(grab, card.firstChild) : card.appendChild(grab);
    var y0 = 0, t0 = 0, dy = 0, down = false, moved = false, pid = null;
    function start(e) {
      if (!canClose() || (e.button != null && e.button !== 0)) return;
      down = true; moved = false; dy = 0; y0 = e.clientY; t0 = Date.now(); pid = e.pointerId;
      card.style.transition = 'none';
      if (grab.setPointerCapture) { try { grab.setPointerCapture(pid); } catch (x) { /* уже отпущено */ } }
      card.classList.add('dragging');
    }
    function move(e) {
      if (!down) return;
      var d = e.clientY - y0;
      if (Math.abs(d) > 3) moved = true;
      // вверх — с сильным сопротивлением, вниз — один к одному
      dy = d < 0 ? d * 0.15 : d;
      card.style.transform = 'translate3d(0,' + dy + 'px,0)';
      wrap.style.setProperty('--sheet-drag', Math.max(0, Math.min(1, dy / (card.offsetHeight || 1))).toFixed(3));
      if (e.cancelable) e.preventDefault();
    }
    function end() {
      if (!down) return;
      down = false;
      card.classList.remove('dragging');
      var v = dy / Math.max(1, Date.now() - t0);          // пикселей в мс
      var h = card.offsetHeight || 1;
      if (!moved || dy > h * 0.25 || v > 0.6) {
        // уезжает вниз из того места, где его отпустили
        card.style.transition = 'transform .28s cubic-bezier(.4,0,1,1)';
        card.style.transform = 'translate3d(0,110%,0)';
        MaxBridge.haptic('light');
        doClose();
      } else {
        card.style.transition = 'transform .45s cubic-bezier(.34,1.35,.64,1)';
        card.style.transform = '';
        wrap.style.removeProperty('--sheet-drag');
      }
    }
    grab.addEventListener('pointerdown', start);
    grab.addEventListener('pointermove', move);
    grab.addEventListener('pointerup', end);
    grab.addEventListener('pointercancel', end);
    grab.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && canClose()) { e.preventDefault(); doClose(); } });
    return grab;
  }

  function openSheet(cls) {
    var wrap = el('div', 'modal-wrap cs-wrap' + (cls ? ' ' + cls : ''));
    var card = el('div', 'cs-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    wrap.appendChild(card);
    var closed = false;
    function onKey(e) { if (e.key === 'Escape' && api.escapable) api.close(); }
    var api = {
      wrap: wrap, card: card, escapable: true,
      close: function (after) {
        if (closed) return;
        closed = true;
        wrap.classList.remove('in');
        document.removeEventListener('keydown', onKey);
        setTimeout(function () { wrap.remove(); lockScroll(false); if (after) after(); }, 260);
      }
    };
    wrap.onclick = function (e) { if (e.target === wrap && api.escapable) api.close(api.onDismiss); };
    sheetDrag(wrap, card, function () { return api.escapable; }, function () { api.close(api.onDismiss); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    lockScroll(true);
    requestAnimationFrame(function () { wrap.classList.add('in'); });
    return api;
  }

  /** Вопрос с двумя ответами. opts: icon, kicker, title, text, ok, cancel, danger, onOk, onCancel. */
  function confirmSheet(opts) {
    var sh = openSheet(opts.danger ? 'danger' : '');
    var c = sh.card;
    var ic = el('div', 'cs-icon');
    ic.appendChild(icon(opts.icon || 'alert'));
    c.appendChild(ic);
    if (opts.kicker) c.appendChild(el('div', 'cs-kicker', opts.kicker));
    c.appendChild(el('h3', 'cs-title', opts.title));
    if (opts.text) c.appendChild(el('p', 'cs-text', opts.text));
    var acts = el('div', 'cs-actions');
    var ok = el('button', opts.danger ? 'danger-btn cs-ok' : 'primary-btn cs-ok');
    ok.appendChild(el('span', null, opts.ok || 'Да'));
    var no = el('button', 'ghost-btn cs-no');
    no.appendChild(el('span', null, opts.cancel || 'Отмена'));
    ok.onclick = function () { MaxBridge.haptic('medium'); sh.close(opts.onOk); };
    no.onclick = function () { MaxBridge.haptic('light'); sh.close(opts.onCancel); };
    sh.onDismiss = null;
    acts.appendChild(ok);
    acts.appendChild(no);
    c.appendChild(acts);
    setTimeout(function () { feature(function () { ok.focus({ preventScroll: true }); }); }, 60);
    return sh;
  }

  /*
   *  УДАЛЕНИЕ ПРОГРЕССА
   *
   *  Необратимое действие не должно случаться от одного нажатия, но и
   *  не должно прятаться за вводом слова «УДАЛИТЬ». Кнопку надо
   *  удерживать: полоса заполняется, телефон отщёлкивает тактильно, и
   *  отпустить можно в любой момент. Когда полоса дошла до конца,
   *  строки того, что удаляется, по очереди рассыпаются, корзина
   *  закрывается, и только потом окно уходит.
   */
  var HOLD_MS = 1300;

  function showDeleteSheet() {
    var d = Store.data;
    var online = !!(window.FylProfile && window.FylProfile.reset);
    var sh = openSheet('danger del-sheet');
    var c = sh.card;

    var ic = el('div', 'cs-icon del-bin');
    /* Кольцо вокруг — прогресс удержания. Корзина: крышка на шарнире
       справа открывается вместе с прогрессом, корпус и полосы — отдельно,
       чтобы в конце корзина могла «проглотить» и смениться галочкой. */
    ic.innerHTML = '<svg class="bin-ring" viewBox="0 0 72 72" aria-hidden="true"><circle class="br-bg" cx="36" cy="36" r="34"/>' +
      '<circle class="br-fg" cx="36" cy="36" r="34"/></svg>' +
      '<svg class="bin-svg" viewBox="0 0 48 48" aria-hidden="true"><g class="bin-g">' +
      '<path class="bin-lid" d="M12 13h24M20 13V9.5h8V13"/>' +
      '<g class="bin-can"><path class="bin-body" d="M14.5 13l1.8 25a3 3 0 0 0 3 2.8h9.4a3 3 0 0 0 3-2.8l1.8-25"/>' +
      '<path class="bin-lines" d="M21 19.5v14M27 19.5v14"/></g></g>' +
      '<path class="bin-check" d="M15.5 25l6.5 6.5 11-12"/></svg>';
    c.appendChild(ic);
    c.appendChild(el('div', 'cs-kicker', 'необратимо'));
    var title = el('h3', 'cs-title', 'Удалить весь прогресс?');
    c.appendChild(title);
    var text = el('p', 'cs-text', online
      ? 'Данные удалятся с этого устройства и с сервера игры: на другом телефоне они тоже не появятся. Вернуть их будет нельзя.'
      : 'Данные удалятся из этого браузера. Вернуть их будет нельзя.');
    c.appendChild(text);

    var items = el('ul', 'del-list');
    var bestCount = Object.keys(d.best || {}).length;
    [
      ['refresh', d.runs.length, plural(d.runs.length, 'партия в истории', 'партии в истории', 'партий в истории')],
      ['medal', (d.achievements || []).length, plural((d.achievements || []).length, 'награда', 'награды', 'наград')],
      ['book', d.concepts.length, plural(d.concepts.length, 'карточка знаний', 'карточки знаний', 'карточек знаний')],
      ['flag', bestCount, online ? 'рекордов и мест в таблице лидеров' : plural(bestCount, 'рекорд', 'рекорда', 'рекордов')]
    ].filter(function (row, i) { return row[1] > 0 || i === 0; }).forEach(function (row, i) {
      var li = el('li', 'del-row');
      li.style.setProperty('--i', i);
      li.appendChild(icon(row[0]));
      li.appendChild(el('b', null, String(row[1])));
      li.appendChild(el('span', null, row[2]));
      items.appendChild(li);
    });
    if (Current.load()) {
      var li = el('li', 'del-row');
      li.style.setProperty('--i', items.children.length);
      li.appendChild(icon('clock'));
      li.appendChild(el('b', null, '1'));
      li.appendChild(el('span', null, 'незаконченная партия'));
      items.appendChild(li);
    }
    c.appendChild(items);

    var err = el('div', 'del-err');
    c.appendChild(err);

    var acts = el('div', 'cs-actions');
    var hold = el('button', 'hold-btn');
    hold.setAttribute('aria-label', 'Удерживайте, чтобы удалить прогресс');
    var fill = el('i', 'hold-fill');
    hold.appendChild(fill);
    var holdTx = el('span', 'hold-tx');
    holdTx.appendChild(icon('trash'));
    var holdLab = el('span', null, 'Удерживайте, чтобы удалить');
    holdTx.appendChild(holdLab);
    hold.appendChild(holdTx);
    var no = el('button', 'ghost-btn cs-no');
    no.appendChild(el('span', null, 'Оставить всё как есть'));
    no.onclick = function () { MaxBridge.haptic('light'); sh.close(); };
    acts.appendChild(hold);
    acts.appendChild(no);
    c.appendChild(acts);

    /* --- Удержание --- */
    var t0 = 0, raf = 0, done = false, lastTick = 0, busy = false;
    function frame() {
      var p = Math.min(1, (Date.now() - t0) / HOLD_MS);
      fill.style.transform = 'scaleX(' + p.toFixed(4) + ')';
      c.style.setProperty('--p', p.toFixed(4));
      c.classList.toggle('ready', p > 0.82);
      var tick = Math.floor(p * 8);
      if (tick > lastTick) { lastTick = tick; MaxBridge.haptic(tick > 6 ? 'medium' : 'soft'); }
      if (p >= 1) { raf = 0; commit(); return; }
      raf = requestAnimationFrame(frame);
    }
    function start(e) {
      if (done || busy) return;
      if (e && e.preventDefault) e.preventDefault();
      t0 = Date.now(); lastTick = 0;
      c.classList.add('holding');
      hold.classList.add('holding');
      hold.classList.remove('release');
      holdLab.textContent = 'Держите…';
      if (!raf) raf = requestAnimationFrame(frame);
    }
    function stop() {
      if (done || busy || !t0) return;
      t0 = 0;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      hold.classList.remove('holding');
      hold.classList.add('release');
      fill.style.transform = '';
      // Отпустили раньше — крышка мягко закрывается, кольцо отматывается
      c.classList.remove('holding', 'ready');
      c.style.setProperty('--p', '0');
      holdLab.textContent = 'Удерживайте, чтобы удалить';
    }
    hold.addEventListener('pointerdown', start);
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { hold.addEventListener(ev, stop); });
    hold.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    // Клавиатура: удерживать пробел или Enter
    hold.addEventListener('keydown', function (e) { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) start(e); });
    hold.addEventListener('keyup', function (e) { if (e.key === ' ' || e.key === 'Enter') stop(); });

    function wipeLocal() {
      Store.reset();
      Leaders.clear();
      Current.clear();
    }

    function commit() {
      busy = true;
      sh.escapable = false;
      hold.classList.remove('holding');
      hold.classList.add('busy');
      // Крышка захлопывается, корзина «глотает»; кольцо остаётся полным
      c.classList.remove('holding', 'ready');
      c.classList.add('slam');
      holdLab.textContent = online ? 'Удаляем на сервере…' : 'Удаляем…';
      MaxBridge.hapticNotify('warning');
      var job = online ? window.FylProfile.reset() : Promise.resolve({ ok: true });
      job.then(function (res) {
        if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'нет ответа');
        wipeLocal();
        // Даём корзине «проглотить» — и только потом галочка
        setTimeout(finale, reducedMotion() ? 0 : 420);
      }).catch(function () {
        // Сервер не ответил — локально ничего не трогаем: иначе прогресс
        // вернулся бы с сервера при следующем запуске, и удаление
        // оказалось бы обманом.
        busy = false; sh.escapable = true; t0 = 0;
        hold.classList.remove('busy');
        c.classList.remove('slam');
        c.style.setProperty('--p', '0');
        fill.style.transform = '';
        holdLab.textContent = 'Удерживайте, чтобы удалить';
        err.textContent = 'Нет связи с сервером — ничего не удалено. Проверьте интернет и попробуйте ещё раз.';
        err.classList.add('on');
        MaxBridge.hapticNotify('error');
      });
    }

    function finale() {
      done = true;
      // Высоту текста держим прежней: короткая фраза «Можно начинать с
      // чистого листа» иначе укоротила бы окно, и корзина съехала бы вниз.
      if (text.offsetHeight) text.style.minHeight = text.offsetHeight + 'px';
      if (title.offsetHeight) title.style.minHeight = title.offsetHeight + 'px';
      c.classList.add('wiped');
      title.textContent = 'Прогресс удалён';
      text.textContent = 'Можно начинать с чистого листа.';
      holdLab.textContent = 'Готово';
      var hi = holdTx.querySelector('.ic');
      if (hi) hi.replaceWith(icon('check'));
      MaxBridge.hapticNotify('success');
      setTimeout(function () { sh.close(function () { renderMenu(); }); }, reducedMotion() ? 600 : 1500);
    }
  }

  /** Окно «уровень пока закрыт»: что сделать, чтобы открыть. */
  function showLockNote() {
    var wrap = el('div', 'modal-wrap');
    var m = el('div', 'modal');
    var k = el('div', 'modal-kicker');
    k.appendChild(icon('lock'));
    k.appendChild(el('span', null, 'уровень закрыт'));
    m.appendChild(k);
    m.appendChild(el('h3', 'modal-title', 'Сначала — две проверочные партии'));
    m.appendChild(el('p', 'modal-text', lockText()));
    m.appendChild(el('p', 'modal-text', 'Выполненные условия сценария — это и есть проверка: резерв, платежи без просрочек, нормальное качество жизни и силы. Проверено — значит, можно в «Адскую жизнь» и соревнование.'));
    var close = el('button', 'primary-btn');
    close.appendChild(el('span', null, 'Понятно'));
    close.onclick = function () {
      wrap.classList.remove('in');
      lockScroll(false);
      setTimeout(function () { wrap.remove(); }, 220);
    };
    m.appendChild(close);
    wrap.appendChild(m);
    wrap.onclick = function (e) { if (e.target === wrap) close.onclick(); };
    document.body.appendChild(wrap);
    lockScroll(true);
    requestAnimationFrame(function () { wrap.classList.add('in'); });
  }

  function showConceptModal(id) {
    var c = C.concepts[id];
    var wrap = el('div', 'modal-wrap');
    var m = el('div', 'modal');
    var k = el('div', 'modal-kicker');
    k.appendChild(icon('spark'));
    k.appendChild(el('span', null, 'карточка знаний'));
    m.appendChild(k);
    m.appendChild(el('h3', 'modal-title', c.title));
    m.appendChild(el('div', 'modal-short', c.short));
    m.appendChild(el('p', 'modal-text', c.text));
    var close = el('button', 'primary-btn');
    close.appendChild(el('span', null, 'Понятно'));
    close.onclick = function () {
      wrap.classList.remove('in');
      lockScroll(false);
      setTimeout(function () { wrap.remove(); }, 220);
    };
    m.appendChild(close);
    wrap.appendChild(m);
    wrap.onclick = function (e) { if (e.target === wrap) close.onclick(); };
    document.body.appendChild(wrap);
    lockScroll(true);
    requestAnimationFrame(function () { wrap.classList.add('in'); });
  }

  /*
   *  SVG-график итогов: четыре линии
   *
   *  Одна линия ни о чём не говорит: полтора миллиона — это много или
   *  мало? Смысл появляется от соседних линий, и каждая отвечает на свой
   *  вопрос: сколько стоило одно решение, где был потолок этого сценария
   *  и как выглядит партия, сыгранная не думая. Все линии посчитаны тем
   *  же движком и тем же seed — значит, разница между ними это разница
   *  решений, а не разница везения.
   *
   *  Наведение устроено ровно как на графике первого экрана: вертикаль
   *  по месяцу, точки на всех линиях и подсказка с числами.
   */

  /**
   * opts.decisions — месяцы, в которых игрок что-то решал, с отметкой,
   * был ли вариант лучше выбранного. По ним под графиком рисуются засечки:
   * без них клик по кривой был бы догадкой, а не действием.
   * opts.detail(month) — что показать под графиком по клику.
   */
  function buildChart(lines, opts) {
    opts = opts || {};
    lines = (lines || []).filter(function (l) { return l && l.points && l.points.length > 1; });
    if (!lines.length) return el('div', 'chart');

    var W = 340, H = 200, padL = 12, padR = 12, padT = 14, padB = 26;
    var months = Math.max.apply(null, lines.map(function (l) { return l.points.length; }));

    var vals = [];
    lines.forEach(function (l) {
      l.points.forEach(function (h) { vals.push(h.netWorth); });
    });
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    if (max - min < 1) max = min + 1;
    var span = max - min;
    min -= span * 0.10; max += span * 0.10; span = max - min;

    function X(i) { return padL + (W - padL - padR) * (i / Math.max(1, months - 1)); }
    function Y(v) { return padT + (H - padT - padB) * (1 - (v - min) / span); }

    /** Значение линии в месяце m: короткая линия держит своё последнее. */
    function at(l, m) { return l.points[Math.min(m, l.points.length - 1)].netWorth; }

    function pathOf(l) {
      var d = '';
      for (var m = 0; m < months; m++) {
        d += (m ? 'L' : 'M') + X(m).toFixed(1) + ' ' + Y(at(l, m)).toFixed(1);
      }
      return d;
    }

    var wrap = el('div', 'chart');
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + W + ' ' + H, 'class': 'chart-svg', role: 'img',
      'aria-label': 'График капитала: ваша партия и три линии для сравнения'
    });

    // Отметки лет — время видно на графике
    for (var yy = 1; yy < Math.ceil(months / 12); yy++) {
      svg.appendChild(svgEl('line', {
        x1: X(yy * 12).toFixed(1), x2: X(yy * 12).toFixed(1),
        y1: padT, y2: H - padB, 'class': 'chart-grid'
      }));
    }

    // Линия нуля: пересечение с ней — это переход капитала через ноль
    if (min < 0 && max > 0) {
      svg.appendChild(svgEl('line', {
        x1: padL, x2: W - padR, y1: Y(0).toFixed(1), y2: Y(0).toFixed(1), 'class': 'chart-zero'
      }));
    }

    // Заливка только под своей линией: остальные — линии сравнения,
    // закрашивать их значило бы спорить самому с собой за внимание.
    var mine = lines.filter(function (l) { return l.key === 'mine'; })[0];
    if (mine) {
      svg.appendChild(svgEl('path', {
        d: pathOf(mine) + ' L' + X(months - 1).toFixed(1) + ' ' + Y(min).toFixed(1) +
           ' L' + X(0).toFixed(1) + ' ' + Y(min).toFixed(1) + ' Z',
        'class': 'chart-area'
      }));
    }

    // Линии сравнения рисуются раньше своей: своя должна остаться сверху.
    var nodes = {};
    lines.slice().sort(function (a, b) {
      return (a.key === 'mine' ? 1 : 0) - (b.key === 'mine' ? 1 : 0);
    }).forEach(function (l) {
      nodes[l.key] = svgEl('path', { d: pathOf(l), 'class': 'chart-line ln-' + l.key });
      svg.appendChild(nodes[l.key]);
    });

    /*
     * Засечки месяцев, в которых принимались решения
     *       Янтарная — в том месяце был вариант лучше выбранного; серая — ваш
     *       выбор был лучшим из показанных. Это и подсказывает, куда нажимать.
     */
    var picks = {};
    (opts.decisions || []).forEach(function (d) {
      if (d.month == null || d.month >= months) return;
      if (!picks[d.month] || d.better) picks[d.month] = d;
    });
    var marksRow = svgEl('g', { 'class': 'chart-picks' });
    Object.keys(picks).forEach(function (m) {
      marksRow.appendChild(svgEl('rect', {
        x: (X(+m) - 0.7).toFixed(1), y: (H - padB + 9).toFixed(1),
        width: 1.4, height: 3.4, rx: 0.7,
        'class': 'chart-pick' + (picks[m].better ? ' miss' : '')
      }));
    });
    svg.appendChild(marksRow);

    /* Слой наведения */

    var hover = svgEl('g', { 'class': 'chart-hover' });
    hover.appendChild(svgEl('line', {
      x1: 0, x2: 0, y1: padT - 6, y2: H - padB + 4, 'class': 'chart-vline'
    }));
    var vline = hover.firstChild;
    var marks = {};
    lines.forEach(function (l) {
      marks[l.key] = svgEl('circle', { r: l.key === 'mine' ? 5 : 3.6, 'class': 'chart-mark m-' + l.key });
      hover.appendChild(marks[l.key]);
    });
    svg.appendChild(hover);
    wrap.appendChild(svg);

    var tip = el('div', 'chart-tip');
    var when = el('div', 'ct-when');
    tip.appendChild(when);
    var rows = {};
    lines.forEach(function (l) {
      var r = el('div', 'ct-row r-' + l.key);
      r.appendChild(el('i'));
      r.appendChild(el('span', 'ct-lab', l.label));
      var v = el('b', 'ct-val');
      r.appendChild(v);
      rows[l.key] = v;
      tip.appendChild(r);
    });
    var gapNode = el('div', 'ct-gap');
    tip.appendChild(gapNode);
    // Плашка с числами стоит над графиком: поверх линий она закрывала
    // ровно то, что объясняла
    if (wrap.insertBefore) wrap.insertBefore(tip, svg); else wrap.appendChild(tip);

    /* Легенда переключает линии: четыре кривые сразу читаются тяжело,
       и возможность убрать лишнее — половина пользы от сравнения. */
    var lg = el('div', 'chart-legend');
    lines.forEach(function (l) {
      var b = el('button', 'lg-item on lg-' + l.key);
      b.appendChild(el('i', 'lg-line'));
      b.appendChild(el('span', null, l.label));
      b.onclick = function () {
        var on = b.classList.toggle('on');
        if (nodes[l.key]) nodes[l.key].classList.toggle('off', !on);
        if (marks[l.key]) marks[l.key].classList.toggle('off', !on);
        var row = tip.querySelector('.r-' + l.key);
        if (row) row.classList.toggle('off', !on);
        MaxBridge.hapticSelect();
      };
      lg.appendChild(b);
    });
    if (opts.detail) {
      // Подсказка объясняет и засечки: без неё янтарные метки под графиком
      // выглядят просто украшением.
      var how = el('span', 'chart-how');
      how.appendChild(el('i', 'chart-how-tick'));
      how.appendChild(el('span', null, 'засечка — месяц с решением, янтарная — там был вариант лучше. Нажмите на график'));
      lg.appendChild(how);
    } else {
      lg.appendChild(el('span', 'hv-hint', 'Наведите на график'));
    }
    wrap.appendChild(lg);

    /* Разбор выбранного месяца. Пустой блок не занимает места, поэтому
       график выглядит как раньше, пока по нему не нажали. */
    var detail = el('div', 'chart-detail');
    wrap.appendChild(detail);

    function monthAt(clientX) {
      var box = svg.getBoundingClientRect();
      if (!box.width) return null;
      var vx = (clientX - box.left) / box.width * W;
      var m = Math.round((vx - padL) / (W - padL - padR) * (months - 1));
      return Math.min(months - 1, Math.max(0, m));
    }

    function show(m, quiet) {
      var x = X(m);
      vline.setAttribute('x1', x.toFixed(1));
      vline.setAttribute('x2', x.toFixed(1));
      lines.forEach(function (l) {
        var v = at(l, m);
        marks[l.key].setAttribute('cx', x.toFixed(1));
        marks[l.key].setAttribute('cy', Y(v).toFixed(1));
        rows[l.key].textContent = fmtShort(v);
      });
      if (!quiet) wrap.classList.add('live');

      when.textContent = 'Год ' + (Math.floor(m / 12) + 1) + ' · месяц ' + (m % 12 + 1);
      var avg = lines.filter(function (l) { return l.key === 'avg'; })[0];
      var me = lines.filter(function (l) { return l.key === 'mine'; })[0];
      gapNode.textContent = (avg && me)
        ? 'Вы против среднего: ' + (at(me, m) >= at(avg, m) ? '+' : '−') +
          fmtShort(Math.abs(at(me, m) - at(avg, m)))
        : '';

      var rel = (x - padL) / (W - padL - padR);
      tip.style.left = (rel * 100).toFixed(1) + '%';
      tip.classList.toggle('flip', rel > 0.6);
    }

    /* Наведение показывает числа, нажатие — закрепляет месяц и раскрывает
       разбор под графиком. Уводя курсор, возвращаемся к закреплённому
       месяцу, а не гасим всё: иначе разбор внизу относился бы к месяцу,
       который на графике уже ничем не отмечен. */
    var pinned = null;

    function pin(m) {
      pinned = m;
      show(m);
      wrap.classList.add('pinned');
      if (!opts.detail) return;
      detail.innerHTML = '';
      var node = opts.detail(m);
      if (node) detail.appendChild(node);
      detail.classList.toggle('on', !!node);
    }

    svg.addEventListener('pointermove', function (e) {
      var m = monthAt(e.clientX);
      if (m != null) show(m);
    });
    svg.addEventListener('pointerdown', function (e) {
      var m = monthAt(e.clientX);
      if (m == null) return;
      // Нажатие рядом с засечкой считается нажатием по ней: попасть в
      // один месяц из шестидесяти пальцем нельзя.
      var near = null, bestD = 3;
      Object.keys(picks).forEach(function (k) {
        var d = Math.abs(+k - m);
        if (d < bestD) { bestD = d; near = +k; }
      });
      MaxBridge.hapticSelect();
      pin(near != null ? near : m);
    });
    svg.addEventListener('pointerleave', function () {
      if (pinned != null) { show(pinned); return; }
      wrap.classList.remove('live');
      show(months - 1, true);
    });

    // Пока по графику не водили — над ним итог последнего месяца
    feature(function () { show(months - 1, true); });
    return wrap;
  }

  /*
   *  РАЗБОР ОДНОГО МЕСЯЦА
   *
   *  График показывал, ЧТО случилось: вот здесь линия пошла вниз. Но не
   *  отвечал на единственный вопрос, который после этого возникает —
   *  почему. Ответ состоит из двух частей, и обе уже посчитаны:
   *   - решение месяца: что игрок выбрал, какой вариант оказался бы лучше
   *     и во сколько обошлась разница (это тот же перебор, что кормит
   *     раздел «Разбор» и линию идеальной партии);
   *   - движение денег за месяц: сколько пришло и куда ушло. Именно
   *     здесь обычно и находится провал — не в решении, а в том, что
   *     обязательные расходы съели весь доход.
   */

  function buildMonthDetail(m, byMonth, st, history) {
    var box = el('div', 'md');

    var head = el('div', 'md-head');
    head.appendChild(el('span', 'md-when',
      'Год ' + (Math.floor(m / 12) + 1) + ' · месяц ' + (m % 12 + 1)));
    var was = history[Math.max(0, m - 1)], now = history[Math.min(history.length - 1, m)];
    if (was && now) {
      var move = now.netWorth - was.netWorth;
      var mv = el('span', 'md-move ' + (move >= 0 ? 'up' : 'down'));
      mv.appendChild(el('span', null, 'Капитал за месяц ' +
        (move >= 0 ? '+' : '−') + fmtShort(Math.abs(move))));
      head.appendChild(mv);
    }
    box.appendChild(head);

    /* Решения этого месяца */
    var rows = byMonth[m] || [];
    if (!rows.length) {
      box.appendChild(el('div', 'md-none',
        'В этом месяце решений не было — двигались только регулярные статьи бюджета.'));
    }
    rows.forEach(function (d) {
      var card = el('div', 'md-choice' + (d.best && d.gain > 0 ? ' miss' : ' ok'));
      card.appendChild(el('div', 'md-ev', evalText(d.event.shortTitle || d.event.title)));

      var mine = el('div', 'md-line mine');
      mine.appendChild(el('span', 'md-lab', 'Вы выбрали'));
      mine.appendChild(el('span', 'md-val', d.chosen ? evalText(d.chosen.label) : '—'));
      card.appendChild(mine);

      if (d.best && d.gain > 0) {
        var better = el('div', 'md-line best');
        better.appendChild(el('span', 'md-lab', 'Лучше было'));
        better.appendChild(el('span', 'md-val', evalText(d.best.label)));
        card.appendChild(better);
        card.appendChild(el('div', 'md-cost',
          'Разница к итогу партии: +' + fmt(Math.round(d.gain))));
      } else {
        card.appendChild(el('div', 'md-cost good',
          'Из показанных вариантов ваш оказался лучшим'));
      }
      box.appendChild(card);
    });

    /* Куда ушли деньги в этом месяце */
    var rec = (st.monthly || []).filter(function (x) { return x.month === m; })[0];
    if (rec) {
      box.appendChild(el('div', 'md-sub', 'Движение денег за месяц'));
      var flows = el('div', 'md-flows');
      [['Доход', rec.income, 'in'],
       ['Взято в долг', rec.borrowed, 'in'],
       ['Обязательные', -rec.mandatory, 'out'],
       ['Продукты', -rec.food, 'out'],
       ['Подписки', -rec.subs, 'out'],
       ['Быт', -rec.living, 'out'],
       ['Долги', -rec.debt, 'out'],
       ['Штрафы и комиссии', -rec.fees, 'out'],
       ['Вложения', -rec.invested, 'out'],
       ['События месяца', -rec.events, 'out']
      ].forEach(function (f) {
        if (!f[1]) return;
        var row = el('div', 'mdf ' + (f[1] >= 0 ? 'in' : 'out'));
        row.appendChild(el('span', 'mdf-lab', f[0]));
        row.appendChild(el('span', 'mdf-val',
          (f[1] >= 0 ? '+' : '−') + fmt(Math.abs(Math.round(f[1])))));
        flows.appendChild(row);
      });
      box.appendChild(flows);

      var diff = rec.close - rec.open;
      var tot = el('div', 'md-total ' + (diff >= 0 ? 'up' : 'down'));
      tot.appendChild(el('span', null, 'Осталось на конец месяца'));
      tot.appendChild(el('b', null, fmt(Math.round(rec.close)) +
        '  (' + (diff >= 0 ? '+' : '−') + fmt(Math.abs(Math.round(diff))) + ')'));
      box.appendChild(tot);
    }

    /* Что записала лента событий */
    var notes = (st.timeline || []).filter(function (t) {
      // «Итог месяца» — не событие, а та же сумма, что уже стоит строкой
      // ниже: в списке «крупнее всего» она всегда была бы первой и всегда
      // лишней.
      return t.month === m && t.amount && Math.abs(t.amount) > 0 &&
        t.type !== 'month-up' && t.type !== 'month-down';
    }).sort(function (a, b) { return Math.abs(b.amount) - Math.abs(a.amount); }).slice(0, 4);
    if (notes.length) {
      box.appendChild(el('div', 'md-sub', 'Крупнее всего в этом месяце'));
      var list = el('div', 'md-notes');
      notes.forEach(function (t) {
        var n = el('div', 'mdn ' + (t.amount >= 0 ? 'in' : 'out'));
        n.appendChild(el('span', 'mdn-lab', t.label));
        n.appendChild(el('span', 'mdn-val',
          (t.amount >= 0 ? '+' : '−') + fmt(Math.abs(Math.round(t.amount)))));
        list.appendChild(n);
      });
      box.appendChild(list);
    }

    return box;
  }

  /* Диаграмма потоков */

  function buildFlows(st) {
    var f = st.flows;
    var items = [
      { k: 'mandatory', label: 'Обязательные расходы', v: f.mandatory, cls: 'f-mand' },
      { k: 'food', label: 'Продукты', v: f.food, cls: 'f-food' },
      { k: 'debtPaid', label: 'Платежи по долгам', v: f.debtPaid, cls: 'f-debt' },
      { k: 'interest', label: 'Проценты', v: f.interest, cls: 'f-int' },
      { k: 'fees', label: 'Штрафы и минус на счёте', v: f.fees + f.feesOnDebt, cls: 'f-fee' },
      { k: 'subs', label: 'Подписки', v: f.subs, cls: 'f-subs' },
      { k: 'living', label: 'Бытовые расходы', v: f.living, cls: 'f-living' },
      { k: 'invested', label: 'Вложено в активы', v: f.invested, cls: 'f-save' },
      { k: 'shocks', label: 'Неожиданности', v: f.shocks, cls: 'f-shock' },
      { k: 'fun', label: 'Покупки и траты на себя', v: f.fun, cls: 'f-fun' },
      { k: 'saved', label: 'Отложено в резерв', v: f.saved, cls: 'f-save' }
    ].filter(function (x) { return x.v > 0.5; });

    var total = items.reduce(function (a, x) { return a + x.v; }, 0) || 1;
    items.sort(function (a, b) { return b.v - a.v; });

    var wrap = el('div', 'flows');

    var head = el('div', 'flows-head');
    head.appendChild(el('span', 'flows-lab', 'Доход за пять лет'));
    head.appendChild(el('span', 'flows-val', fmt(f.income)));
    wrap.appendChild(head);

    var track = el('div', 'flows-track');
    items.forEach(function (x) {
      var seg = el('i', 'seg ' + x.cls);
      seg.style.width = (100 * x.v / total) + '%';
      seg.title = x.label + ': ' + fmt(x.v);
      track.appendChild(seg);
    });
    wrap.appendChild(track);

    items.forEach(function (x) {
      var row = el('div', 'flow-row');
      var lab = el('div', 'flow-lab');
      lab.appendChild(el('i', 'swatch ' + x.cls));
      lab.appendChild(el('span', null, x.label));
      row.appendChild(lab);
      var right = el('div', 'flow-right');
      right.appendChild(el('span', 'flow-val', fmt(x.v)));
      right.appendChild(el('span', 'flow-pct', Math.round(100 * x.v / total) + '%'));
      row.appendChild(right);
      wrap.appendChild(row);

      // Анимация роста полосы после вставки
      requestAnimationFrame(function () { row.classList.add('in'); });
    });

    return wrap;
  }

  /* Старт */

  MaxBridge.init();
  // Мост MAX грузится асинхронно и может прийти уже после старта игры.
  // Тогда страница зовёт нас обратно, и мост подключается на ходу.
  window.__maxBridgeReady = function () {
    MaxBridge.init();
    document.body.dataset.platform = MaxBridge.platform;
  };
  Store.load();
  if (Store.data.level) G.level = levelLocked(Store.data.level) ? 1 : Store.data.level;

  /*
   *  Определение раскладки
   *
   *  MAX работает и в мобильной шторке, и на десктопе (экраны от 1440px),
   *  и в веб-клиенте. Мобильный интерфейс на большом экране выглядит бедно,
   *  поэтому на ПК включается другая раскладка: две колонки, боковая панель
   *  события вместо всплывающей шторки, поддержка клавиатуры и hover.
   */

  function detectLayout() {
    var byPlatform = MaxBridge.platform === 'desktop' || MaxBridge.platform === 'web';
    var byWidth = (window.innerWidth || 0) >= 901;   // тот же порог, что и в CSS (max-width:900px)
    var hasMouse = false;
    hasMouse = feature(function () {
      return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    }, false);
    // Ширина — главный критерий: в MAX на десктопе мини-приложение может
    // открываться в узкой шторке, и тогда мобильная раскладка уместнее.
    var desktop = byWidth && (hasMouse || byPlatform);
    if (desktop !== G.desktop || !document.body.className) {
      G.desktop = desktop;
      document.body.classList.toggle('desktop', desktop);
      document.body.classList.toggle('mobile', !desktop);
    }
    return desktop;
  }

  detectLayout();

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      var was = G.desktop;
      if (detectLayout() !== was) {
        // Перерисовываем текущий экран под новую раскладку
        if (G.screen === 'menu') renderMenu();
        else if (G.screen === 'game') renderGame(true);
        // Итоги только что законченной партии собираем из её записи: вызов
        // без записи заново сохранил бы партию и отправил её в таблицу.
        else if (G.screen === 'report') renderReport(G.replay || G.reportFresh);
      }
    }, 180);
  });


  /*
   *  ФОН: ПОЛЕ ТОЧЕК
   *
   *  На ПК фон перестаёт быть картинкой. Точки расступаются перед
   *  курсором и иногда собираются слева в надпись, а потом так же
   *  плавно расходятся по своим местам.
   *
   *  Правила, по которым это сделано именно так:
   *  — Возврат и расталкивание считает одна и та же пружина. Поэтому
   *    любое движение получается плавным само по себе, без списка
   *    ключевых кадров и без «дёрганья» в конце.
   *  — Кадры считаются только пока что-то движется. Когда поле замерло
   *    и курсор ушёл, цикл останавливается совсем.
   *  — На телефоне, при «уменьшить движение» и на узких экранах холст
   *    не включается: фон там рисует CSS, точка в точку такой же.
   */

  var DotField = (function () {
    var GAP = 22;        // шаг сетки — тот же, что у фоновой картинки в CSS
    var MAX_DOTS = 4800; // выше этого сетку разрежаем: кадр важнее плотности
    var EDGE = 190;      // запас поля за краями экрана, откуда приходят точки
    var DOT_R = 1.5;     // радиус точки
    var PUSH_R = 135;    // на таком расстоянии курсор начинает расталкивать
    var PUSH = 3.2;      // сила расталкивания
    var K = 0.05;        // жёсткость возврата
    var DAMP = 0.86;     // затухание: чем меньше, тем короче колебание
    var WORDS = ['5', 'hammer147'];

    var canvas, ctx, sprite;
    var dots = [], cols = 0, rows = 0, gap = 22;
    var w = 0, h = 0, dpr = 1;
    var on = false, raf = 0, resizeT = 0;
    var px = -9999, py = -9999, pointerOn = false, lastMove = 0;
    var word = null, wordT = 0;

    function available() {
      if (!canvas || !ctx) return false;
      if (reducedMotion()) return false;
      if (!window.matchMedia) return false;
      if (!window.matchMedia('(hover:hover) and (pointer:fine)').matches) return false;
      return window.innerWidth >= 900;
    }

    /** Цвет берём из темы, а не из константы: тем две, и они переключаются.
        Цвет один на все точки: надпись читается плотностью, а не подсветкой. */
    function palette() {
      var cs = getComputedStyle(document.documentElement);
      var base = (cs.getPropertyValue('--bg-dot') || '').trim();
      if (!base || base === 'transparent') return null;
      return base;
    }

    function makeSprite(color, r) {
      var c = document.createElement('canvas');
      var size = Math.ceil(r * 2 * dpr) + 2;
      c.width = c.height = size;
      var g = c.getContext('2d');
      g.fillStyle = color;
      g.beginPath();
      g.arc(size / 2, size / 2, r * dpr, 0, Math.PI * 2);
      g.fill();
      return c;
    }

    function build() {
      var color = palette();
      if (!color) { off(); return; }
      // Точке хватает полутора пикселей на пиксель экрана: она круглая
      // и маленькая, а каждый лишний слой — это лишняя работа в кадре.
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx = canvas.getContext('2d');

      sprite = makeSprite(color, DOT_R);

      /* Поле шире экрана на EDGE с каждой стороны. Эти точки не видны,
         пока стоят дома, и нужны ровно для одного: когда на надпись не
         хватает соседей, недостающие приходят из-за края экрана —
         вместо того чтобы выдирать их из середины фона. */
      gap = GAP;
      var total = function () {
        cols = Math.ceil((w + EDGE * 2) / gap) + 1;
        rows = Math.ceil((h + EDGE * 2) / gap) + 1;
        return cols * rows;
      };
      // На большом экране сетка с шагом 22 даёт под десять тысяч точек:
      // столько в кадре не нужно, шаг подрастает.
      while (total() > MAX_DOTS && gap < 40) gap += 2;
      dots = [];
      for (var r = 0; r < rows; r++) {
        for (var c = 0; c < cols; c++) {
          var hx = c * gap - EDGE, hy = r * gap - EDGE;
          dots.push({
            hx: hx, hy: hy,          // дом
            x: hx, y: hy,            // где сейчас
            tx: hx, ty: hy,          // куда тянет пружина
            vx: 0, vy: 0,
            c: c, r: r,
            pend: null, pendAt: 0,   // отложенная цель и её час
            busy: false              // занята буквой
          });
        }
      }
      word = null;
      draw();
    }

    function on2() { return on; }

    function off() {
      on = false;
      document.documentElement.classList.remove('dots-live');
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    }

    function wake() {
      if (!on || raf) return;
      raf = requestAnimationFrame(frame);
    }

    function frame() {
      raf = 0;
      var moving = 0;
      var pr2 = PUSH_R * PUSH_R;
      // Окно сетки вокруг курсора: точки вне его и уже стоящие на месте
      // считать незачем — это девять десятых поля.
      var c0 = -1, c1 = -1, r0 = -1, r1 = -1;
      if (pointerOn) {
        var span = Math.ceil(PUSH_R / gap) + 1;
        var pc = Math.floor((px + EDGE) / gap), pr = Math.floor((py + EDGE) / gap);
        c0 = pc - span; c1 = pc + span;
        r0 = pr - span; r1 = pr + span;
      }
      var now = Date.now();
      for (var i = 0; i < dots.length; i++) {
        var d = dots[i];
        // Отложенная цель: точка трогается не вместе со всеми, а в свой час.
        // Из этих задержек и складывается «надпись проявляется/тает».
        if (d.pend && now >= d.pendAt) {
          d.tx = d.pend[0]; d.ty = d.pend[1]; d.pend = null;
        }
        var near = pointerOn && d.c >= c0 && d.c <= c1 && d.r >= r0 && d.r <= r1;
        if (!near && !d.pend && d.vx === 0 && d.vy === 0 && d.x === d.tx && d.y === d.ty) continue;

        var fx = (d.tx - d.x) * K;
        var fy = (d.ty - d.y) * K;
        if (near) {
          var rx = d.x - px, ry = d.y - py;
          var r2 = rx * rx + ry * ry;
          if (r2 < pr2 && r2 > 0.5) {
            var dist = Math.sqrt(r2);
            var f = 1 - dist / PUSH_R;
            f = f * f * PUSH;
            fx += rx / dist * f;
            fy += ry / dist * f;
          }
        }
        d.vx = (d.vx + fx) * DAMP;
        d.vy = (d.vy + fy) * DAMP;
        d.x += d.vx;
        d.y += d.vy;

        if (Math.abs(d.vx) < 0.015 && Math.abs(d.vy) < 0.015 &&
            Math.abs(d.tx - d.x) < 0.06 && Math.abs(d.ty - d.y) < 0.06) {
          d.x = d.tx; d.y = d.ty; d.vx = 0; d.vy = 0;
        } else {
          moving++;
        }
        // Точка, ждущая своего часа, тоже держит цикл живым.
        if (d.pend) moving++;
      }
      draw();
      // Пока курсор стоит на месте, считать нечего: точки уже разошлись
      // и держатся. Цикл просыпается от следующего движения мыши.
      var fresh = pointerOn && (Date.now() - lastMove) < 900;
      if (moving || fresh) raf = requestAnimationFrame(frame);
    }

    function draw() {
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      var hw = sprite.width / 2;
      var lim = canvas.width + hw, limY = canvas.height + hw;
      for (var i = 0; i < dots.length; i++) {
        var x = dots[i].x * dpr, y = dots[i].y * dpr;
        // Точки из запаса за краем экрана рисовать незачем.
        if (x < -hw || y < -hw || x > lim || y > limY) continue;
        ctx.drawImage(sprite, x - hw, y - hw);
      }
    }

    /*
     * Надпись из точек
     * Текст рисуется в отдельный холст, снимается по сетке в список
     * точек-целей, и к каждой цели притягивается ближайшая свободная
     * точка поля. Отсюда «слетаются» ближние точки, а не случайные —
     * движение читается как сборка, а не как телепорт.
     */

    /** Ширина свободной колонки слева от карточек. */
    function freeColumn() {
      var box = document.querySelector('.menu-wrap') || document.querySelector('.screen');
      var left = box ? box.getBoundingClientRect().left : w * 0.08;
      return Math.max(0, left - 30);
    }

    function wordTargets(text) {
      var avail = freeColumn();
      if (avail < 74) return null;               // слева нет места — не мешаем

      var single = text.length <= 2;
      var oc = document.createElement('canvas');
      var g = oc.getContext('2d');
      function fontAt(size) {
        return '800 ' + size + 'px Nunito, "Segoe UI", system-ui, sans-serif';
      }
      g.font = fontAt(100);
      var w100 = g.measureText(text).width;      // ширина текста при кегле 100

      /* Длинное слово ставим вертикально: в поле между краем экрана и
         карточками оно иначе не помещается, а лезть под карточки нельзя —
         надпись просто исчезнет за ними. Цифра остаётся горизонтальной. */
      var vertical = !single;
      var size, tw, th;
      if (vertical) {
        size = Math.min(avail / 1.1, h * 0.62 / (w100 / 100));
        size = Math.max(24, Math.min(78, size));
      } else {
        size = Math.min(avail / (w100 / 100), h * 0.4);
        size = Math.max(64, Math.min(300, size));
      }
      g.font = fontAt(size);
      tw = Math.ceil(g.measureText(text).width);
      th = Math.ceil(size * 1.22);

      oc.width = vertical ? th : tw + 8;
      oc.height = vertical ? tw + 8 : th;
      g = oc.getContext('2d');
      g.font = fontAt(size);
      g.textBaseline = 'middle';
      g.fillStyle = '#fff';
      if (vertical) {
        g.translate(th / 2, oc.height / 2);
        g.rotate(-Math.PI / 2);
        g.fillText(text, -tw / 2, 0);
      } else {
        g.fillText(text, 4, th / 2);
      }

      var data = g.getImageData(0, 0, oc.width, oc.height).data;
      var ox = Math.round(Math.max(12, (avail - oc.width) / 2 + 14));
      var oy = Math.round(h * 0.5 - oc.height / 2);

      /* Шаг выборки подбираем так, чтобы точек хватило на всю надпись.
         Прореживать готовый список нельзя: выкидывая каждую вторую точку,
         легко разорвать штрих буквы — надпись рассыпается. */
      function sample(step) {
        var out = [];
        for (var y = 0; y < oc.height; y += step) {
          for (var x = 0; x < oc.width; x += step) {
            if (data[(y * oc.width + x) * 4 + 3] > 140) out.push({ x: ox + x, y: oy + y });
          }
        }
        return out;
      }
      /* Цвет у всех точек один, поэтому надпись читается только плотностью:
         внутри букв точки стоят в пять раз чаще, чем в поле. Отсюда и запас
         за краем экрана — на такую плотность соседей не хватает. */
      var step = single ? Math.max(6, Math.round(size / 34)) : 5;
      var out = sample(step);
      while (out.length > 520 && step < 26) { step += 1; out = sample(step); }
      return out;
    }

    function startWord() {
      wordT = 0;
      if (!on || word || document.hidden || G.screen === 'game') { scheduleWord(); return; }
      var text = WORDS[Math.floor(Math.random() * WORDS.length)];
      var targets = wordTargets(text);
      if (!targets || targets.length < 12) { scheduleWord(); return; }

      var cx = 0, cy = 0, j;
      for (j = 0; j < targets.length; j++) { cx += targets[j].x; cy += targets[j].y; }
      cx /= targets.length; cy /= targets.length;

      /* Кандидаты — точки вокруг будущей надписи. Круг растёт до тех пор,
         пока свободных точек не станет заметно больше, чем букв: сначала
         в дело идут ближайшие соседи, а если их не хватает — точки из
         запаса за краем экрана. Так надпись собирается «из окрестности»,
         а не выедает дыру посреди фона. */
      var pool = [], reach = 260;
      while (reach < 1400) {
        pool = [];
        for (j = 0; j < dots.length; j++) {
          var dd = dots[j];
          if (dd.busy) continue;
          var ddx = dd.hx - cx, ddy = dd.hy - cy;
          if (ddx * ddx + ddy * ddy < reach * reach) pool.push(dd);
        }
        if (pool.length > targets.length * 1.35) break;
        reach += 140;
      }
      if (pool.length < targets.length) { scheduleWord(); return; }

      // Буквы разбираем от середины надписи наружу: середина получает
      // самых близких соседей, а тянуться издалека приходится краям.
      targets.sort(function (p1, p2) {
        var d1 = (p1.x - cx) * (p1.x - cx) + (p1.y - cy) * (p1.y - cy);
        var d2 = (p2.x - cx) * (p2.x - cx) + (p2.y - cy) * (p2.y - cy);
        return d1 - d2;
      });

      var used = [], tNow = Date.now();
      for (j = 0; j < targets.length; j++) {
        var best = -1, bestD = Infinity;
        for (var k = 0; k < pool.length; k++) {
          var p = pool[k];
          if (p.busy) continue;
          var ax = p.hx - targets[j].x, ay = p.hy - targets[j].y;
          var dist = ax * ax + ay * ay;
          if (dist < bestD) { bestD = dist; best = k; }
        }
        if (best < 0) break;
        var dot = pool[best];
        dot.busy = true;
        /* Волна от середины наружу: первые точки уже складываются в буквы,
           когда дальние только трогаются с места. Надпись не возникает
           целиком, а проявляется. */
        dot.pend = [targets[j].x, targets[j].y];
        dot.pendAt = tNow + (j / targets.length) * 900 + Math.random() * 120;
        used.push(dot);
      }
      word = used;
      wake();
      /* Надпись собирается около двух секунд (волна плюс сама пружина),
         поэтому и держать её надо дольше: считаем время от начала сборки. */
      wordT = setTimeout(endWord, text.length <= 2 ? 4400 : 5400);
    }

    function endWord() {
      // Слово могло исчезнуть само (смена темы пересобирает поле).
      // Даже в этом случае следующее нужно назначить, иначе надписи
      // пропадут до перезагрузки страницы.
      if (word) {
        /* Расходятся вразнобой: у каждой точки своя задержка в пределах
           полутора секунд. Надпись не исчезает, а тает — сначала в ней
           появляются прорехи, потом остаётся только россыпь. */
        var t0 = Date.now();
        for (var i = 0; i < word.length; i++) {
          var d = word[i];
          d.busy = false;
          d.pend = [d.hx, d.hy];
          d.pendAt = t0 + Math.random() * 1500;
        }
        word = null;
      }
      wake();
      scheduleWord();
    }

    function scheduleWord() {
      clearTimeout(wordT);
      wordT = setTimeout(startWord, 20000 + Math.random() * 25000);
    }

    function pointerMove(e) {
      px = e.clientX; py = e.clientY;
      pointerOn = true;
      lastMove = Date.now();
      wake();
    }

    function pointerOut() { pointerOn = false; wake(); }

    function start() {
      canvas = document.getElementById('dotfield');
      if (!canvas || !canvas.getContext) return;      // тесты и старые браузеры
      ctx = canvas.getContext('2d');
      if (!ctx || !window.requestAnimationFrame) return;
      if (!available()) return;
      on = true;
      document.documentElement.classList.add('dots-live');
      build();
      if (!on) return;

      window.addEventListener('pointermove', pointerMove, { passive: true });
      window.addEventListener('pointerdown', pointerMove, { passive: true });
      document.addEventListener('pointerleave', pointerOut);
      window.addEventListener('blur', pointerOut);
      window.addEventListener('resize', function () {
        clearTimeout(resizeT);
        resizeT = setTimeout(function () {
          if (!available()) { off(); return; }
          if (!on) { start(); return; }
          build();
        }, 200);
      });
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) { pointerOn = false; }
        else wake();
      });
      // Тема переключается прямо на <html> — перестраиваем цвета точек.
      if (window.MutationObserver) {
        new MutationObserver(function () { if (on) build(); })
          .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      }
      scheduleWord();
    }

    return { start: start, live: on2 };
  })();

  // Клавиатура: на ПК решения выбираются цифрами, Esc закрывает панель.
  document.addEventListener('keydown', function (e) {
    if (!G.desktop) return;
    if (e.key === 'Escape') {
      var sheet = document.querySelector('.sheet-wrap');
      if (sheet && G.screen !== 'game') return;
    }
    if (/^[1-9]$/.test(e.key)) {
      var buttons = document.querySelectorAll('.sheet-wrap .choice, .sheet-wrap .primary-btn');
      var idx = parseInt(e.key, 10) - 1;
      if (buttons && buttons[idx]) { buttons[idx].click(); e.preventDefault(); }
    }
  });

  // Диплинк ?startapp=sc_<id> — прямой заход в сценарий
  (function () {
    var param = null;
    bridge(function (W) {
      var d = W.initDataUnsafe;
      if (d && d.start_param) param = d.start_param;
    });
    if (!param) {
      var m = /[?&]WebAppStartParam=([^&]+)/.exec(location.search);
      if (m) param = decodeURIComponent(m[1]);
    }
    // Ссылка на чужую партию: max.ru/<бот>?startapp=r_<код> или ?r=<код> в браузере
    var share = param && /^r_([a-z0-9]{12})$/.exec(param);
    var q = /[?&]r=([a-z0-9]{12})(?:&|$)/.exec(location.search || '');
    if (share || q) {
      G.pendingShare = share ? share[1] : q[1];
      renderSharedLoading();
      return;
    }
    if (param && /^sc_/.test(param)) {
      var id = param.slice(3).replace(/_/g, '-');
      var sc = C.scenarios.filter(function (x) { return x.id === id; })[0];
      if (sc && !levelLocked(sc.level)) { startScenario(sc); SizeGuard.maybeShow(); return; }
    }
    // Заставка показывается только при обычном заходе: диплинк ведёт прямо в партию.
    renderSplash();
  })();

  // Служебное: платформа в подписи, чтобы при отладке было видно окружение
  document.body.dataset.platform = MaxBridge.platform;

  /*
   * Мост для серверного слоя (max.js). Сам ничего не делает и ничего не
   * меняет: просто открывает доступ к состоянию партии и к источнику
   * таблицы лидеров, чтобы сервер мог проверить партию и подставить общий
   * список результатов. Без max.js игра работает ровно как раньше.
   */
  /* Сервер прислал историю или новую таблицу — экран, который сейчас
     открыт и от них зависит, перерисовывается на месте, без прыжка. */
  function refreshScreenData() {
    if (G.rolling || document.querySelector('.modal-wrap')) return;
    if (G.screen === 'menu') renderMenu(true);
    else if (G.screen === 'history') renderHistory();
    else if (G.screen === 'achievements') renderAchievements();
    else if (G.screen === 'profile') renderProfile();
    else if (G.screen === 'leaders') renderLeaders(G.leadersTab);
  }

  window.GameBridge = {
    version: 1,
    onSynced: refreshScreenData,
    onBoard: function () { if (G.screen === 'leaders') refreshScreenData(); },
    state: G,
    Leaders: Leaders,
    Store: Store,
    Achievements: Achievements,
    SizeGuard: SizeGuard,
    Max: MaxBridge,
    Content: C,
    Engine: E,
    openShared: openShared
  };

  DotField.start();
  // Сохранённое оформление, которого больше нет («Пиксели», «Новый год»), → тёмная тема
  feature(function () {
    var saved = localStorage.getItem(Look.KEY);
    if (saved && !SKINS[saved]) { localStorage.removeItem(Look.KEY); Theme.apply('dark'); }
  });
  if (Look.skin()) { Look.loadFonts(Look.skin()); Look.startEffects(Look.skin()); }
})();
