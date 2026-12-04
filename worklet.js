// Шумомер Промвент — съём отсчётов с микрофона. Отдаёт в основной поток блоки по 2048 отсчётов
// (среднее каналов, как в эталоне Python), без какой-либо обработки.
class ShumRec extends AudioWorkletProcessor {
  constructor() { super(); this.n = 2048; this.buf = new Float32Array(this.n); this.k = 0; }
  process(inputs) {
    const inp = inputs[0];
    if (inp && inp.length) {
      const ch = inp.length, len = inp[0].length;
      for (let i = 0; i < len; i++) {
        let s = 0;
        for (let c = 0; c < ch; c++) s += inp[c][i];
        this.buf[this.k++] = s / ch;
        if (this.k === this.n) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(this.n); this.k = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('shum-rec', ShumRec);
