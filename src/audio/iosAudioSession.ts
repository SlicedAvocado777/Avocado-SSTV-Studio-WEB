/**
 * iOS / iPadOS WebKit Audio Session & Hardware Silent-Switch Bypass Controller.
 *
 * Why this exists:
 * On iOS (Safari, Chrome, and Firefox — all built on WebKit/WKWebView), standalone
 * Web Audio (`AudioContext`) defaults to `AVAudioSessionCategoryAmbient`. Whenever the
 * iPhone's physical Ring/Silent switch (or Action Button Silent Mode) is enabled, iOS
 * mutes Web Audio output completely even while `AudioContext.state === 'running'` and
 * `AudioContext.currentTime` advances normally. Opening the microphone via `getUserMedia`
 * shifts iOS into `PlayAndRecord`, which is why audio suddenly became audible only after
 * activating the Decoder microphone.
 *
 * Dual-layer strategy for 100% reliability across iOS 15–18+ Safari & WKWebView:
 * 1. Modern W3C / WebKit `navigator.audioSession.type`:
 *    - `'playback'` during TX / speaker monitor playback (bypasses hardware Silent Switch)
 *    - `'play-and-record'` during microphone capture (prevents blocking `getUserMedia`)
 *    - `'auto'` when idle (cleanly releases VoIP earpiece routing & media session)
 * 2. Unmuted looping silent PCM `<audio>` keepalive (iOS/iPadOS only, active strictly
 *    during TX / monitor playback):
 *    - Forces AVFoundation in WKWebView (Chrome/Firefox iOS) & older iOS builds to promote
 *      the tab's `AVAudioSession` into `Playback` category synchronously inside the user tap.
 *    - Paused immediately when playback stops, mic starts, or the page hides so no stale
 *      Lock Screen media controls remain.
 */

export type WebAudioSessionType =
  | 'auto'
  | 'playback'
  | 'transient'
  | 'transient-solo'
  | 'ambient'
  | 'play-and-record';

export interface NavigatorAudioSessionLike {
  type: WebAudioSessionType;
}

export interface SilentAudioElementLike {
  src: string;
  loop: boolean;
  muted: boolean;
  volume: number;
  preload: string;
  playsInline?: boolean;
  disableRemotePlayback?: boolean;
  currentTime: number;
  paused: boolean;
  setAttribute?(name: string, value: string): void;
  play(): Promise<void> | void;
  pause(): void;
}

export interface IosAudioSessionEnv {
  readonly isIos: boolean;
  readonly audioSession: NavigatorAudioSessionLike | null;
  readonly createAudioElement: (() => SilentAudioElementLike) | null;
}

const SILENT_WAV_SAMPLE_RATE = 8000;
const SILENT_WAV_DURATION_SAMPLES = 4000; // 0.5 s of exact digital silence (0x80 for 8-bit unsigned PCM)

let cachedSilentWavDataUri: string | null = null;

/**
 * Generates a spec-compliant 8-bit mono unsigned PCM RIFF/WAVE buffer containing
 * exact digital silence (`0x80` = 0.0 amplitude, zero DC offset, zero clicks).
 */
export function buildSilentWavBytes(): Uint8Array {
  const dataSize = SILENT_WAV_DURATION_SAMPLES;
  const totalSize = 44 + dataSize;
  const bytes = new Uint8Array(totalSize);
  const view = new DataView(bytes.buffer);

  // "RIFF" chunk descriptor
  bytes[0] = 0x52; // R
  bytes[1] = 0x49; // I
  bytes[2] = 0x46; // F
  bytes[3] = 0x46; // F
  view.setUint32(4, totalSize - 8, true);
  bytes[8] = 0x57; // W
  bytes[9] = 0x41; // A
  bytes[10] = 0x56; // V
  bytes[11] = 0x45; // E

  // "fmt " sub-chunk (PCM, 1 channel, 8000 Hz, 8 bits/sample)
  bytes[12] = 0x66; // f
  bytes[13] = 0x6d; // m
  bytes[14] = 0x74; // t
  bytes[15] = 0x20; // ' '
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true); // NumChannels = 1 (mono)
  view.setUint32(24, SILENT_WAV_SAMPLE_RATE, true); // SampleRate
  view.setUint32(28, SILENT_WAV_SAMPLE_RATE, true); // ByteRate = SampleRate * 1 * 1
  view.setUint16(32, 1, true); // BlockAlign = 1
  view.setUint16(34, 8, true); // BitsPerSample = 8

  // "data" sub-chunk
  bytes[36] = 0x64; // d
  bytes[37] = 0x61; // a
  bytes[38] = 0x74; // t
  bytes[39] = 0x61; // a
  view.setUint32(40, dataSize, true);

  // 8-bit unsigned PCM zero level is 0x80 (128)
  bytes.fill(0x80, 44);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunkSize = 0x2000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }
  // Node.js fallback for Vitest
  const bufCtor = (globalThis as unknown as { Buffer?: { from(u: Uint8Array): { toString(enc: string): string } } }).Buffer;
  return bufCtor ? bufCtor.from(bytes).toString('base64') : '';
}

export function getSilentWavDataUri(): string {
  if (!cachedSilentWavDataUri) {
    cachedSilentWavDataUri = `data:audio/wav;base64,${bytesToBase64(buildSilentWavBytes())}`;
  }
  return cachedSilentWavDataUri;
}

