/**
 * Screen Wake Lock API wrapper with automatic visibility re-acquisition
 * and silent degradation on unsupported browsers.
 */

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

export class ScreenWakeLockManager {
  private sentinel: WakeLockSentinelLike | null = null;
  private desiredActive = false;
  private boundVisibilityHandler: (() => void) | null = null;

  constructor() {
    if (typeof document !== 'undefined') {
      this.boundVisibilityHandler = () => {
        if (document.visibilityState === 'visible' && this.desiredActive) {
          void this.acquire();
        }
      };
      document.addEventListener('visibilitychange', this.boundVisibilityHandler);
    }
  }

  get isActive(): boolean {
    return this.sentinel !== null && !this.sentinel.released;
  }

  async setActive(active: boolean): Promise<void> {
    this.desiredActive = active;
    if (active) {
      await this.acquire();
    } else {
      await this.release();
    }
  }

  private async acquire(): Promise<void> {
    if (this.sentinel && !this.sentinel.released) return;
    if (typeof navigator === 'undefined') return;
    const nav = navigator as unknown as NavigatorWithWakeLock;
    if (!nav.wakeLock) return;

    try {
      const sentinel = await nav.wakeLock.request('screen');
      sentinel.addEventListener('release', () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null;
        }
      });
      if (!this.desiredActive) {
        await sentinel.release();
        return;
      }
      this.sentinel = sentinel;
    } catch {
      // Silently degrade when battery saver / browser policy rejects wake lock
    }
  }

  private async release(): Promise<void> {
    const s = this.sentinel;
    this.sentinel = null;
    if (s && !s.released) {
      try {
        await s.release();
      } catch {
        // Ignore release errors
      }
    }
  }

  dispose(): void {
    this.desiredActive = false;
    if (typeof document !== 'undefined' && this.boundVisibilityHandler) {
      document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
      this.boundVisibilityHandler = null;
    }
    void this.release();
  }
}
