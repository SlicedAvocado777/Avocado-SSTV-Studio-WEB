/**
 * Cross-device workspace mode policy & TX Acoustic Monitor tracker.
 *
 * Policy:
 * - Mobile detection query: `(max-width: 1023px) or (pointer: coarse)`
 * - Mobile devices only allow 'encode' | 'decode' (no 'simultaneous'),
 *   releasing conflicting audio resources on mode switch.
 * - Desktop Simultaneous Mode allows TX playback while RX listens acoustically
 *   (default txMuteRx = false) and tags frames received during TX playback +
 *   1.5s tail grace window as `TX Monitor` -> NEVER auto-captured / auto-saved.
 */

export type WorkspaceMode = 'encode' | 'decode' | 'simultaneous' | 'adjust';

export type CaptureDisposition = 'auto-capture' | 'monitor-only';

export const MOBILE_MEDIA_QUERY = '(max-width: 1023px), (pointer: coarse)';

export interface DeviceViewportInput {
  readonly viewportWidth: number;
  readonly pointerCoarse: boolean;
}

/**
 * Pure check matching `(max-width: 1023px) or (pointer: coarse)`.
 * Keeps touch laptops (width >= 1024 and pointer: fine) in Desktop 3-mode!
 */
export function isMobileWorkspace(input: DeviceViewportInput): boolean {
  return input.viewportWidth <= 1023 || input.pointerCoarse;
}

export interface WorkspaceTransitionPlan {
  readonly nextMode: WorkspaceMode;
  readonly stopTxPlayback: boolean;
  readonly releaseMicrophone: boolean;
}

/**
 * Computes the safe target mode and required audio resource releases when
 * switching workspace modes or when the viewport crosses the mobile breakpoint.
 */
export function planWorkspaceTransition(
  currentMode: WorkspaceMode,
  requestedMode: WorkspaceMode,
  isMobile: boolean,
): WorkspaceTransitionPlan {
  if (!isMobile) {
    // Desktop: all 4 modes allowed (Encode, Decode, Dual/Simultaneous, Adjust).
    // Entering decode/adjust stops TX; entering encode releases mic.
    // Entering adjust intentionally keeps RX microphone listening in the background.
    const nextMode = requestedMode;
    const stopTxPlayback = nextMode === 'decode' || nextMode === 'adjust';
    const releaseMicrophone = nextMode === 'encode';
    return { nextMode, stopTxPlayback, releaseMicrophone };
  }

  // Mobile: 'simultaneous' is forbidden -> safely fall back while preserving encode/adjust/decode.
  const nextMode: WorkspaceMode =
    requestedMode === 'simultaneous'
      ? currentMode === 'encode'
        ? 'encode'
        : currentMode === 'adjust'
          ? 'adjust'
          : 'decode'
      : requestedMode;

  // Strict exclusive hardware audio release between Encode <-> Decode,
  // while Adjust preserves background RX microphone listening.
  return {
    nextMode,
    stopTxPlayback: nextMode === 'decode' || nextMode === 'adjust',
    releaseMicrophone: nextMode === 'encode',
  };
}

export interface TxMonitorConfig {
  /** Tail grace buffer after TX ends (default 1500 ms). */
  readonly tailGraceMs?: number;
}

/**
 * Tracks whether incoming RX frames overlap with desktop Simultaneous Mode
 * acoustic TX playback (+ tail grace buffer) and classifies capture policy.
 */
export class TxAcousticMonitorTracker {
  readonly tailGraceMs: number;
  private txActive = false;
  private txEndedAtMs: number | null = null;
  private currentRxFrameTaintedByTx = false;

  constructor(config?: TxMonitorConfig) {
    this.tailGraceMs = config?.tailGraceMs ?? 1500;
  }

  reset(): void {
    this.txActive = false;
    this.txEndedAtMs = null;
    this.currentRxFrameTaintedByTx = false;
  }

  onTxStart(): void {
    this.txActive = true;
    this.txEndedAtMs = null;
    this.currentRxFrameTaintedByTx = true;
  }

  onTxEnd(nowMs: number): void {
    this.txActive = false;
    this.txEndedAtMs = nowMs;
  }

  /**
   * Returns true if we are currently transmitting OR within the post-TX tail buffer.
   */
  isInTxMonitorWindow(nowMs: number): boolean {
    if (this.txActive) return true;
    if (this.txEndedAtMs === null) return false;
    return nowMs - this.txEndedAtMs <= this.tailGraceMs;
  }

  /**
   * Must be called whenever RX starts receiving a new frame (Auto VIS or Manual Start).
   */
  onRxFrameStart(nowMs: number): boolean {
    this.currentRxFrameTaintedByTx = this.isInTxMonitorWindow(nowMs);
    return this.currentRxFrameTaintedByTx;
  }

  /**
   * Called continuously during active RX reception to mark a frame if TX starts mid-frame.
   */
  onRxActivity(nowMs: number): boolean {
    if (this.isInTxMonitorWindow(nowMs)) {
      this.currentRxFrameTaintedByTx = true;
    }
    return this.currentRxFrameTaintedByTx;
  }

  isCurrentRxFrameMonitor(nowMs: number): boolean {
    return this.currentRxFrameTaintedByTx || this.isInTxMonitorWindow(nowMs);
  }

  /**
   * Determines whether a completed RX frame should auto-capture (gallery + confirmation modal +
   * optional auto-save) or stay monitor-only (desktop TX acoustic monitor rule).
   */
  onRxFrameComplete(
    nowMs: number,
    options: { workspaceMode: WorkspaceMode; isSoftwareLoopback?: boolean },
  ): { isTxMonitor: boolean; disposition: CaptureDisposition } {
    const tainted = this.currentRxFrameTaintedByTx || this.isInTxMonitorWindow(nowMs);
    this.currentRxFrameTaintedByTx = false;

    // Software internal loopback test is explicitly triggered for verification;
    // acoustic TX monitor suppression applies to desktop Simultaneous Mode live mic TX monitor.
    if (
      !options.isSoftwareLoopback &&
      options.workspaceMode === 'simultaneous' &&
      tainted
    ) {
      return { isTxMonitor: true, disposition: 'monitor-only' };
    }

    return { isTxMonitor: false, disposition: 'auto-capture' };
  }
}

export type AudioInterruptionState = 'running' | 'suspended' | 'interrupted' | 'closed';

/**
 * Pure state machine helper for iOS Safari / Android Chrome AudioContext recovery.
 * Determines whether automatic resume should be attempted or if the UI must show
 * the one-tap recovery banner.
 */
export function evaluateAudioRecoveryAction(
  contextState: AudioInterruptionState,
  isAudioSessionActive: boolean,
  isDocumentVisible: boolean,
): 'none' | 'auto-resume' | 'show-banner' {
  if (!isAudioSessionActive || contextState === 'running' || contextState === 'closed') {
    return 'none';
  }
  if (!isDocumentVisible) {
    return 'none';
  }
  // Returning to foreground in iOS 'interrupted' or browser 'suspended' state:
  // attempt automatic resume first; if rejected, UI falls back to 'show-banner'.
  return 'auto-resume';
}
