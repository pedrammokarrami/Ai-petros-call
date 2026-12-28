// Live call audio for the web app: streams the microphone to the paired Android
// phone over the server WebSocket relay and plays the phone's call audio back.
// Output prefers a connected Bluetooth/headset device when the browser allows it,
// falling back to the device speaker, and the relay reconnects on its own.

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 320; // 20 ms at 16 kHz mono PCM16

export interface CallAudioOptions {
  deviceId: string | null;
  token: string;
  onStatus: (label: string, live: boolean) => void;
}

export class CallAudio {
  private readonly deviceId: string | null;
  private readonly token: string;
  private readonly onStatus: (label: string, live: boolean) => void;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private socket: WebSocket | null = null;
  private retryTimer: number | null = null;
  private stopped = false;
  private nextPlayTime = 0;
  private pending: number[] = [];
  private outputLabel = 'Speaker';
  private remoteJoined = false;

  constructor(options: CallAudioOptions) {
    this.deviceId = options.deviceId;
    this.token = options.token;
    this.onStatus = options.onStatus;
  }

  async start() {
    this.stopped = false;
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      }
    } catch {
      this.stream = null;
    }
    if (this.stopped) {
      this.stop();
      return;
    }
    await this.setupContext();
    this.connect();
  }

  setMuted(muted: boolean) {
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) track.enabled = !muted;
    }
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.remoteJoined = false;
    try {
      this.socket?.close();
    } catch {
      /* ignore */
    }
    this.socket = null;
    try {
      this.processor?.disconnect();
      this.source?.disconnect();
    } catch {
      /* ignore */
    }
    this.processor = null;
    this.source = null;
    for (const track of this.stream?.getTracks() || []) track.stop();
    this.stream = null;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') context.close().catch(() => undefined);
  }

  private async setupContext() {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const context = new Ctor();
    this.context = context;

    // Pick the output path: Bluetooth/headset when present and selectable, else speaker.
    try {
      const devices = await navigator.mediaDevices?.enumerateDevices?.();
      const outputs = (devices || []).filter((device) => device.kind === 'audiooutput');
      const bluetooth = outputs.find((device) =>
        /bluetooth|airpods|headset|buds|beats|jabra|headphone/i.test(device.label || ''),
      );
      const sinkTarget = bluetooth || outputs[0];
      if (bluetooth) this.outputLabel = 'Bluetooth';
      const sinkable = context as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (bluetooth && sinkTarget && typeof sinkable.setSinkId === 'function') {
        await sinkable.setSinkId(sinkTarget.deviceId);
      }
    } catch {
      /* keep the default output */
    }

    if (this.stream && context.createMediaStreamSource) {
      const source = context.createMediaStreamSource(this.stream);
      const processor = context.createScriptProcessor(2048, 1, 1);
      const inputRate = context.sampleRate;
      processor.onaudioprocess = (event) => {
        if (this.stopped) return;
        const input = event.inputBuffer.getChannelData(0);
        const ratio = inputRate / SAMPLE_RATE;
        const outLength = Math.floor(input.length / ratio);
        for (let i = 0; i < outLength; i += 1) {
          const start = Math.floor(i * ratio);
          const end = Math.max(start + 1, Math.min(input.length, Math.floor((i + 1) * ratio)));
          let sum = 0;
          for (let j = start; j < end; j += 1) sum += input[j];
          const value = Math.max(-1, Math.min(1, sum / (end - start)));
          this.pending.push(value < 0 ? value * 0x8000 : value * 0x7fff);
        }
        while (this.pending.length >= FRAME_SAMPLES) {
          const frame = this.pending.splice(0, FRAME_SAMPLES);
          const bytes = new Uint8Array(FRAME_SAMPLES * 2);
          for (let i = 0; i < FRAME_SAMPLES; i += 1) {
            const value = frame[i] | 0;
            bytes[i * 2] = value & 0xff;
            bytes[i * 2 + 1] = (value >> 8) & 0xff;
          }
          this.send(bytes);
        }
      };
      const silence = context.createGain();
      silence.gain.value = 0;
      source.connect(processor);
      processor.connect(silence);
      silence.connect(context.destination);
      this.source = source;
      this.processor = processor;
    }
    try {
      await context.resume();
    } catch {
      /* resume happens on the next gesture */
    }
  }

  private send(bytes: Uint8Array) {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(bytes);
    } catch {
      /* reconnects on close */
    }
  }

  private statusLabel(live: boolean) {
    const base = this.outputLabel === 'Bluetooth' ? 'Bluetooth' : 'Server';
    if (live) return `Live · ${base}`;
    return this.outputLabel === 'Bluetooth' ? 'Reconnecting · Bluetooth' : 'Reconnecting audio…';
  }

  private connect() {
    if (this.stopped) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const base = window.location.pathname.replace(/[^/]*$/, '');
    const params = new URLSearchParams();
    if (this.deviceId) params.set('deviceId', this.deviceId);
    params.set('role', 'web');
    if (this.token) params.set('token', this.token);
    let socket: WebSocket;
    try {
      socket = new WebSocket(`${protocol}//${window.location.host}${base}api/audio?${params.toString()}`);
    } catch {
      this.scheduleRetry();
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => {
      if (this.stopped) return;
      this.onStatus(this.statusLabel(true), true);
    };
    socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.play(event.data);
        return;
      }
      if (typeof event.data === 'string') {
        try {
          const message = JSON.parse(event.data) as { type?: string; role?: string; peers?: string[] };
          if (message.type === 'peer' && message.role === 'phone') {
            this.remoteJoined = true;
            this.onStatus(this.statusLabel(true), true);
          } else if (message.type === 'ready') {
            this.remoteJoined = Boolean(message.peers?.includes('phone'));
            this.onStatus(this.statusLabel(this.remoteJoined), this.remoteJoined);
          } else if (message.type === 'peer-left' && message.role === 'phone') {
            this.remoteJoined = false;
            this.onStatus('Waiting for the phone…', false);
          }
        } catch {
          /* ignore */
        }
      }
    };
    socket.onclose = () => {
      if (this.stopped) return;
      this.onStatus(this.statusLabel(false), false);
      this.scheduleRetry();
    };
    socket.onerror = () => {
      try {
        socket.close();
      } catch {
        /* ignore */
      }
    };
  }

  private scheduleRetry() {
    if (this.stopped || this.retryTimer !== null) return;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, 1500);
  }

  private play(buffer: ArrayBuffer) {
    const context = this.context;
    if (!context || this.stopped) return;
    const samples = new Int16Array(buffer);
    if (!samples.length) return;
    try {
      const audioBuffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
      const channel = audioBuffer.getChannelData(0);
      for (let i = 0; i < samples.length; i += 1) channel[i] = samples[i] / 0x8000;
      const player = context.createBufferSource();
      player.buffer = audioBuffer;
      player.connect(context.destination);
      const now = context.currentTime;
      if (this.nextPlayTime < now + 0.04) this.nextPlayTime = now + 0.12;
      player.start(this.nextPlayTime);
      this.nextPlayTime += samples.length / SAMPLE_RATE;
    } catch {
      /* drop this frame */
    }
  }
}
