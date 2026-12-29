// Live call audio for the web app: streams the microphone to the paired Android
// phone over the server WebSocket relay and plays the phone's call audio back.
// The AudioContext is created synchronously inside the user's tap so iOS Safari
// and WKWebView never leave it suspended; status is only reported as live when
// audio frames actually flow in both directions.

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 320; // 20 ms at 16 kHz mono PCM16

import { isSealedFrame, openFrame, sealFrame } from './e2e';

export interface ExternalAudioChannel {
  send(bytes: Uint8Array): void;
  onFrame(handler: (bytes: Uint8Array) => void): () => void;
}

export interface CallAudioOptions {
  deviceId: string | null;
  token: string;
  e2eKey?: CryptoKey | null;
  external?: ExternalAudioChannel;
  onStatus: (label: string, live: boolean) => void;
}

type AudioContextWithSink = AudioContext & { setSinkId?: (id: string) => Promise<void> };

export class CallAudio {
  private readonly deviceId: string | null;
  private readonly token: string;
  private readonly e2eKey: CryptoKey | null;
  private readonly external: ExternalAudioChannel | null;
  private detachExternal: (() => void) | null = null;
  private readonly onStatus: (label: string, live: boolean) => void;
  private sendChain: Promise<void> = Promise.resolve();
  private incomingChain: Promise<void> = Promise.resolve();
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private socket: WebSocket | null = null;
  private retryTimer: number | null = null;
  private statusTimer: number | null = null;
  private stopped = false;
  private nextPlayTime = 0;
  private pending: number[] = [];
  private outputLabel = 'Server';
  private remoteJoined = false;
  private micBlocked = false;
  private framesOut = 0;
  private lastInAt = 0;
  private lastOutAt = 0;
  private lastStatus = '';
  private onVisibility = () => {
    if (!this.stopped && document.visibilityState === 'visible') {
      this.context?.resume().catch(() => undefined);
      this.emitStatus();
    }
  };

  constructor(options: CallAudioOptions) {
    this.deviceId = options.deviceId;
    this.token = options.token;
    this.e2eKey = options.e2eKey ?? null;
    this.external = options.external ?? null;
    this.onStatus = options.onStatus;
  }

  async start() {
    this.stopped = false;
    // Must run synchronously in the tap/click for iOS audio unlock.
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctor) {
      try {
        this.context = new Ctor();
        const nav = navigator as Navigator & { audioSession?: { type?: string } };
        if (nav.audioSession) nav.audioSession.type = 'play-and-record';
        void this.context.resume().catch(() => undefined);
      } catch {
        this.context = null;
      }
    }
    document.addEventListener('visibilitychange', this.onVisibility);
    this.onStatus('Connecting audio…', false);

