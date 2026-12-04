/* Шумомер Промвент — файлы обмена: WAV PCM, ZIP без сжатия, CSV, JSON сеанса.
 * Формат описан в ..\ФОРМАТ_ФАЙЛОВ.md (единственный экземпляр описания). Работает в Safari и в Node.
 */
(function (root) {
  'use strict';

  var FORMAT = 'promvent-shumomer';
  var FORMAT_VERSION = 1;

  // ---------------- WAV: PCM 16 бит, моно ----------------
  /** Float (±1) → PCM 16 бит. Масштаб 32768 (как читает эталон: int16/32768), насыщение на краях. */
  function toPcm16(x) {
    var n = x.length, out = new Int16Array(n);
    for (var i = 0; i < n; i++) {
      var s = Math.round(x[i] * 32768);
      out[i] = s > 32767 ? 32767 : s < -32768 ? -32768 : s;
    }
    return out;
  }
  /** Float (±1) → WAV PCM 16 бит моно. */
  function wavEncode(x, fs) { return wavFromPcm16(toPcm16(x), fs); }
  /** PCM 16 бит (Int16Array) → WAV моно. */
  function wavFromPcm16(pcm, fs) {
    var n = pcm.length, buf = new ArrayBuffer(44 + 2 * n), v = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + 2 * n, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, fs, true); v.setUint32(28, fs * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, 2 * n, true);
    for (var i = 0; i < n; i++) v.setInt16(44 + 2 * i, pcm[i], true);
    return new Uint8Array(buf);
  }

  /** WAV PCM 16 бит (любое число каналов) → {fs, x: Float64Array (среднее каналов)}. Для тестов. */
  function wavDecode(bytes) {
    var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    function str(o) { return String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)); }
    if (str(0) !== 'RIFF' || str(8) !== 'WAVE') throw new Error('не WAV');
    var off = 12, fs = 0, ch = 0, bits = 0, fmt = 0;
    while (off + 8 <= bytes.length) {
      var id = str(off), sz = v.getUint32(off + 4, true);
      if (id === 'fmt ') { fmt = v.getUint16(off + 8, true); ch = v.getUint16(off + 10, true); fs = v.getUint32(off + 12, true); bits = v.getUint16(off + 22, true); }
      if (id === 'data') {
        if (fmt !== 1 || bits !== 16) throw new Error('WAV: нужен PCM 16 бит, здесь формат ' + fmt + ', ' + bits + ' бит');
        var n = Math.floor(sz / 2 / ch), x = new Float64Array(n);
        for (var i = 0; i < n; i++) {
          var s = 0;
          for (var c = 0; c < ch; c++) s += v.getInt16(off + 8 + 2 * (i * ch + c), true);
          x[i] = s / ch / 32768;
        }
        return { fs: fs, x: x };
      }
      off += 8 + sz + (sz & 1);
    }
    throw new Error('WAV: нет блока data');
  }

  // ---------------- ZIP без сжатия (store) ----------------
  var CRC = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    return new Uint8Array(Buffer.from(s, 'utf8'));
  }
  /** files: [{name (только латиница, цифры, _ . -), data: Uint8Array}] → Uint8Array zip. */
  function zip(files, date) {
    date = date || new Date();
    var dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    var dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    var parts = [], central = [], off = 0;
    files.forEach(function (f) {
      if (!/^[A-Za-z0-9_.\-]+$/.test(f.name)) throw new Error('ZIP: имя файла только латиницей: ' + f.name);
      var name = utf8(f.name), d = f.data, crc = crc32(d);
      var h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0, true); h.setUint16(8, 0, true);
      h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true); h.setUint32(14, crc, true);
      h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), name, d);
      var c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0, true);
      c.setUint16(10, 0, true); c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true);
      c.setUint32(20, d.length, true); c.setUint32(24, d.length, true); c.setUint16(28, name.length, true);
      c.setUint16(30, 0, true); c.setUint16(32, 0, true); c.setUint16(34, 0, true); c.setUint16(36, 0, true);
      c.setUint32(38, 0, true); c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), name);
      off += 30 + name.length + d.length;
    });
    var cdSize = central.reduce(function (s, a) { return s + a.length; }, 0);
    var e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
    var all = parts.concat(central, [new Uint8Array(e.buffer)]);
    var total = all.reduce(function (s, a) { return s + a.length; }, 0), out = new Uint8Array(total), p = 0;
    all.forEach(function (a) { out.set(a, p); p += a.length; });
    return out;
  }

  // ---------------- имена файлов ----------------
  var TR = { 'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e', 'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y',
    'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'h',
    'ц': 'c', 'ч': 'ch', 'ш': 'sh', 'щ': 'sch', 'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya' };
  /** Имя точки → латиница для имени файла (в JSON остаётся русское имя). «Т1» → «T1». */
  function latin(s) {
    var r = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i], lo = ch.toLowerCase(), t = TR[lo];
      if (t !== undefined) r += ch !== lo && t ? t[0].toUpperCase() + t.slice(1) : t;
      else if (/[A-Za-z0-9_\-]/.test(ch)) r += ch;
      else r += '_';
    }
    return r.replace(/_+/g, '_').replace(/^_|_$/g, '') || 'tochka';
  }
  var MODES = { background: { ru: 'фон', file: 'fon' }, fan_on: { ru: 'вентилятор вкл.', file: 'vent' } };
  function pointFileBase(p, taken) {
    var base = latin(p.name) + '_' + MODES[p.mode].file, name = base, k = 2;
    while (taken[name]) name = base + '_' + (k++);
    taken[name] = true;
    return name;
  }

  // ---------------- числа ----------------
  function r1(v) { return isFinite(v) ? Math.round(v * 10) / 10 : null; }
  function arr1(a) { return a.map(r1); }
  function plusK(a, K) { return a.map(function (v) { return isFinite(v) && K !== null ? r1(v + K) : null; }); }

  /**
   * Сеанс → объект JSON (см. ФОРМАТ_ФАЙЛОВ.md). points — как хранит приложение; wavNames — {id: имя файла}.
   */
  function sessionJson(s, points, wavNames, octNom, thirdNom) {
    return {
      format: FORMAT, version: FORMAT_VERSION,
      app: s.app, object: s.object || '', exported: s.exported,
      device: s.device,
      level_ref: 'дБFS = 10·lg(среднего квадрата отсчёта), отсчёт в долях полной шкалы ±1; синус полной шкалы = −3,01 дБFS. ' +
        'Уровень давления L = L_дБFS + K_dB, K_dB — поправка калибровки по шумомеру testo.',
      method: 'Уэлч: окно Ханна 2 с, перекрытие 50 %; полосы IEC 61260-1 (основание 10), уровень полосы = Σ СПМ·Δf, ' +
        'fн ≤ f < fв; коррекции A и C — аналитические выражения IEC 61672-1.',
      warning: 'АЧХ микрофона телефона неизвестна: ниже ~100 Гц уровни занижены. Калибровка по testo выправляет только общий уровень (дБА), не форму спектра.',
      calibration: s.calibration,
      octave_hz: octNom, third_hz: thirdNom,
      points: points.map(function (p) {
        var K = p.K_dB === undefined ? null : p.K_dB;
        return {
          id: p.id, name: p.name, mode: p.mode, mode_ru: MODES[p.mode].ru, comment: p.comment || '',
          start: p.start, duration_s: p.duration_s, fs: p.fs, wav: wavNames[p.id] || null,
          testo_dBA: p.testo_dBA === undefined ? null : p.testo_dBA,
          K_dB: K,
          dBFS: { LA: r1(p.r.LA), LC: r1(p.r.LC), LZ: r1(p.r.LZ), oct: arr1(p.r.oct), third: arr1(p.r.third) },
          dB: K === null ? null : { LA: r1(p.r.LA + K), LC: r1(p.r.LC + K), LZ: r1(p.r.LZ + K), oct: plusK(p.r.oct, K), third: plusK(p.r.third, K) },
          LA_1s_dBFS: arr1(p.r.LA_1s || []),
          peak_dBFS: r1(p.r.peak_dBFS), clip_samples: p.r.clip,
          interrupted: !!p.interrupted, mic: p.mic || null
        };
      })
    };
  }

  function num(v) { return v === null || v === undefined ? '' : String(v).replace('.', ','); }
  /** CSV для Excel (разделитель «;», десятичная запятая, UTF-8 с BOM). Уровни — дБ (с K), если K есть. */
  function sessionCsv(js) {
    var head = ['Точка', 'Режим', 'Начало', 'Длит., с', 'testo, дБА', 'K, дБ', 'LA', 'LC', 'LZ']
      .concat(js.octave_hz.map(function (f) { return 'окт ' + num(f); }))
      .concat(js.third_hz.map(function (f) { return '1/3 ' + num(f); }))
      .concat(['Шкала', 'WAV', 'Комментарий']);
    var rows = [head];
    js.points.forEach(function (p) {
      var L = p.dB || p.dBFS;
      rows.push([p.name.replace(/[;\r\n]/g, ' '), p.mode_ru, p.start, p.duration_s, num(p.testo_dBA), num(p.K_dB), num(L.LA), num(L.LC), num(L.LZ)]
        .concat(L.oct.map(num)).concat(L.third.map(num))
        .concat([p.dB ? 'дБ' : 'дБFS (без калибровки)', p.wav || '', (p.comment || '').replace(/[;\r\n]/g, ' ')]));
    });
    return '﻿' + rows.map(function (r) { return r.join(';'); }).join('\r\n') + '\r\n';
  }

  var api = { FORMAT: FORMAT, FORMAT_VERSION: FORMAT_VERSION, MODES: MODES, wavEncode: wavEncode, wavFromPcm16: wavFromPcm16, toPcm16: toPcm16, wavDecode: wavDecode,
    zip: zip, crc32: crc32, utf8: utf8, latin: latin, pointFileBase: pointFileBase, sessionJson: sessionJson, sessionCsv: sessionCsv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ShumFiles = api;
})(typeof self !== 'undefined' ? self : this);
