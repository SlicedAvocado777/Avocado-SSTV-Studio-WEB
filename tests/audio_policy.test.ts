import { describe, expect, it } from 'vitest';
import {
  TxAcousticMonitorTracker,
  evaluateAudioRecoveryAction,
  isMobileWorkspace,
  planWorkspaceTransition,
} from '../src/audio/sessionPolicy';

describe('Cross-Device Workspace Policy & Mobile Resource Exclusion', () => {
  it('detects mobile strictly via (max-width: 1023px) or (pointer: coarse)', () => {
    expect(isMobileWorkspace({ viewportWidth: 390, pointerCoarse: true })).toBe(true);
    expect(isMobileWorkspace({ viewportWidth: 1023, pointerCoarse: false })).toBe(true);
    expect(isMobileWorkspace({ viewportWidth: 1280, pointerCoarse: true })).toBe(true);
    // Touch laptops (wide screen + fine mouse/trackpad primary pointer) remain Desktop 3-mode
    expect(isMobileWorkspace({ viewportWidth: 1024, pointerCoarse: false })).toBe(false);
    expect(isMobileWorkspace({ viewportWidth: 1440, pointerCoarse: false })).toBe(false);
  });

  it('forbids simultaneous mode on mobile and enforces exclusive audio release on mode switch', () => {
    // Switching from encode -> decode on mobile must stop TX
    const toDecode = planWorkspaceTransition('encode', 'decode', true);
    expect(toDecode).toEqual({
      nextMode: 'decode',
      stopTxPlayback: true,
      releaseMicrophone: false,
    });

    // Switching from decode -> encode on mobile must release microphone
    const toEncode = planWorkspaceTransition('decode', 'encode', true);
    expect(toEncode).toEqual({
      nextMode: 'encode',
      stopTxPlayback: false,
      releaseMicrophone: true,
    });

    // Shrinking desktop simultaneous window below 1024px safely falls back to decode and stops TX
    const shrunk = planWorkspaceTransition('simultaneous', 'simultaneous', true);
    expect(shrunk.nextMode).toBe('decode');
    expect(shrunk.stopTxPlayback).toBe(true);
  });

  it('allows simultaneous mode on desktop without releasing TX or mic', () => {
    const sim = planWorkspaceTransition('decode', 'simultaneous', false);
    expect(sim).toEqual({
      nextMode: 'simultaneous',
      stopTxPlayback: false,
      releaseMicrophone: false,
    });
  });
});

describe('Desktop Simultaneous TX Acoustic Monitor Policy', () => {
  it('suppresses auto-capture during TX playback and within 1.5s tail grace window', () => {
    const tracker = new TxAcousticMonitorTracker({ tailGraceMs: 1500 });

    // Start TX at t = 1000 ms
    tracker.onTxStart();
    expect(tracker.onRxFrameStart(1200)).toBe(true);

    // TX ends at t = 5000 ms
    tracker.onTxEnd(5000);
    expect(tracker.isInTxMonitorWindow(6000)).toBe(true);

    // Frame finishes at t = 6200 ms (within 1.5s tail) -> monitor-only!
    const txMonResult = tracker.onRxFrameComplete(6200, { workspaceMode: 'simultaneous' });
    expect(txMonResult).toEqual({ isTxMonitor: true, disposition: 'monitor-only' });

    // A brand-new external radio frame starting at t = 7000 ms (> 1.5s after TX ended) -> auto-capture!
    expect(tracker.isInTxMonitorWindow(7000)).toBe(false);
    expect(tracker.onRxFrameStart(7000)).toBe(false);
    const normalResult = tracker.onRxFrameComplete(43000, { workspaceMode: 'simultaneous' });
    expect(normalResult).toEqual({ isTxMonitor: false, disposition: 'auto-capture' });
  });

  it('tags mid-frame TX overlap as monitor-only, while allowing software loopback auto-capture', () => {
    const tracker = new TxAcousticMonitorTracker({ tailGraceMs: 1500 });

    // RX started before TX, then user starts TX mid-frame
    expect(tracker.onRxFrameStart(1000)).toBe(false);
    tracker.onTxStart();
    expect(tracker.onRxActivity(2500)).toBe(true);
    tracker.onTxEnd(3000);

    // Even if frame completes well after TX ended, it was tainted by acoustic TX -> monitor-only
    const tainted = tracker.onRxFrameComplete(10000, { workspaceMode: 'simultaneous' });
    expect(tainted).toEqual({ isTxMonitor: true, disposition: 'monitor-only' });

    // Explicit pure-software loopback test is NOT suppressed
    tracker.onTxStart();
    const loopback = tracker.onRxFrameComplete(12000, {
      workspaceMode: 'simultaneous',
      isSoftwareLoopback: true,
    });
    expect(loopback).toEqual({ isTxMonitor: false, disposition: 'auto-capture' });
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
