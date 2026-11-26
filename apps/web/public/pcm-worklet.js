/**
 * Captures microphone audio on the audio thread, resamples from the context
 * sample rate (usually 48 kHz) to 16 kHz mono, and emits 100 ms Int16 frames.
 *
 * Raw PCM is required: MediaRecorder gives compressed containers that cannot be
 * fed to a Whisper-style model, and resampling on the main thread causes jank.
 */
class PCMWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.carry = new Float32Array(0);
    this.frame = new Int16Array(1600);
    this.fill = 0;
    this.sumSq = 0;
    this.active = true;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'stop') this.active = false;
    };
  }

  emit(value) {
    if (!this.active) return;
    const clamped = value > 1 ? 1 : value < -1 ? -1 : value;
    this.frame[this.fill++] = Math.round(clamped * 32767);
    this.sumSq += clamped * clamped;
    if (this.fill === this.frame.length) {
      const pcm = this.frame;
      const rms = Math.sqrt(this.sumSq / pcm.length);
      this.port.postMessage({ pcm: pcm.buffer, rms }, [pcm.buffer]);
      this.frame = new Int16Array(1600);
      this.fill = 0;
      this.sumSq = 0;
    }
  }

  process(inputs) {
    if (!this.active) return true;
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;

    const buffer = new Float32Array(this.carry.length + channel.length);
    buffer.set(this.carry, 0);
    buffer.set(channel, this.carry.length);

    const ratio = this.ratio;
    const outCount = Math.floor(buffer.length / ratio);
    for (let i = 0; i < outCount; i++) {
      const from = Math.round(i * ratio);
      const to = Math.min(Math.round((i + 1) * ratio), buffer.length);
      let sum = 0;
      for (let j = from; j < to; j++) sum += buffer[j];
      this.emit(sum / Math.max(1, to - from));
    }

    this.carry = buffer.slice(Math.round(outCount * ratio));
    return true;
  }
}

registerProcessor('pcm-worklet', PCMWorklet);