    this.stream = await this.openMicrophone();
    if (this.stopped) {
      this.stop();
      return;
    }
    await this.setupOutput();
    this.attachMicrophone();
    if (this.micBlocked) {
      this.onStatus('Microphone blocked — receiving only', false);
    } else {
      this.context?.resume().catch(() => undefined);
    }
    if (this.external) {
      // No internet needed: the iPhone app bridges these frames over Bluetooth LE.
      this.remoteJoined = true;
      this.detachExternal = this.external.onFrame((bytes) => this.handleIncomingBytes(bytes));
      this.context?.resume().catch(() => undefined);
    } else {
      this.connect();
    }
    this.statusTimer = window.setInterval(() => this.emitStatus(), 1000);
  }

  /**
   * The iPhone app activates its AVAudioSession asynchronously after the page asks
   * for it, so a first getUserMedia can fail while the session is still switching
   * from playback to play-and-record. Retry briefly before reporting the mic blocked.
   */
  private async openMicrophone(): Promise<MediaStream | null> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.micBlocked = true;
      return null;
    }
    const constraints = {
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    };
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (this.stopped) return null;
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch {
        if (attempt < 3) {
          await new Promise((resolve) => window.setTimeout(resolve, 250 + attempt * 300));
        }
      }
    }
    this.micBlocked = true;
    return null;
  }

  setMuted(muted: boolean) {
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) track.enabled = !muted;
    }
  }

  stop() {
    this.stopped = true;
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    if (this.statusTimer !== null) window.clearInterval(this.statusTimer);
    this.retryTimer = null;
    this.statusTimer = null;
    this.remoteJoined = false;
    this.detachExternal?.();
    this.detachExternal = null;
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

  private async setupOutput() {
    const context = this.context as AudioContextWithSink | null;
    if (!context) return;
    this.outputLabel = 'Server';
    try {
      const devices = await navigator.mediaDevices?.enumerateDevices?.();
      const outputs = (devices || []).filter((device) => device.kind === 'audiooutput');
      const bluetooth = outputs.find((device) =>
        /bluetooth|airpods|headset|buds|beats|jabra|headphone/i.test(device.label || ''),
      );
      const sinkTarget = bluetooth || outputs[0];
      if (bluetooth) this.outputLabel = 'Bluetooth';
      if (bluetooth && sinkTarget && typeof context.setSinkId === 'function') {
        await context.setSinkId(sinkTarget.deviceId).catch(() => {
          this.outputLabel = 'Server';
        });
      }
    } catch {
      /* keep the default output */
    }
  }

  private attachMicrophone() {
    const context = this.context;
    if (!context || !this.stream || !context.createMediaStreamSource) return;
    const source = context.createMediaStreamSource(this.stream);
    const processor = context.createScriptProcessor(2048, 1, 1);
    const inputRate = context.sampleRate;
    processor.onaudioprocess = (event) => {
      if (this.stopped || this.micBlocked) return;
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
        this.queueFrame(bytes);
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

  private send(bytes: Uint8Array): boolean {
    if (this.external) {
      try {
        this.external.send(bytes);
        return true;
      } catch {
        return false;
      }
    }
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  /** Seals each PCM frame with the shared E2E key (when present) and sends it in order. */
  private queueFrame(bytes: Uint8Array) {
    const key = this.e2eKey;
    this.sendChain = this.sendChain
      .then(async () => {
        if (this.stopped) return;
        let payload: Uint8Array = bytes;
        if (key) {
          try {
            payload = await sealFrame(key, bytes);
          } catch {
            return;
          }
        }
        if (this.send(payload)) {
          this.framesOut += 1;
          this.lastOutAt = Date.now();
        }
      })
      .catch(() => undefined);
  }

  private handleIncomingBytes(bytes: Uint8Array) {
    this.lastInAt = Date.now();
    const key = this.e2eKey;
    if (!key || !isSealedFrame(bytes)) {
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      this.play(copy.buffer as ArrayBuffer);
      return;
    }
    this.incomingChain = this.incomingChain
      .then(async () => {
        if (this.stopped) return;
        const plain = await openFrame(key, bytes);
        if (!plain || !plain.length) return;
        const copy = new Uint8Array(plain.length);
        copy.set(plain);
        this.play(copy.buffer as ArrayBuffer);
      })
      .catch(() => undefined);
  }

  private emitStatus() {
    if (this.stopped) return;
    const now = Date.now();
    const socketOpen = this.external ? true : this.socket?.readyState === WebSocket.OPEN;
    const micLive = !this.micBlocked && now - this.lastOutAt < 4000;
    const remoteLive = now - this.lastInAt < 4000;
    let label: string;
    let live = false;
    if (!socketOpen) {
      label = 'Reconnecting audio…';
    } else if (remoteLive) {
      label = this.external
        ? 'Live · Bluetooth LE'
        : this.outputLabel === 'Bluetooth'
          ? 'Live · Bluetooth'
          : 'Live · Server';
      live = true;
    } else if (this.remoteJoined && micLive) {
      label = 'Connected · waiting for phone audio';
    } else if (!this.micBlocked && !micLive) {
      label = 'Microphone not sending — tap Reconnect';
    } else {
      label = 'Waiting for the phone…';
    }
    if (label !== this.lastStatus) {
      this.lastStatus = label;
      this.onStatus(label, live);
    }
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
      this.emitStatus();
    };
    socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.handleIncomingBytes(new Uint8Array(event.data));
        return;
      }
      if (typeof event.data === 'string') {
        try {
          const message = JSON.parse(event.data) as { type?: string; role?: string; peers?: string[] };
          if (message.type === 'peer' && message.role === 'phone') {
            this.remoteJoined = true;
          } else if (message.type === 'ready') {
            this.remoteJoined = Boolean(message.peers?.includes('phone'));
          } else if (message.type === 'peer-left' && message.role === 'phone') {
            this.remoteJoined = false;
          }
          this.emitStatus();
        } catch {
          /* ignore */
        }
      }
    };
    socket.onclose = () => {
      if (this.stopped) return;
      this.emitStatus();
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
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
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
