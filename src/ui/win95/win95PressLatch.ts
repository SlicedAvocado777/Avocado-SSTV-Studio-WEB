import type { PointerEvent as ReactPointerEvent } from 'react';

/**
 * Eliminates Safari/WebKit's raised "bounce-back" flash on sunken toggle buttons
 * (Encode / Decode / Adjust and Protocol switches): WebKit clears `:active` and
 * paints a frame right after `pointerup` before `click` -> React render commits
 * `.is-active` / `aria-pressed="true"`. Latching `data-latched="true"` on a
 * valid inside-button `pointerup` bridges that gap seamlessly.
 */
export function getWin95LatchHandlers(alreadyActive: boolean) {
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button > 0) return;
      e.currentTarget.dataset.pressed = 'true';
    },
    onPointerUp: (e: ReactPointerEvent<HTMLButtonElement>) => {
      const el = e.currentTarget;
      delete el.dataset.pressed;
      if (alreadyActive || e.button > 0) return;
      const rect = el.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!inside) return;

      el.parentElement
        ?.querySelectorAll<HTMLElement>('[data-latched="true"]')
        .forEach((sib) => {
          if (sib !== el) delete sib.dataset.latched;
        });

      el.dataset.latched = 'true';
      window.setTimeout(() => {
        delete el.dataset.latched;
      }, 280);
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLButtonElement>) => {
      delete e.currentTarget.dataset.pressed;
      delete e.currentTarget.dataset.latched;
    },
    onPointerLeave: (e: ReactPointerEvent<HTMLButtonElement>) => {
      delete e.currentTarget.dataset.pressed;
    },
  };
}
