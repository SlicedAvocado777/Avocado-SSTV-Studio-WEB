import { describe, expect, it } from 'vitest';
import {
  evaluateAudioRecoveryAction,
  isMobileWorkspace,
  planWorkspaceTransition,
} from '../src/audio/sessionPolicy';
import {
  IosAudioSessionController,
  buildSilentWavBytes,
  getSilentWavDataUri,
  isIosUserAgent,
} from '../src/audio/iosAudioSession';
import type {
  NavigatorAudioSessionLike,
  SilentAudioElementLike,
} from '../src/audio/iosAudioSession';

describe('Cross-Device Workspace Policy & Resource Exclusion', () => {
  it('detects mobile strictly via (max-width: 599px) or (pointer: coarse)', () => {
    expect(isMobileWorkspace({ viewportWidth: 390, pointerCoarse: true })).toBe(true);
    expect(isMobileWorkspace({ viewportWidth: 599, pointerCoarse: false })).toBe(true);
    expect(isMobileWorkspace({ viewportWidth: 1280, pointerCoarse: true })).toBe(true);
    // Touch laptops (wide screen + fine mouse/trackpad primary pointer) keep the desktop layout
    expect(isMobileWorkspace({ viewportWidth: 600, pointerCoarse: false })).toBe(false);
    expect(isMobileWorkspace({ viewportWidth: 1024, pointerCoarse: false })).toBe(false);
    expect(isMobileWorkspace({ viewportWidth: 1440, pointerCoarse: false })).toBe(false);
  });

  it('keeps background microphone RX alive across Encode/Decode/Adjust and stops TX outside Encode', () => {
    expect(planWorkspaceTransition('decode')).toEqual({ stopTxPlayback: true, releaseMicrophone: false });
    expect(planWorkspaceTransition('encode')).toEqual({ stopTxPlayback: false, releaseMicrophone: false });
    expect(planWorkspaceTransition('adjust')).toEqual({ stopTxPlayback: true, releaseMicrophone: false });
  });
});

describe('iOS / Android AudioContext Interruption Recovery', () => {
  it('triggers auto-resume when returning visible in interrupted or suspended state during active session', () => {
    expect(evaluateAudioRecoveryAction('interrupted', true, true)).toBe('auto-resume');
    expect(evaluateAudioRecoveryAction('suspended', true, true)).toBe('auto-resume');
    expect(evaluateAudioRecoveryAction('running', true, true)).toBe('none');
    expect(evaluateAudioRecoveryAction('interrupted', false, true)).toBe('none');
    expect(evaluateAudioRecoveryAction('interrupted', true, false)).toBe('none');
  });
});

