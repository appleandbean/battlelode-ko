// 게임 소리(44100Hz 스테레오)를 휴대폰 소리 장치 주파수로 바꿔 내보낸다.
// 쌓인 소리가 너무 많으면(지연) 앞부분을 버리고, 모자라면 조금 모일 때까지 기다렸다 낸다.
class BlrAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 44100;                 // 1초(스테레오 프레임 단위)
    this.buf = new Float32Array(this.cap * 2);
    this.r = 0; this.n = 0; this.pos = 0;
    this.ratio = 44100 / sampleRate;
    this.waiting = true;
    this.port.onmessage = e => {
      const d = e.data;
      if (d === "clear") { this.n = 0; this.waiting = true; return; }
      const frames = d.length >> 1;
      for (let i = 0; i < frames; i++) {
        if (this.n >= this.cap) { this.r = (this.r + 1) % this.cap; this.n--; }
        const w = (this.r + this.n) % this.cap;
        this.buf[w * 2] = d[i * 2]; this.buf[w * 2 + 1] = d[i * 2 + 1];
        this.n++;
      }
      const max = 44100 * 0.16 | 0;   // 0.16초 넘게 밀리면 0.07초만 남긴다
      if (this.n > max) { const keep = 44100 * 0.07 | 0; this.r = (this.r + this.n - keep) % this.cap; this.n = keep; }
    };
  }
  process(_in, outs) {
    const L = outs[0][0], R = outs[0][1] || outs[0][0];
    if (this.waiting && this.n >= (44100 * 0.04 | 0)) this.waiting = false;
    for (let i = 0; i < L.length; i++) {
      if (this.waiting || this.n < 2) { L[i] = 0; R[i] = 0; this.waiting = true; continue; }
      const a = this.r, b = (this.r + 1) % this.cap, f = this.pos;
      L[i] = this.buf[a * 2] * (1 - f) + this.buf[b * 2] * f;
      R[i] = this.buf[a * 2 + 1] * (1 - f) + this.buf[b * 2 + 1] * f;
      this.pos += this.ratio;
      while (this.pos >= 1 && this.n > 1) { this.pos -= 1; this.r = (this.r + 1) % this.cap; this.n--; }
    }
    return true;
  }
}
registerProcessor("blr-audio", BlrAudio);
