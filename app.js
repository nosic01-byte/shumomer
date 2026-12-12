/* Шумомер Промвент — интерфейс. Расчёт — dsp.js, файлы — files.js, съём отсчётов — worklet.js. */
(function () {
  'use strict';
  var VERSION = '0.1.1';
  var FS = 48000;                 // частота дискретизации записи и WAV (требование программы анализа Промвент)
  var LIVE_N = 32768, LIVE_HOP = 8192;
  var D = window.ShumDSP, F = window.ShumFiles;
  var $ = function (id) { return document.getElementById(id); };

  // ---------- тестовый режим (проверка на ПК без микрофона): ?test=tone1k|pink|mix[&dur=5] ----------
  var Q = new URLSearchParams(location.search);
  var TEST = Q.get('test');
  var MEAS_S = TEST && Q.get('dur') ? +Q.get('dur') : 30;
  var CAL_S = TEST && Q.get('dur') ? Math.min(+Q.get('dur'), 10) : 10;
  if (TEST) { $('testBanner').hidden = false; $('testBanner').textContent = 'ТЕСТОВЫЙ СИГНАЛ «' + TEST + '» вместо микрофона. Измерение ' + MEAS_S + ' с.'; }
  $('measBtn').textContent = 'Мерить ' + MEAS_S + ' с';
  $('calMeas').textContent = 'Замер ' + CAL_S + ' с';
  $('ver').textContent = VERSION;

  function err(msg) { var b = $('errBox'); if (!msg) { b.hidden = true; return; } b.hidden = false; b.textContent = msg; window.scrollTo(0, 0); }
  function fmt(v, d) { return typeof v === 'number' && isFinite(v) ? v.toFixed(d === undefined ? 1 : d).replace('.', ',') : '—'; }
  function parseNum(s) { s = String(s || '').trim().replace(',', '.'); if (!s) return null; var v = Number(s); return isFinite(v) ? v : NaN; }
  function nowIso() {
    var d = new Date(), z = -d.getTimezoneOffset(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) +
      (z >= 0 ? '+' : '-') + p(Math.floor(Math.abs(z) / 60)) + ':' + p(Math.abs(z) % 60);
  }

  // ---------- калибровка (localStorage) ----------
  var CAL_KEY = 'shumomer.cal', HIST_KEY = 'shumomer.calHistory';
  function getCal() { try { return JSON.parse(localStorage.getItem(CAL_KEY)); } catch (e) { return null; } }
  function setCal(c) {
    localStorage.setItem(CAL_KEY, JSON.stringify(c));
    var h = []; try { h = JSON.parse(localStorage.getItem(HIST_KEY)) || []; } catch (e) { h = []; }
    h.unshift(c); localStorage.setItem(HIST_KEY, JSON.stringify(h.slice(0, 30)));
    showCal();
  }
  function K() { var c = getCal(); return c && isFinite(c.K_dB) ? c.K_dB : null; }
  function showCal() {
    var c = getCal(), pill = $('calPill');
    if (c) {
      pill.className = 'pill ok'; pill.textContent = 'K = ' + fmt(c.K_dB) + ' дБ';
      $('calNow').innerHTML = 'K = <b>' + fmt(c.K_dB) + ' дБ</b>, ' + c.date.slice(0, 16).replace('T', ' ') +
        (c.kind === 'testo' ? '. testo ' + fmt(c.testo_dBA) + ' дБА, телефон ' + fmt(c.phone_LA_dBFS) + ' дБFS(A).' : '. Введена вручную.');
    } else {
      pill.className = 'pill bad'; pill.textContent = 'нет калибровки';
      $('calNow').textContent = 'Калибровки нет: уровни показываются в дБFS (относительно полной шкалы), а не в дБ.';
    }
    var h = []; try { h = JSON.parse(localStorage.getItem(HIST_KEY)) || []; } catch (e) { h = []; }
    $('calHist').innerHTML = '<b>История калибровок</b><br>' + (h.length ? h.map(function (x) {
      return x.date.slice(0, 16).replace('T', ' ') + ' — K ' + fmt(x.K_dB) + (x.kind === 'testo' ? ' (testo ' + fmt(x.testo_dBA) + ')' : ' (вручную)');
    }).join('<br>') : 'пусто');
  }

  // ---------- хранилище точек (IndexedDB: точки отдельно, PCM отдельно) ----------
  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      var r = indexedDB.open('shumomer', 1);
      r.onupgradeneeded = function () { var d = r.result; d.createObjectStore('points', { keyPath: 'id' }); d.createObjectStore('pcm'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(new Error('IndexedDB не открылась: ' + r.error)); };
    });
    return dbp;
  }
  function tx(stores, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(stores, mode), out;
        t.oncomplete = function () { res(out); };
        t.onerror = function () { rej(new Error('Запись в память телефона не удалась: ' + t.error)); };
        t.onabort = function () { rej(new Error('Запись в память телефона прервана: ' + t.error + ' (мало места?)')); };
        out = fn(t);
      });
    });
  }
  function allPoints() {
    return tx(['points'], 'readonly', function (t) { var r = t.objectStore('points').getAll(), box = {}; r.onsuccess = function () { box.v = r.result; }; return box; })
      .then(function (b) { return b.v.sort(function (a, c) { return a.start < c.start ? -1 : 1; }); });
  }
  function savePoint(p, pcm) { return tx(['points', 'pcm'], 'readwrite', function (t) { t.objectStore('points').put(p); t.objectStore('pcm').put(pcm.buffer, p.id); }); }
  function getPcm(id) {
    return tx(['pcm'], 'readonly', function (t) { var r = t.objectStore('pcm').get(id), box = {}; r.onsuccess = function () { box.v = r.result; }; return box; })
      .then(function (b) { if (!b.v) throw new Error('Нет записи для точки ' + id); return new Int16Array(b.v); });
  }
  function delPoint(id) { return tx(['points', 'pcm'], 'readwrite', function (t) { t.objectStore('points').delete(id); t.objectStore('pcm').delete(id); }); }
  function wipeAll() { return tx(['points', 'pcm'], 'readwrite', function (t) { t.objectStore('points').clear(); t.objectStore('pcm').clear(); }); }

  // ---------- звук ----------
  var ctx = null, stream = null, live = null, micInfo = null, capture = null, dirty = false;

  function micSummary(track) {
    var sup = navigator.mediaDevices.getSupportedConstraints ? navigator.mediaDevices.getSupportedConstraints() : {};
    var st = track && track.getSettings ? track.getSettings() : {};
    var keys = ['echoCancellation', 'noiseSuppression', 'autoGainControl'];
    var info = { requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, supported: {}, settings: {},
      label: track ? track.label : '', context_rate: ctx ? ctx.sampleRate : null, track_rate: st.sampleRate || null, channels: st.channelCount || null };
    keys.forEach(function (k) { info.supported[k] = !!sup[k]; info.settings[k] = st[k] === undefined ? null : st[k]; });
    // off — все три выключены; ec_off — эхоподавление выключено, остальные флаги браузер не поддерживает (не сообщает);
    // on — что-то включено; unknown — браузер поддерживает флаг, но не сообщил его значение
    if (keys.some(function (k) { return info.settings[k] === true; })) info.verdict = 'on';
    else if (keys.every(function (k) { return info.settings[k] === false; })) info.verdict = 'off';
    else if (info.settings.echoCancellation === false && keys.every(function (k) { return info.settings[k] === false || !info.supported[k]; })) info.verdict = 'ec_off';
    else info.verdict = 'unknown';
    info.warnings = [];
    if (/airpods|bluetooth|headset|hands-?free|beats|наушн|гарнитур/i.test(info.label || ''))
      info.warnings.push('пишет микрофон гарнитуры «' + info.label + '», а не телефона — отключите Bluetooth-наушники');
    if (info.track_rate && info.track_rate < 44100)
      info.warnings.push('микрофон отдаёт ' + info.track_rate + ' Гц — это гарнитура или телефонный режим, верх спектра обрезан');
    if (info.channels && info.channels > 1)
      info.warnings.push('микрофон отдаёт ' + info.channels + ' канала — среднее двух микрофонов искажает спектр');
    return info;
  }
  function showMic() {
    var m = micInfo, names = { echoCancellation: 'эхоподавление', noiseSuppression: 'шумоподавление', autoGainControl: 'автоусиление (АРУ)' };
    if (!m) { $('micInfo').textContent = 'Микрофон выключен.'; return; }
    var parts = Object.keys(names).map(function (k) {
      var v = m.settings[k];
      return names[k] + ': ' + (v === false ? '<span class="mic-ok">выкл.</span>' : v === true ? '<span class="mic-bad">ВКЛ.</span>' :
        m.supported && !m.supported[k] ? 'браузер не поддерживает' : '<span class="mic-bad">не сообщает</span>');
    });
    var verdict = m.verdict === 'off' ? '<b class="mic-ok">Обработка голоса выключена — запись честная.</b>' :
      m.verdict === 'ec_off' ? '<b class="mic-ok">Эхоподавление выключено.</b> Шумоподавление и АРУ Safari отдельно не настраивает — проверка: дБА телефона и testo совпадают на тихом и громком шуме.' :
      m.verdict === 'on' ? '<b class="mic-bad">Браузер не выключил обработку голоса — уровни и спектр искажены, калибровка не держится.</b>' :
        '<b class="mic-bad">Браузер не подтвердил, что обработка голоса выключена.</b>';
    $('micInfo').innerHTML = (m.test ? 'Тестовый сигнал. ' : '') + verdict + '<br>' + parts.join(' · ') +
      '<br>Частота: ' + m.context_rate + ' Гц' + (m.track_rate ? ' (микрофон ' + m.track_rate + ')' : '') + (m.label ? ' · ' + esc(m.label) : '') +
      (m.warnings && m.warnings.length ? '<br><b class="mic-bad">Внимание: ' + m.warnings.map(esc).join('; ') + '.</b>' : '');
  }

  function testSource() {
    var n = 10 * FS, buf = ctx.createBuffer(1, n, FS), x = buf.getChannelData(0), seed = 12345;
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    function g() { var u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); }
    var b = [0, 0, 0, 0, 0, 0, 0], i;
    function pink() { var w = g(); b[0] = 0.99886 * b[0] + w * 0.0555179; b[1] = 0.99332 * b[1] + w * 0.0750759; b[2] = 0.969 * b[2] + w * 0.153852;
      b[3] = 0.8665 * b[3] + w * 0.3104856; b[4] = 0.55 * b[4] + w * 0.5329522; b[5] = -0.7616 * b[5] - w * 0.016898;
      var y = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362; b[6] = w * 0.115926; return y * 0.012; }
    for (i = 0; i < n; i++) {
      var t = i / FS;
      if (TEST === 'tone1k') x[i] = 0.1 * Math.sin(2 * Math.PI * 1000 * t);
      else if (TEST === 'pink') x[i] = pink();
      else x[i] = 0.2 * pink() + 0.05 * Math.sin(2 * Math.PI * 50 * t) + 0.02 * Math.sin(2 * Math.PI * 600 * t) + 0.03 * Math.sin(2 * Math.PI * 250 * t);
    }
    var s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start();
    return s;
  }

  function startAudio() {
    err('');
    if (!window.AudioWorkletNode) return Promise.reject(new Error('В этом браузере нет AudioWorklet — нужен iOS 14.5 или новее (Safari). Обновите iOS.'));
    if (!TEST && !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia))
      return Promise.reject(new Error('Микрофон недоступен: страница должна быть открыта по https:// (или установлена на экран «Домой» с https-адреса).'));
    // контекст — сразу в обработчике нажатия (iOS разрешает звук только по жесту)
    ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: FS, latencyHint: 'interactive' });
    var resumed = ctx.resume();
    if (ctx.sampleRate !== FS) {
      var r = ctx.sampleRate; ctx.close(); ctx = null;
      return Promise.reject(new Error('Браузер дал частоту ' + r + ' Гц вместо 48000 — запись не подойдёт программе анализа. Сообщите разработчику модель iPhone и версию iOS.'));
    }
    var getSrc = TEST ? Promise.resolve(null) : navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }, video: false
    });
    return Promise.all([getSrc, resumed, ctx.audioWorklet.addModule('worklet.js')]).then(function (a) {
      stream = a[0];
      if (ctx.state !== 'running') return ctx.resume().then(function () { return a; });
      return a;
    }).then(function () {
      var src, node = new AudioWorkletNode(ctx, 'shum-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      if (TEST) { src = testSource(); micInfo = { test: true, settings: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, verdict: 'off', warnings: [], context_rate: ctx.sampleRate }; }
      else { src = ctx.createMediaStreamSource(stream); micInfo = micSummary(stream.getAudioTracks()[0]); }
      var mute = ctx.createGain(); mute.gain.value = 0;       // узел должен быть подключён к выходу, иначе не тикает
      src.connect(node); node.connect(mute); mute.connect(ctx.destination);
      live = new D.Live(FS, LIVE_N, LIVE_HOP);
      node.port.onmessage = onBlock;
      ctx.onstatechange = function () {
        if (ctx && ctx.state !== 'running' && capture) abortCapture('звук остановлен системой (звонок, другое приложение, блокировка экрана)');
      };
      showMic();
      $('micBtn').textContent = 'Выключить микрофон';
      $('liveBox').hidden = false;
    });
  }
  function stopAudio() {
    if (capture) abortCapture('микрофон выключен');
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    if (ctx) ctx.close();
    ctx = null; stream = null; live = null; micInfo = null;
    $('micBtn').textContent = 'Включить микрофон'; $('liveBox').hidden = true; showMic();
  }
  /** Звук готов к замеру. Вызывать синхронно из нажатия: resume() на iOS работает только по жесту. */
  function ensureAudio() { try { return ensureAudio0(); } catch (e) { stopAudio(); return Promise.reject(e); } }
  function ensureAudio0() {
    var tr = stream && stream.getAudioTracks()[0];
    if (ctx && tr && tr.readyState === 'ended') stopAudio();          // дорожку закрыла система — запуск заново
    if (!ctx) return startAudio().catch(function (e) { stopAudio(); throw e; });
    if (ctx.state === 'running') return Promise.resolve();
    return ctx.resume().then(function () {
      if (ctx.state !== 'running') throw new Error('Звук не запускается (' + ctx.state + '). Нажмите «Выключить микрофон» и снова «Включить».');
    });
  }
  var lastBlock = 0;

  function onBlock(e) {
    var b = e.data;
    lastBlock = Date.now();
    if (!live) return;
    if (live.push(b)) dirty = true;
    if (capture) {
      var need = capture.target - capture.got;
      var part = need < b.length ? b.subarray(0, need) : b;
      capture.chunks.push(part); capture.got += part.length;
      if (capture.onProgress) capture.onProgress(capture.got / capture.target);
      if (capture.got >= capture.target) { var c = capture; capture = null; c.done(); }
    }
  }
  /** Набрать seconds секунд отсчётов → Promise<Float32Array>. */
  function captureSeconds(seconds, onProgress) {
    return new Promise(function (res, rej) {
      if (capture) { rej(new Error('Уже идёт другой замер.')); return; }
      var c = { target: Math.round(seconds * FS), got: 0, chunks: [], onProgress: onProgress, reject: rej };
      var t0 = Date.now();
      c.guard = setInterval(function () {      // сторож: блоки должны идти; 2 с без блоков — микрофон молчит
        if (capture === c && Date.now() - Math.max(lastBlock, t0) > 2000) abortCapture('микрофон перестал отдавать звук (звонок, Siri, другое приложение?)');
      }, 500);
      c.done = function () {
        clearInterval(c.guard);
        var x = new Float32Array(c.target), o = 0, nz = false;
        c.chunks.forEach(function (ch) { x.set(ch, o); o += ch.length; });
        for (var i = 0; i < x.length; i++) if (x[i] !== 0) { nz = true; break; }
        if (!nz) { rej(new Error('Микрофон отдал полную тишину (одни нули) — система его заглушила. Выключите и включите микрофон, перемерьте.')); return; }
        res(x);
      };
      capture = c;
    });
  }
  function abortCapture(why) {
    if (job) job.cancelled = why;
    if (capture) { var c = capture; capture = null; clearInterval(c.guard); c.reject(new Error('Измерение прервано: ' + why + '.')); }
  }
  // job — текущий замер (точка или калибровка); второй не начинается, «Прервать» действует и во время отсчёта
  var job = null;
  function startJob(kind) {
    if (job) { err('Уже идёт ' + job.kind + ' — дождитесь конца или нажмите «Прервать».'); return false; }
    job = { kind: kind, cancelled: null }; return true;
  }
  function endJob() { job = null; }
  document.addEventListener('visibilitychange', function () { if (document.hidden) abortCapture('программа ушла в фон или погас экран'); });

  var wake = null;
  var wakeWant = 0;
  /** Не гасить экран. → Promise<bool> — получилось ли (в программе со значка «Домой» до iOS 18.4 не работает). */
  function wakeOn() {
    var my = ++wakeWant;
    if (!navigator.wakeLock) return Promise.resolve(false);
    return navigator.wakeLock.request('screen').then(function (w) {
      if (my !== wakeWant) { w.release(); return false; }
      if (wake) wake.release();
      wake = w; return true;
    }, function () { return false; });
  }
  function wakeOff() { wakeWant++; if (wake) { wake.release(); wake = null; } }
  var NOWAKE = 'Экран может погаснуть и прервать замер: Настройки → Экран и яркость → Автоблокировка → «Никогда» на время замеров.';

  /** Обратный отсчёт n с (руки от телефона). */
  function countdown(el, n) {
    return new Promise(function (res, rej) {
      var k = n; el.textContent = k;
      var t = setInterval(function () {
        if (job && job.cancelled) { clearInterval(t); el.textContent = ''; rej(new Error('Измерение прервано: ' + job.cancelled + '.')); return; }
        if (!ctx || ctx.state !== 'running') { clearInterval(t); el.textContent = ''; rej(new Error('Звук остановлен — замер не начат.')); return; }
        k--; if (k <= 0) { clearInterval(t); el.textContent = ''; res(); } else el.textContent = k;
      }, 1000);
    });
  }

  // ---------- отрисовка спектра ----------
  var view = 'oct', avg = 'S', peakReset = 0;
  function bars(levels, bands, k) {
    return bands.map(function (b, i) { return { f: b.nom, v: levels[i] + (k === null ? 0 : k) }; });
  }
  function draw() {
    if (!dirty || !live || !live.frames) return;
    dirty = false;
    var k = K(), spec = live.spectrum(avg), t = D.totals(spec), unit = k === null ? 'дБFS' : 'дБ';
    var add = k === null ? 0 : k;
    // крупно — выбранная коррекция (A/C/Z), мелко — две другие
    var WU = { A: ['дБА', 'дБFS(A)'], C: ['дБС', 'дБFS(C)'], Z: ['дБ', 'дБFS(Z)'] };
    var oth = ['A', 'C', 'Z'].filter(function (w) { return w !== wsel; });
    $('vLA').textContent = fmt(t['L' + wsel] + add); $('uLA').textContent = WU[wsel][k === null ? 1 : 0];
    oth.forEach(function (w, j) { $('nO' + (j + 1)).textContent = 'L' + w; $('vO' + (j + 1)).textContent = fmt(t['L' + w] + add) + ' ' + WU[w][k === null ? 1 : 0]; });
    $('liveMode').textContent = (avg === 'S' ? 'Характеристика S (τ = 1 с)' : 'Leq с момента сброса: ' + fmt(live.nsum * LIVE_HOP / FS, 0) + ' с') +
      (live.peak >= 0.999 ? ' · ПЕРЕГРУЗКА микрофона' : '') + (k === null ? ' · без калибровки' : '');
    if (avg === 'S' && Date.now() - peakReset > 3000) { live.peak = 0; peakReset = Date.now(); }
    var cv = $('chart'), dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    var g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    var L = 34, R = 6, T = 8, B = 22, pw = W - L - R, ph = H - T - B;
    var data, maxv = -Infinity, i;
    if (view === 'nb') {
      var P = spec.P, df = spec.df, f0 = 20, f1 = 20000, lf0 = Math.log10(f0), lf1 = Math.log10(f1);
      data = [];
      for (var x = 0; x < pw; x++) {
        var fa = Math.pow(10, lf0 + (lf1 - lf0) * x / pw), fb = Math.pow(10, lf0 + (lf1 - lf0) * (x + 1) / pw);
        var ka = Math.round(fa / df), kb = Math.max(ka, Math.round(fb / df)), m = 0;
        for (var kk = ka; kk <= kb && kk < P.length; kk++) if (P[kk] > m) m = P[kk];
        var v = D.lg(m * df) + add; data.push(v); if (v > maxv) maxv = v;
      }
    } else {
      var bands = view === 'oct' ? D.OCTAVES : D.THIRDS;
      data = bars(D.bandLevels(spec, bands), bands, k);
      data.forEach(function (d) { if (d.v > maxv) maxv = d.v; });
    }
    if (!isFinite(maxv)) return;
    var top = Math.ceil((maxv + 3) / 10) * 10, bot = top - (view === 'nb' ? 90 : 70);
    var Y = function (v) { return T + ph * (1 - (Math.max(bot, Math.min(top, v)) - bot) / (top - bot)); };
    g.font = '11px -apple-system, Segoe UI, sans-serif'; g.fillStyle = '#5d6b78'; g.strokeStyle = '#e1e6ea'; g.lineWidth = 1;
    for (var yv = bot; yv <= top; yv += 10) { var yy = Math.round(Y(yv)) + 0.5; g.beginPath(); g.moveTo(L, yy); g.lineTo(W - R, yy); g.stroke(); g.fillText(yv, 2, yy + 4); }
    if (view === 'nb') {
      var X = function (f) { return L + pw * (Math.log10(f) - lf0) / (lf1 - lf0); };
      g.fillStyle = 'rgba(232,198,106,.25)'; g.fillRect(L, T, X(100) - L, ph);
      g.fillStyle = '#5d6b78';
      [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].forEach(function (f) {
        var xx = Math.round(X(f)) + 0.5; g.strokeStyle = '#e1e6ea'; g.beginPath(); g.moveTo(xx, T); g.lineTo(xx, T + ph); g.stroke();
        g.fillText(f >= 1000 ? (f / 1000) + 'k' : String(f), xx - 8, H - 6);
      });
      g.strokeStyle = '#0b6bcb'; g.lineWidth = 1.4; g.beginPath();
      data.forEach(function (v, j) { var yy2 = Y(v); if (j === 0) g.moveTo(L + j, yy2); else g.lineTo(L + j, yy2); });
      g.stroke();
      g.fillStyle = '#5d6b78'; g.fillText(unit + ' в полосе ' + fmt(spec.df, 2) + ' Гц', L + 4, T + 12);
    } else {
      var n = data.length, bw = pw / n;
      data.forEach(function (d, j) {
        var x0 = L + j * bw + bw * 0.12, w = bw * 0.76, y = Y(d.v);
        g.fillStyle = d.f < 100 ? '#d9b65a' : '#0b6bcb'; g.fillRect(x0, y, w, T + ph - y);
        if (view === 'oct') { g.fillStyle = '#14202b'; g.fillText(fmt(d.v, 0), x0 + w / 2 - 8, y - 3); }
        if (view === 'oct' || j % 3 === 1) { g.fillStyle = '#5d6b78'; var lab = d.f >= 1000 ? (d.f / 1000) + 'k' : String(d.f); g.fillText(lab, x0 + w / 2 - lab.length * 3, H - 6); }
      });
      var cells = data.map(function (d) { return '<td' + (d.f < 100 ? ' class="low"' : '') + '>' + fmt(d.v) + '</td>'; }).join('');
      var heads = data.map(function (d) { return '<th' + (d.f < 100 ? ' class="low"' : '') + '>' + String(d.f).replace('.', ',') + '</th>'; }).join('');
      $('bandTbl').innerHTML = '<table><tr><th>Гц</th>' + heads + '</tr><tr><th>' + unit + '</th>' + cells + '</tr></table>';
    }
    if (view === 'nb') $('bandTbl').innerHTML = '<span class="small">Жёлтым — ниже 100 Гц, где микрофон телефона занижает уровни.</span>';
  }
  function loop() { draw(); requestAnimationFrame(loop); }
  requestAnimationFrame(loop);

  // ---------- вкладки и переключатели ----------
  Array.prototype.forEach.call(document.querySelectorAll('nav button[data-t]'), function (b) {
    b.onclick = function () {
      document.querySelectorAll('nav button').forEach(function (x) { x.classList.toggle('on', x === b); });
      document.querySelectorAll('section').forEach(function (s) { s.classList.toggle('on', s.id === 'tab-' + b.dataset.t); });
      if (b.dataset.t === 'send') sendInfo();
      dirty = true;
    };
  });
  function segment(id, attr, cb) {
    var bs = document.querySelectorAll('#' + id + ' button');
    bs.forEach(function (b) { b.onclick = function () { bs.forEach(function (x) { x.classList.toggle('on', x === b); }); cb(b.dataset[attr]); dirty = true; }; });
  }
  segment('viewSeg', 'v', function (v) { view = v; });
  segment('avgSeg', 'a', function (a) { avg = a; });
  var wsel = 'A';
  try { var ws = localStorage.getItem('shumomer.weight'); if (ws === 'C' || ws === 'Z') wsel = ws; } catch (e) {}
  document.querySelectorAll('#wSeg button').forEach(function (b) { b.classList.toggle('on', b.dataset.w === wsel); });
  segment('wSeg', 'w', function (w) { wsel = w; try { localStorage.setItem('shumomer.weight', w); } catch (e) {} });
  var mode = 'fan_on';
  segment('modeSeg', 'm', function (m) { mode = m; });
  $('leqReset').onclick = function () { if (live) live.reset(); dirty = true; };
  $('micBtn').onclick = function () {
    if (ctx) stopAudio();
    else startAudio().catch(function (e) { stopAudio(); err(e.name === 'NotAllowedError' ? 'Доступ к микрофону запрещён. Настройки → Safari (в iOS 18: Настройки → Приложения → Safari) → Микрофон → «Разрешить», затем снова «Включить микрофон».' : String(e.message || e)); });
  };

  // ---------- измерение в точке ----------
  function nextName(s) { var m = /^(.*?)(\d+)(\D*)$/.exec(s); return m ? m[1] + (+m[2] + 1) + m[3] : s + '2'; }
  $('ptNext').onclick = function () { $('ptName').value = nextName($('ptName').value.trim()); };
  $('measStop').onclick = function () { abortCapture('остановлено кнопкой'); };
  $('measBtn').onclick = function () {
    var name = $('ptName').value.trim();
    if (!name) { err('Введите имя точки (Т1, Т2…).'); return; }
    var testo = parseNum($('ptTesto').value);
    if (testo !== null && !(testo > 0 && testo < 140)) { err('Показание testo — число в дБА, например 70,5.'); return; }
    if (!startJob('замер точки')) return;
    err('');
    $('measBtn').disabled = true; $('measBox').hidden = false; $('measProg').style.width = '0';
    $('measInfo').textContent = 'Не трогайте телефон и не говорите.';
    var start, x;
    ensureAudio().then(function () {
      wakeOn().then(function (ok) { if (!ok && job) $('measInfo').textContent = 'Не трогайте телефон и не говорите. ' + NOWAKE; });
      return countdown($('measCount'), 3);
    }).then(function () {
      if (live) live.reset();
      start = nowIso();
      return captureSeconds(MEAS_S, function (q) {
        $('measProg').style.width = (q * 100).toFixed(1) + '%';
        var k = K(), t = D.totals(live.spectrum('LEQ'));
        $('measInfo').textContent = 'Идёт замер: ' + fmt(q * MEAS_S, 0) + ' из ' + MEAS_S + ' с. Leq ' + fmt(t.LA + (k === null ? 0 : k)) + (k === null ? ' дБFS(A)' : ' дБА');
      });
    }).then(function (rec) {
      x = rec;
      $('measInfo').textContent = 'Считаю спектр…';
      return new Promise(function (r) { setTimeout(r, 30); });
    }).then(function () {
      var r = D.analyze(x, FS, {});
      var res = { LA: r.LA, LC: r.LC, LZ: r.LZ, oct: r.oct, third: r.third, peak_dBFS: r.peak_dBFS, clip: r.clip, LA_1s: D.laPerSecond(x, FS) };
      var p = { id: 'p' + Date.now(), name: name, mode: mode, comment: $('ptComment').value.trim(), start: start, duration_s: MEAS_S, fs: FS,
        testo_dBA: testo, K_dB: K(), r: res, mic: micInfo, interrupted: false, app: VERSION };
      return savePoint(p, F.toPcm16(x)).then(function () { dropReady(); return p; });
    }).then(function (p) {
      $('ptName').value = nextName(name); $('ptTesto').value = ''; $('ptComment').value = '';
      $('measInfo').textContent = 'Сохранено: ' + p.name + ' — LA ' + fmt(p.r.LA + (p.K_dB === null ? 0 : p.K_dB)) + (p.K_dB === null ? ' дБFS(A)' : ' дБА') +
        (p.r.clip ? '. ВНИМАНИЕ: перегрузка микрофона (' + p.r.clip + ' отсчётов) — точку перемерить дальше от источника.' : '.');
      renderPoints();
    }).catch(function (e) {
      err(String(e.message || e));
    }).then(function () {
      endJob(); wakeOff(); $('measBtn').disabled = false; $('measCount').textContent = '';
      setTimeout(function () { if (!job) $('measBox').hidden = true; }, 6000);
    });
  };

  function renderPoints() {
    return allPoints().then(function (ps) {
      $('ptSummary').textContent = ps.length ? 'Точек: ' + ps.length + '. Уровни — с поправкой K на момент замера.' : 'Точек пока нет.';
      $('ptList').innerHTML = ps.map(function (p) {
        var k = p.K_dB, add = k === null ? 0 : k, u = k === null ? 'дБFS' : 'дБ';
        var oct = p.r.oct.map(function (v, i) { return '<td' + (i < 2 ? ' class="low"' : '') + '>' + fmt(v + add) + '</td>'; }).join('');
        var heads = D.OCTAVES.map(function (b, i) { return '<th' + (i < 2 ? ' class="low"' : '') + '>' + String(b.nom).replace('.', ',') + '</th>'; }).join('');
        var s1 = p.r.LA_1s.filter(isFinite), spread = s1.length ? Math.max.apply(null, s1) - Math.min.apply(null, s1) : 0;
        return '<div class="pt"><div class="h"><div><b>' + esc(p.name) + '</b><span class="tag ' + (p.mode === 'fan_on' ? 'fan' : 'bg') + '">' +
          F.MODES[p.mode].ru + '</span>' + (p.r.clip ? '<span class="tag badt">перегрузка</span>' : '') +
          (p.mic && p.mic.verdict !== 'off' && p.mic.verdict !== 'ec_off' ? '<span class="tag badt">обработка голоса?</span>' : '') + (p.mic && p.mic.warnings && p.mic.warnings.length ? '<span class="tag badt">не тот микрофон?</span>' : '') + '</div>' +
          '<div><b>' + fmt(p.r.LA + add) + '</b> ' + (k === null ? 'дБFS(A)' : 'дБА') + '</div></div>' +
          '<div class="small">' + p.start.slice(11, 16) + ' · ' + p.duration_s + ' с · LC ' + fmt(p.r.LC + add) + ' · разброс LA по секундам ' + fmt(spread) + ' дБ' +
          (p.testo_dBA !== null ? ' · testo ' + fmt(p.testo_dBA) + ' дБА' : '') + (k === null ? ' · без калибровки' : ' · K ' + fmt(k)) +
          (p.comment ? '<br>' + esc(p.comment) : '') + '</div>' +
          '<div class="tbl"><table><tr><th>Гц</th>' + heads + '</tr><tr><th>' + u + '</th>' + oct + '</tr></table></div>' +
          '<button class="sec" data-del="' + p.id + '" style="padding:5px 10px;font-size:13px;margin-top:4px">Удалить точку</button></div>';
      }).join('');
      Array.prototype.forEach.call(document.querySelectorAll('[data-del]'), function (b) {
        b.onclick = function () {
          var p = ps.filter(function (q) { return q.id === b.dataset.del; })[0];
          if (confirm('Удалить точку ' + p.name + ' (' + F.MODES[p.mode].ru + ', ' + p.start.slice(11, 16) + ') вместе с записью? Вернуть будет нельзя.'))
            delPoint(p.id).then(function () { dropReady(); return renderPoints(); }).catch(function (e) { err(e.message); });
        };
      });
      return ps;
    });
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // ---------- калибровка ----------
  var calPhone = null, calInfo = null;
  function calUpdate() {
    var t = parseNum($('calTesto').value), ok = calPhone !== null && t !== null && t > 20 && t < 140;
    $('calK').textContent = ok ? fmt(t - calPhone) : '—';
    $('calSave').disabled = !ok;
  }
  $('calTesto').oninput = calUpdate;
  $('calMeas').onclick = function () {
    if (!startJob('калибровка')) return;
    err(''); $('calMeas').disabled = true; calPhone = null; $('calBox').hidden = false; $('calRes').hidden = true; $('calProg').style.width = '0';
    ensureAudio().then(function () { wakeOn(); return countdown($('calCount'), 3); })
      .then(function () { return captureSeconds(CAL_S, function (q) { $('calProg').style.width = (q * 100).toFixed(1) + '%'; }); })
      .then(function (x) {
        var r = D.analyze(x, FS, {}), s1 = D.laPerSecond(x, FS);
        if (!isFinite(r.LA)) throw new Error('Микрофон не дал сигнала — калибровка невозможна. Выключите и включите микрофон.');
        if (r.clip) throw new Error('Перегрузка микрофона (' + r.clip + ' отсчётов) — отодвиньте телефон от источника и повторите.');
        calPhone = Math.round(r.LA * 10) / 10;
        var spread = Math.max.apply(null, s1) - Math.min.apply(null, s1);
        calInfo = { spread_dB: Math.round(spread * 10) / 10, clip: r.clip, mic: micInfo, duration_s: CAL_S };
        $('calPhone').textContent = fmt(calPhone);
        $('calSpread').textContent = '(разброс по секундам ' + fmt(spread) + ' дБ' + (spread > 3 ? ' — шум неровный, калибровка ненадёжна' : '') + ')' +
          (r.clip ? ' ПЕРЕГРУЗКА — отодвиньте телефон от источника.' : '') + (r.LA < -75 ? ' Слишком тихо для калибровки.' : '') +
          (micInfo && micInfo.verdict !== 'off' && micInfo.verdict !== 'ec_off' ? ' Браузер не подтвердил отключение обработки голоса!' : '') +
          (micInfo && micInfo.warnings && micInfo.warnings.length ? ' ' + micInfo.warnings.join('; ') + '.' : '');
        $('calRes').hidden = false; calUpdate();
      })
      .catch(function (e) { err(String(e.message || e)); })
      .then(function () { endJob(); wakeOff(); $('calMeas').disabled = false; $('calBox').hidden = true; });
  };
  $('calSave').onclick = function () {
    var t = parseNum($('calTesto').value);
    if (calPhone === null || !isFinite(calPhone) || t === null || !isFinite(t)) { err('Сначала замер и показание testo.'); return; }
    setCal({ kind: 'testo', K_dB: Math.round((t - calPhone) * 10) / 10, testo_dBA: t, phone_LA_dBFS: calPhone, date: nowIso(),
      spread_dB: calInfo.spread_dB, clip: calInfo.clip, duration_s: calInfo.duration_s, mic: calInfo.mic, ua: navigator.userAgent, app: VERSION });
    $('calRes').hidden = true; $('calTesto').value = ''; calPhone = null;
  };
  $('calManualSave').onclick = function () {
    var k = parseNum($('calManual').value);
    if (k === null || !isFinite(k) || k < 0 || k > 200) { err('K — число в дБ, обычно 90…130.'); return; }
    err(''); setCal({ kind: 'manual', K_dB: k, date: nowIso(), ua: navigator.userAgent, app: VERSION }); $('calManual').value = '';
  };

  // ---------- отправка ----------
  $('objName').value = localStorage.getItem('shumomer.object') || '';
  $('objName').oninput = function () { localStorage.setItem('shumomer.object', $('objName').value); };
  function sendInfo() {
    allPoints().then(function (ps) {
      var mb = ps.reduce(function (s, p) { return s + p.duration_s * FS * 2; }, 0) / 1048576;
      $('sendInfo').textContent = ps.length ? 'Точек: ' + ps.length + '. Записи WAV — около ' + fmt(mb, 0) + ' МБ.' : 'Точек нет — отправлять нечего.';
    });
  }
  var ready = null;
  function dropReady() { ready = null; $('sendBox').hidden = true; }
  var PART_BYTES = (TEST && Q.get('part') ? +Q.get('part') : 40) * 1048576;   // WAV в одном ZIP не больше 40 МБ: память iPhone и лимиты почты
  function stamp() { var s = nowIso(); return s.slice(0, 10) + '_' + s.slice(11, 13) + s.slice(14, 16); }
  function prepare(withWav) {
    err(''); $('sendBox').hidden = true; ready = null;
    var obj = $('objName').value.trim();
    return allPoints().then(function (ps) {
      if (!ps.length) throw new Error('Точек нет — отправлять нечего.');
      var taken = {}, names = {};
      ps.forEach(function (p) { names[p.id] = F.pointFileBase(p, taken) + '.wav'; });
      var base = 'shum_' + (obj ? F.latin(obj) + '_' : '') + stamp();
      var sess = { app: 'Шумомер Промвент (iPhone, веб) ' + VERSION, object: obj, exported: nowIso(),
        device: { userAgent: navigator.userAgent, sample_rate: FS }, calibration: getCal() };
      var js = F.sessionJson(sess, ps, withWav ? names : {}, D.OCTAVES.map(function (b) { return b.nom; }), D.THIRDS.map(function (b) { return b.nom; }));
      var files = [{ name: base + '.json', data: F.utf8(JSON.stringify(js, null, 1)) }, { name: base + '.csv', data: F.utf8(F.sessionCsv(js)) }];
      if (!withWav) return { base: base, files: files };
      // точки раскладываются по частям ≤ PART_BYTES; в каждой части — полные JSON и CSV
      var parts = [[]], acc = 0;
      ps.forEach(function (p) {
        var sz = p.duration_s * p.fs * 2 + 44;
        if (acc + sz > PART_BYTES && parts[parts.length - 1].length) { parts.push([]); acc = 0; }
        parts[parts.length - 1].push(p); acc += sz;
      });
      var zips = [];
      return parts.reduce(function (pr, part, i) {
        return pr.then(function () {
          var wavs = [];
          return part.reduce(function (q, p) {
            return q.then(function () { return getPcm(p.id).then(function (pcm) { wavs.push({ name: names[p.id], data: F.wavFromPcm16(pcm, p.fs) }); }); });
          }, Promise.resolve()).then(function () {
            var nm = base + (parts.length > 1 ? '_part' + (i + 1) + 'of' + parts.length : '') + '.zip';
            zips.push(new File([F.zip(files.concat(wavs))], nm, { type: 'application/zip' }));
          });
        });
      }, Promise.resolve()).then(function () { return { zips: zips }; });
    }).then(function (o) {
      var out;
      if (o.zips) out = o.zips;
      else out = o.files.map(function (f) { return new File([f.data], f.name, { type: /\.json$/.test(f.name) ? 'application/json' : 'text/csv' }); });
      ready = out;
      var size = out.reduce(function (s, f) { return s + f.size; }, 0);
      $('sendReady').textContent = 'Готово: ' + out.map(function (f) { return f.name; }).join(', ') + ' — ' + fmt(size / 1048576, 1) + ' МБ.';
      $('sendBtn').textContent = navigator.canShare && navigator.canShare({ files: out }) ? 'Отправить… (Telegram, почта, «Файлы»)' : 'Скачать';
      $('sendBox').hidden = false;
    }).catch(function (e) { err(String(e.message || e)); });
  }
  $('prepAll').onclick = function () { prepare(true); };
  $('prepTbl').onclick = function () { prepare(false); };
  $('sendBtn').onclick = function () {
    if (!ready) return;
    if (navigator.canShare && navigator.canShare({ files: ready })) {
      navigator.share({ files: ready, title: 'Замеры шума' }).catch(function (e) { if (e.name !== 'AbortError') err('Отправка не удалась: ' + e.message); });
    } else {
      ready.forEach(function (f) {
        var a = document.createElement('a'), u = URL.createObjectURL(f); a.href = u; a.download = f.name;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
      });
    }
  };
  $('wipeBtn').onclick = function () {
    allPoints().then(function (ps) {
      if (!ps.length) { err('Точек нет.'); return; }
      if (!confirm('Удалить с телефона все ' + ps.length + ' точек и их записи? Файлы отправили? Вернуть будет нельзя.')) return;
      return wipeAll().then(function () { $('ptName').value = 'Т1'; renderPoints(); sendInfo(); dropReady(); });
    }).catch(function (e) { err(e.message); });
  };

  // ---------- старт ----------
  window.ShumApp = { version: VERSION, allPoints: allPoints, getPcm: getPcm, prepare: prepare, ready: function () { return ready; }, getCal: getCal };
  showCal(); showMic();
  renderPoints().catch(function (e) { err(e.message); });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function (e) { console.warn('service worker не зарегистрирован — без интернета программа не откроется:', e); return null; }).then(function (reg) {
      if (!reg) return;
      reg.addEventListener('updatefound', function () {
        var w = reg.installing;
        w.addEventListener('statechange', function () { if (w.state === 'installed' && navigator.serviceWorker.controller) $('updBox').hidden = false; });
      });
    });
    $('updBtn').onclick = function () { location.reload(); };
  }
})();
