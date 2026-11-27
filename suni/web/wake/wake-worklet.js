// SUNI wake word — the audio thread's part: cut the mic into 80 ms frames of
// 16 kHz int16-scale samples and hand them to the Worker over a MessagePort,
// so the page's main thread never touches the audio.
//
// The AudioContext normally runs at 16 kHz itself (the browser resamples the
// mic, exactly as the recorder that made the training takes did). Only if a
// browser refuses that rate does `ratio` > 1 make this decimate, by averaging.
class SuniWakeTap extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ratio = (options && options.processorOptions && options.processorOptions.ratio) || 1;
    this.buf = new Float32Array(1280);
    this.n = 0;
    this.acc = 0;
    this.accN = 0;
    this.pos = 0;
    this.out = null;
    this.port.onmessage = (e) => { if (e.data && e.data.port) this.out = e.data.port; };
  }

  push(v) {
    v *= 32767;
    this.buf[this.n++] = v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v);
    if (this.n === 1280) {
      if (this.out) this.out.postMessage(this.buf, [this.buf.buffer]);
      this.buf = new Float32Array(1280);
      this.n = 0;
    }
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.ratio === 1) {
      for (let i = 0; i < ch.length; i++) this.push(ch[i]);
    } else {
      for (let i = 0; i < ch.length; i++) {
        this.acc += ch[i]; this.accN++; this.pos += 1;
        if (this.pos >= this.ratio) { this.pos -= this.ratio; this.push(this.acc / this.accN); this.acc = 0; this.accN = 0; }
      }
    }
    return true;
  }
}
registerProcessor('suni-wake-tap', SuniWakeTap);