describe('iOS / iPadOS WebKit AudioSession & Hardware Silent-Switch Bypass', () => {
  it('builds a valid 8-bit silent RIFF/WAVE payload with exact digital zero (0x80)', () => {
    const bytes = buildSilentWavBytes();
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe('WAVE');
    expect(String.fromCharCode(...bytes.subarray(12, 16))).toBe('fmt ');
    expect(String.fromCharCode(...bytes.subarray(36, 40))).toBe('data');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // Mono
    expect(view.getUint32(24, true)).toBe(8000); // 8 kHz
    expect(view.getUint16(34, true)).toBe(8); // 8-bit unsigned PCM
    const dataLen = view.getUint32(40, true);
    expect(dataLen).toBe(4000);
    expect(bytes.length).toBe(44 + dataLen);
    for (let i = 44; i < bytes.length; i++) {
      expect(bytes[i]).toBe(0x80);
    }

    const uri = getSilentWavDataUri();
    expect(uri.startsWith('data:audio/wav;base64,UklGR')).toBe(true);
  });

  it('detects iOS / iPadOS user agents while excluding macOS, Android, and desktop', () => {
    // iPhone Safari / Chrome iOS (CriOS) / Firefox iOS (FxiOS)
    expect(
      isIosUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
        'iPhone',
        5,
      ),
    ).toBe(true);
    expect(
      isIosUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
        'iPhone',
        5,
      ),
    ).toBe(true);
    // iPadOS desktop-class Safari (reports MacIntel + multi-touch)
    expect(
      isIosUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
        'MacIntel',
        5,
      ),
    ).toBe(true);
    // Desktop macOS Safari (0 touch points)
    expect(
      isIosUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
        'MacIntel',
        0,
      ),
    ).toBe(false);
    // Android Chrome / Firefox
    expect(
      isIosUserAgent(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        'Linux armv81',
        5,
      ),
    ).toBe(false);
  });

  it('manages playback keepalive and safe play-and-record mic handoffs on iOS', () => {
    const audioSession: NavigatorAudioSessionLike = { type: 'auto' };
    let playCalls = 0;
    let pauseCalls = 0;
    const attrs: Record<string, string> = {};
    const fakeAudio: SilentAudioElementLike = {
      src: '',
      loop: false,
      muted: true,
      volume: 0,
      preload: '',
      playsInline: false,
      disableRemotePlayback: false,
      currentTime: 0,
      paused: true,
      setAttribute(name, value) {
        attrs[name] = value;
      },
      play() {
        playCalls += 1;
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        pauseCalls += 1;
        this.paused = true;
      },
    };

    const ctrl = new IosAudioSessionController({
      isIos: true,
      audioSession,
      createAudioElement: () => fakeAudio,
    });

    // 1. Direct TX playback in Encode tab (without ever opening Mic):
    //    must set 'playback' AND start unmuted looping silent WAV keepalive.
    ctrl.beginPlaybackSync();
    expect(audioSession.type).toBe('playback');
    expect(playCalls).toBe(1);
    expect(fakeAudio.muted).toBe(false);
    expect(fakeAudio.loop).toBe(true);
    expect(fakeAudio.playsInline).toBe(true);
    expect(attrs['x-webkit-airplay']).toBe('deny');
    expect(ctrl.isKeepaliveActive()).toBe(true);

    // Calling beginPlaybackSync again right after async encode finishes must NOT restart active audio
    ctrl.beginPlaybackSync();
    expect(playCalls).toBe(1);

    // 2. Stopping TX pauses keepalive and releases session back to 'auto'
    ctrl.endPlayback();
    expect(pauseCalls).toBe(1);
    expect(ctrl.isKeepaliveActive()).toBe(false);
    expect(audioSession.type).toBe('auto');

    // 3. Starting Mic switches cleanly to 'play-and-record' and blocks playback overrides while active
    ctrl.beginPlaybackSync();
    expect(playCalls).toBe(2);
    ctrl.beginMicCapture();
    expect(pauseCalls).toBe(2);
    expect(audioSession.type).toBe('play-and-record');
    ctrl.beginPlaybackSync(); // playback must NOT break the mic session
    expect(audioSession.type).toBe('play-and-record');
    expect(playCalls).toBe(2);

    // 4. Stopping Mic restores 'auto' (exiting VoIP earpiece routing)
    ctrl.endMicCapture(false);
    expect(audioSession.type).toBe('auto');

    ctrl.dispose();
    expect(fakeAudio.src).toBe('');
  });

  it('does not create silent audio elements on non-iOS platforms (Android / macOS / Linux)', () => {
    const audioSession: NavigatorAudioSessionLike = { type: 'auto' };
    let created = 0;
    const ctrl = new IosAudioSessionController({
      isIos: false,
      audioSession,
      createAudioElement: () => {
        created += 1;
        throw new Error('Should not create silent audio element outside iOS');
      },
    });

    ctrl.beginPlaybackSync();
    expect(created).toBe(0);
    expect(audioSession.type).toBe('playback');
    ctrl.endPlayback();
    expect(audioSession.type).toBe('auto');
  });
});
