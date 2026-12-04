/* Шумомер Промвент — расчётное ядро: БПФ, спектр Уэлча, октавы и 1/3-октавы, коррекции A и C.
 *
 * Один и тот же файл работает в Safari (window.ShumDSP) и в Node (require) — на нём же гоняются тесты
 * tests\test_dsp.js против эталона Python (1_РАБОТА\Шум_Бухгалтерия_ВР80-75\расчеты\спектры_wav.py).
 *
 * Шкала уровней — дБFS: 10·lg(среднего квадрата отсчёта), отсчёт в долях полной шкалы (±1).
 * Синус полной шкалы = −3,01 дБFS. В дБ давления переводит поправка калибровки K: L = L_дБFS + K.
 *
 * Источники:
 *  - Коррекции A и C — аналитические выражения IEC 61672-1 (ГОСТ 17187-2010 — его MOD-версия):
 *    полюса f1 = 20,598997, f2 = 107,65265, f3 = 737,86223, f4 = 12194,217 Гц, нормировка A1000 = −2,000 дБ,
 *    C1000 = −0,062 дБ. Сверка с таблицей 2 ГОСТ 17187-2010 (выписана в Промвент.Core\Data\
 *    acoustic_a_gost17187.json) — тест tests\test_dsp.js, допуск 0,05 дБ (таблица округлена до 0,1).
 *  - Полосы — IEC 61260-1, система с основанием 10: G = 10^(3/10), точная средняя частота
 *    fm = 1000·G^(x/b), границы fm·G^(±1/(2b)); b = 1 — октавы, b = 3 — 1/3-октавы. Номинальные
 *    подписи (31,5; 63; …) — ряд R10 тех же стандартов.
 *  - Спектр — метод Уэлча, как в эталоне Python: окно Ханна (симметричное, как numpy.hanning),
 *    перекрытие 50 %, СПМ = |X|²·2/(fs·Σw²), уровень полосы = Σ СПМ·Δf по бинам fн ≤ f < fв.
 */
