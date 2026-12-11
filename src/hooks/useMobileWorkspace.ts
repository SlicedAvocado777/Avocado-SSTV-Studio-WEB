import { useEffect, useState } from 'react';
import { MOBILE_MEDIA_QUERY } from '../audio';

/**
 * Tracks mobile workspace condition:
 * `(max-width: 1023px) or (pointer: coarse)`
 * Keeps touch laptops (>= 1024px with fine primary pointer) in desktop 3-mode.
 */
export function useMobileWorkspace(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  return isMobile;
}