/**
 * Detects iOS / iPadOS devices (including iPadOS desktop-class Safari reporting MacIntel).
 */
export function isIosUserAgent(
  userAgent: string,
  platform = '',
  maxTouchPoints = 0,
): boolean {
  if (/iPad|iPhone|iPod/i.test(userAgent)) {
    return true;
  }
  if (platform === 'MacIntel' && maxTouchPoints > 1) {
    return true;
  }
  return false;
}

function detectBrowserEnv(): IosAudioSessionEnv {
  if (typeof navigator === 'undefined') {
    return { isIos: false, audioSession: null, createAudioElement: null };
  }
  const nav = navigator as Navigator & { audioSession?: NavigatorAudioSessionLike };
  const isIos = isIosUserAgent(
    navigator.userAgent ?? '',
    navigator.platform ?? '',
    navigator.maxTouchPoints ?? 0,
  );
  const audioSession =
    nav.audioSession && typeof nav.audioSession === 'object' ? nav.audioSession : null;
  const createAudioElement =
    typeof document !== 'undefined' && typeof document.createElement === 'function'
      ? () => document.createElement('audio') as unknown as SilentAudioElementLike
      : null;

  return { isIos, audioSession, createAudioElement };
}

export class IosAudioSessionController {
  private readonly env: IosAudioSessionEnv;
  private silentAudio: SilentAudioElementLike | null = null;
  private keepaliveActive = false;
  private micSessionActive = false;

  constructor(env?: IosAudioSessionEnv) {
    this.env = env ?? detectBrowserEnv();
  }

  /**
   * Synchronously prepares iOS/iPadOS audio routing for speaker playback (must be called
   * inside the user click/tap handler before any `await`).
   */
  beginPlaybackSync(): void {
    if (!this.micSessionActive) {
      this.setSessionType('playback');
    }
    if (!this.env.isIos || this.micSessionActive) return;

    const audio = this.ensureSilentAudioElement();
    if (!audio) return;
    if (this.keepaliveActive && !audio.paused) return;

    this.keepaliveActive = true;
    try {
      audio.muted = false;
      const result = audio.play();
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch(() => {
          // Autoplay rejection outside user gesture is benign; next tap retries cleanly.
        });
      }
    } catch {
      // Ignore synchronous playback errors on restricted environments
    }
  }

  /**
   * Releases the playback keepalive once TX / speaker monitoring stops.
   */
  endPlayback(): void {
    this.pauseKeepalive();
    if (!this.micSessionActive) {
      this.setSessionType('auto');
    }
  }

  /**
   * Switches iOS audio session to `'play-and-record'` BEFORE calling `getUserMedia`
   * so microphone input is never blocked by a prior `'playback'` lock.
   */
  beginMicCapture(): void {
    this.micSessionActive = true;
    this.pauseKeepalive();
    this.setSessionType('play-and-record');
  }

  /**
   * Re-asserts `'play-and-record'` after `getUserMedia` resolves so WebKit keeps the
   * input/output audio routing matrix active.
   */
  confirmMicCaptureActive(): void {
    if (!this.micSessionActive) return;
    this.setSessionType('play-and-record');
  }

  /**
   * Releases `'play-and-record'` once microphone tracks are stopped so iOS exits VoIP
   * earpiece routing and restores full bottom/stereo speaker volume for future playback.
   */
  endMicCapture(playbackStillActive: boolean): void {
    this.micSessionActive = false;
    if (playbackStillActive) {
      this.setSessionType('playback');
    } else {
      this.setSessionType('auto');
    }
  }

  isKeepaliveActive(): boolean {
    return this.keepaliveActive;
  }

  dispose(): void {
    this.micSessionActive = false;
    this.pauseKeepalive();
    this.setSessionType('auto');
    if (this.silentAudio) {
      try {
        this.silentAudio.src = '';
      } catch {
        // Ignore cleanup errors
      }
      this.silentAudio = null;
    }
  }

  private setSessionType(type: WebAudioSessionType): void {
    const session = this.env.audioSession;
    if (!session) return;
    try {
      if (session.type !== type) {
        session.type = type;
      }
    } catch {
      // Some WebKit versions only accept a subset of session types
      if (type !== 'auto') {
        try {
          session.type = 'auto';
        } catch {
          // Ignore unsupported session type
        }
      }
    }
  }

  private ensureSilentAudioElement(): SilentAudioElementLike | null {
    if (this.silentAudio) return this.silentAudio;
    if (!this.env.createAudioElement) return null;

    const audio = this.env.createAudioElement();
    audio.preload = 'auto';
    audio.loop = true;
    audio.muted = false; // Must be unmuted so iOS switches AVAudioSession from Ambient -> Playback
    audio.volume = 1;
    audio.playsInline = true;
    if ('disableRemotePlayback' in audio) {
      audio.disableRemotePlayback = true;
    }
    audio.setAttribute?.('playsinline', '');
    audio.setAttribute?.('webkit-playsinline', '');
    audio.setAttribute?.('x-webkit-airplay', 'deny');
    audio.src = getSilentWavDataUri();

    this.silentAudio = audio;
    return audio;
  }

  private pauseKeepalive(): void {
    this.keepaliveActive = false;
    if (!this.silentAudio) return;
    try {
      if (!this.silentAudio.paused) {
        this.silentAudio.pause();
      }
      this.silentAudio.currentTime = 0;
    } catch {
      // Ignore pause errors
    }
  }
}