(function (root) {
  'use strict';

  // ---------------- БПФ любой длины (смешанное основание, схема KissFFT) ----------------
  function factorize(n) {
    var f = [], p = 4, lim = Math.floor(Math.sqrt(n));
    do {
      while (n % p) {
        if (p === 4) p = 2; else if (p === 2) p = 3; else p += 2;
        if (p > lim) p = n;
      }
      n = n / p;
      f.push(p, n);
    } while (n > 1);
    return f;
  }

  function Plan(n) {
    if (!(n > 1) || n !== Math.floor(n)) throw new Error('БПФ: длина должна быть целым больше 1, дано ' + n);
    this.n = n;
    this.factors = factorize(n);
    this.twRe = new Float64Array(n);
    this.twIm = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      var ph = -2 * Math.PI * i / n;
      this.twRe[i] = Math.cos(ph);
      this.twIm[i] = Math.sin(ph);
    }
    var maxp = 0;
    for (var j = 0; j < this.factors.length; j += 2) maxp = Math.max(maxp, this.factors[j]);
    this.scRe = new Float64Array(maxp);
    this.scIm = new Float64Array(maxp);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this._x = null;
  }

  /** Прямое ДПФ вещественного x (длина n): X[k] = Σ x[j]·e^(−2πijk/n). Результат — this.re, this.im. */
  Plan.prototype.real = function (x) {
    if (x.length !== this.n) throw new Error('БПФ: длина входа ' + x.length + ' вместо ' + this.n);
    this._x = x;
    this._work(0, 0, 1, 0);
    this._x = null;
  };

  Plan.prototype._work = function (outOff, inOff, fstride, fi) {
    var p = this.factors[fi], m = this.factors[fi + 1];
    var oRe = this.re, oIm = this.im, j;
    if (m === 1) {
      var x = this._x;
      for (j = 0; j < p; j++) { oRe[outOff + j] = x[inOff + j * fstride]; oIm[outOff + j] = 0; }
    } else {
      for (j = 0; j < p; j++) this._work(outOff + j * m, inOff + j * fstride, fstride * p, fi + 2);
    }
    // бабочка основания p (общая, kf_bfly_generic)
    var n = this.n, twR = this.twRe, twI = this.twIm, sR = this.scRe, sI = this.scIm;
    for (var u = 0; u < m; u++) {
      var k = u, q1, q;
      for (q1 = 0; q1 < p; q1++) { sR[q1] = oRe[outOff + k]; sI[q1] = oIm[outOff + k]; k += m; }
      k = u;
      for (q1 = 0; q1 < p; q1++) {
        var tw = 0, aR = sR[0], aI = sI[0];
        for (q = 1; q < p; q++) {
          tw += fstride * k; if (tw >= n) tw -= n;
          var a = sR[q], b = sI[q], c = twR[tw], d = twI[tw];
          aR += a * c - b * d;
          aI += a * d + b * c;
        }
        oRe[outOff + k] = aR; oIm[outOff + k] = aI;
        k += m;
      }
    }
  };

  var plans = {};
  function plan(n) { return plans[n] || (plans[n] = new Plan(n)); }

  /** Окно Ханна, симметричное (как numpy.hanning): w[i] = 0,5 − 0,5·cos(2πi/(N−1)). */
  function hann(N) {
    var w = new Float64Array(N);
    for (var i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    return w;
  }
  var hanns = {};
  function hannCached(N) {
    if (!hanns[N]) { var w = hann(N), U = 0; for (var i = 0; i < N; i++) U += w[i] * w[i]; hanns[N] = { w: w, U: U }; }
    return hanns[N];
  }

  /**
   * Односторонняя СПМ по Уэлчу, ед. FS²/Гц. x — отсчёты (±1), N — длина окна, hop — шаг.
   * pyCompat = true — кадры как в эталоне Python: range(0, len−N, hop) (последний ровный кадр не берётся);
   * иначе берутся все кадры, целиком влезающие в запись.
   * → {P: Float64Array(N/2+1), df, fs, frames}
   */
  function welch(x, fs, N, hop, pyCompat) {
    if (x.length < N + (pyCompat ? 1 : 0)) throw new Error('Уэлч: запись короче окна (' + x.length + ' < ' + N + ')');
    var pl = plan(N), hw = hannCached(N), w = hw.w;
    var nb = Math.floor(N / 2) + 1, P = new Float64Array(nb), buf = new Float64Array(N), frames = 0, i, j;
    var stop = pyCompat ? x.length - N : x.length - N + 1;
    for (i = 0; i < stop; i += hop) {
      for (j = 0; j < N; j++) buf[j] = x[i + j] * w[j];
      pl.real(buf);
      for (j = 0; j < nb; j++) P[j] += pl.re[j] * pl.re[j] + pl.im[j] * pl.im[j];
      frames++;
    }
    var s = 2 / (frames * fs * hw.U);       // как в эталоне: ×2 на всех бинах (DC в полосы не входит)
    for (j = 0; j < nb; j++) P[j] *= s;
    return { P: P, df: fs / N, fs: fs, frames: frames };
  }

  // ---------------- Коррекции A и C (IEC 61672-1, аналитические выражения) ----------------
  var F1 = 20.598997, F2 = 107.65265, F3 = 737.86223, F4 = 12194.217, A1000 = -2.000, C1000 = -0.062;
  /** Коррекция A, дБ. */
  function aWeight(f) {
    var f2 = f * f;
    var r = (F4 * F4 * f2 * f2) / ((f2 + F1 * F1) * Math.sqrt((f2 + F2 * F2) * (f2 + F3 * F3)) * (f2 + F4 * F4));
    return 20 * Math.log10(r) - A1000;
  }
  /** Коррекция C, дБ. */
  function cWeight(f) {
    var f2 = f * f;
    var r = (F4 * F4 * f2) / ((f2 + F1 * F1) * (f2 + F4 * F4));
    return 20 * Math.log10(r) - C1000;
  }

  // ---------------- Полосы (IEC 61260-1, основание 10) ----------------
  var G = Math.pow(10, 0.3);
  var OCT_NOM = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000];
  var OCT_X = [-5, -4, -3, -2, -1, 0, 1, 2, 3];
  var THIRD_NOM = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000,
    1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000];
  function bandsOf(nom, xs, b) {
    return nom.map(function (fn, i) {
      var fm = 1000 * Math.pow(G, xs[i] / b);
      return { nom: fn, fm: fm, lo: fm * Math.pow(G, -1 / (2 * b)), hi: fm * Math.pow(G, 1 / (2 * b)) };
    });
  }
  var OCTAVES = bandsOf(OCT_NOM, OCT_X, 1);
  var THIRDS = bandsOf(THIRD_NOM, THIRD_NOM.map(function (_, i) { return i - 16; }), 3);

  function lg(e) { return e > 0 ? 10 * Math.log10(e) : -Infinity; }

  /** Уровни полос, дБFS: Σ СПМ·Δf по бинам lo ≤ f < hi. */
  function bandLevels(spec, bands) {
    var P = spec.P, df = spec.df;
    return bands.map(function (b) {
      var k0 = Math.ceil(b.lo / df - 1e-9), k1 = Math.ceil(b.hi / df - 1e-9) - 1, e = 0;
      if (k0 < 1) k0 = 1;
      if (k1 > P.length - 1) k1 = P.length - 1;
      for (var k = k0; k <= k1; k++) e += P[k];
      return lg(e * df);
    });
  }

  var wCache = {};
  function weightTable(kind, n, df) {
    var key = kind + n + '_' + df;
    if (!wCache[key]) {
      var t = new Float64Array(n), fn = kind === 'A' ? aWeight : cWeight;
      for (var k = 1; k < n; k++) t[k] = Math.pow(10, fn(k * df) / 10);
      wCache[key] = t;
    }
    return wCache[key];
  }

  /** Полные уровни, дБFS: LA, LC — все бины кроме DC (как эталон Python); LZ — 10 Гц…20 кГц (диапазон Z, IEC 61672-1). */
  function totals(spec) {
    var P = spec.P, n = P.length, df = spec.df;
    var wa = weightTable('A', n, df), wc = weightTable('C', n, df), ea = 0, ec = 0, ez = 0;
    for (var k = 1; k < n; k++) { ea += P[k] * wa[k]; ec += P[k] * wc[k]; var f = k * df; if (f >= 10 && f <= 20000) ez += P[k]; }
    return { LA: lg(ea * df), LC: lg(ec * df), LZ: lg(ez * df) };
  }

  /** Полный разбор отрезка записи: спектр Уэлча (окно 2 с, 50 %) → уровни. */
  function analyze(x, fs, opts) {
    opts = opts || {};
    var N = opts.N || 2 * fs, hop = opts.hop || N / 2;
    var spec = welch(x, fs, N, hop, !!opts.pyCompat);
    var t = totals(spec);
    var peak = 0, clip = 0;
    for (var i = 0; i < x.length; i++) { var a = Math.abs(x[i]); if (a > peak) peak = a; if (a >= 0.999) clip++; }
    return {
      LA: t.LA, LC: t.LC, LZ: t.LZ,
      oct: bandLevels(spec, OCTAVES), third: bandLevels(spec, THIRDS),
      frames: spec.frames, df: spec.df, peak_dBFS: peak > 0 ? 20 * Math.log10(peak) : -Infinity, clip: clip,
      spec: spec
    };
  }

  /** LA по секундам (каждая секунда — один кадр Ханна длиной fs; для оценки ровности шума). */
  function laPerSecond(x, fs) {
    var out = [], N = fs;
    for (var i = 0; i + N <= x.length; i += N) {
      var s = welch(x.subarray ? x.subarray(i, i + N) : x.slice(i, i + N), fs, N, N, false);
      out.push(totals(s).LA);
    }
    return out;
  }

  // ---------------- Анализатор в реальном времени ----------------
  /**
   * Скользящий спектр: окно N отсчётов, кадр каждые hop отсчётов, усреднение СПМ:
   *  'S'   — экспоненциальное, τ = 1 с (временная характеристика S шумомера, IEC 61672-1);
   *  'LEQ' — энергетическое среднее с момента сброса.
   */
  function Live(fs, N, hop) {
    this.fs = fs; this.N = N; this.hop = hop;
    this.buf = new Float64Array(N); this.fill = 0; this.since = 0;
    this.frameBuf = new Float64Array(N);
    this.nb = Math.floor(N / 2) + 1;
    this.Pexp = new Float64Array(this.nb); this.Psum = new Float64Array(this.nb);
    this.nexp = 0; this.nsum = 0;
    this.tau = 1.0;
    this.peak = 0;
    this.frames = 0;
  }
  Live.prototype.reset = function () { this.Psum.fill(0); this.nsum = 0; this.peak = 0; };
  Live.prototype.push = function (block) {
    var N = this.N, buf = this.buf, done = false;
    for (var i = 0; i < block.length; i++) {
      var a = Math.abs(block[i]); if (a > this.peak) this.peak = a;
    }
    var off = 0;
    while (off < block.length) {
      var take = Math.min(block.length - off, N - this.fill);
      if (take <= 0) { // буфер полон — сдвиг
        buf.copyWithin(0, this.hop); this.fill = N - this.hop; continue;
      }
      for (var j = 0; j < take; j++) buf[this.fill + j] = block[off + j];
      this.fill += take; this.since += take; off += take;
      if (this.fill === N && this.since >= this.hop) { this._frame(); this.since = 0; done = true; }
    }
    return done;
  };
  Live.prototype._frame = function () {
    var N = this.N, hw = hannCached(N), w = hw.w, fb = this.frameBuf, pl = plan(N);
    for (var j = 0; j < N; j++) fb[j] = this.buf[j] * w[j];
    pl.real(fb);
    var s = 2 / (this.fs * hw.U), nb = this.nb;
    var alpha = this.nexp === 0 ? 1 : 1 - Math.exp(-this.hop / (this.fs * this.tau));
    for (j = 0; j < nb; j++) {
      var p = (pl.re[j] * pl.re[j] + pl.im[j] * pl.im[j]) * s;
      this.Pexp[j] += alpha * (p - this.Pexp[j]);
      this.Psum[j] += p;
    }
    this.nexp++; this.nsum++; this.frames++;
  };
  /** Текущий спектр: mode 'S' или 'LEQ' → {P, df, fs}. */
  Live.prototype.spectrum = function (mode) {
    if (mode === 'LEQ') {
      var P = new Float64Array(this.nb), n = Math.max(this.nsum, 1);
      for (var j = 0; j < this.nb; j++) P[j] = this.Psum[j] / n;
      return { P: P, df: this.fs / this.N, fs: this.fs, frames: this.nsum };
    }
    return { P: this.Pexp, df: this.fs / this.N, fs: this.fs, frames: this.nexp };
  };

  var api = {
    Plan: Plan, plan: plan, hann: hann, welch: welch,
    aWeight: aWeight, cWeight: cWeight,
    OCTAVES: OCTAVES, THIRDS: THIRDS, bandLevels: bandLevels, totals: totals,
    analyze: analyze, laPerSecond: laPerSecond, Live: Live, lg: lg
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ShumDSP = api;
})(typeof self !== 'undefined' ? self : this);
