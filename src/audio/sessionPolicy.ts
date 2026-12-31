/**
 * Workspace mode policy: which audio resources each mode releases, and what counts as a mobile device.
 */

export type WorkspaceMode = 'encode' | 'decode' | 'adjust';

export const MOBILE_MEDIA_QUERY = '(max-width: 599px), (pointer: coarse)';

export interface DeviceViewportInput {
  readonly viewportWidth: number;
  readonly pointerCoarse: boolean;
}

/**
 * Pure check matching `(max-width: 599px) or (pointer: coarse)`.
 * Touch laptops (>= 600px with fine primary pointer) keep the desktop layout.
 */
export function isMobileWorkspace(input: DeviceViewportInput): boolean {
  return input.viewportWidth <= 599 || input.pointerCoarse;
}

export interface WorkspaceTransitionPlan {
  readonly stopTxPlayback: boolean;
  readonly releaseMicrophone: boolean;
}

/**
 * Audio resources to release when entering a workspace mode.
 * Leaving Encode stops TX playback; Encode and Adjust both keep live microphone RX listening
 * in the background (TX playback pauses the mic while transmitting and resumes it afterwards).
 */
export function planWorkspaceTransition(nextMode: WorkspaceMode): WorkspaceTransitionPlan {
  return {
    stopTxPlayback: nextMode !== 'encode',
    releaseMicrophone: false,
  };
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
