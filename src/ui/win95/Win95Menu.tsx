import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Win95MenuCheckIcon, Win95MenuRadioIcon } from './Win95Icons';

export type Win95MenuEntry =
  | {
      readonly kind: 'separator';
      readonly id: string;
    }
  | {
      readonly kind: 'item';
      readonly id: string;
      readonly label: string;
      readonly marker?: 'check' | 'radio' | 'none';
      readonly icon?: ReactNode;
      readonly onSelect?: () => void;
      readonly children?: readonly Win95MenuEntry[];
    };

function Win95SubmenuArrowIcon() {
  return (
    <svg width="4" height="7" viewBox="0 0 4 7" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="currentColor" d="M0 0h1v7H0zM1 1h1v5H1zM2 2h1v3H2zM3 3h1v1H3z" />
    </svg>
  );
}

interface Win95MenuListProps {
  readonly items: readonly Win95MenuEntry[];
  readonly ariaLabel: string;
  readonly onCloseAll: () => void;
  readonly className?: string;
  readonly isSubmenu?: boolean;
  readonly onSubmenuEnter?: () => void;
}

const SUBMENU_SWITCH_DELAY_MS = 140;

/**
 * Recursive Windows 95 cascading context/menubar menu.
 * - Auto-sizes width to the longest item (just like native Win95 menus).
 * - Guarantees strictly one highlighted row per menu level at any instant (`hoveredId ?? openSubId`)
 *   while preserving the 140ms diagonal-move grace delay before switching/closing an open submenu.
 * - Classic 3px border overlap and automatic viewport right/bottom edge flip.
 */
export function Win95MenuList({
  items,
  ariaLabel,
  onCloseAll,
  className = '',
  isSubmenu = false,
  onSubmenuEnter,
}: Win95MenuListProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [openSubId, setOpenSubId] = useState<string | null>(null);
  const switchTimerRef = useRef<number | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const [submenuStyle, setSubmenuStyle] = useState<CSSProperties | undefined>(undefined);

  const clearSwitchTimer = useCallback(() => {
    if (switchTimerRef.current !== null) {
      window.clearTimeout(switchTimerRef.current);
      switchTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSwitchTimer, [clearSwitchTimer]);

  // Keep nested submenus inside the viewport (flip left if clipped on right; nudge up above taskbar)
  useLayoutEffect(() => {
    if (!isSubmenu) return;
    const el = listRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const next: CSSProperties = {};
    let changed = false;

    if (rect.right > window.innerWidth - 4) {
      next.left = 'auto';
      next.right = 'calc(100% - 3px)';
      changed = true;
    }

    const maxBottom = window.innerHeight - 38;
    if (rect.bottom > maxBottom) {
      const shiftUp = Math.ceil(rect.bottom - maxBottom);
      next.top = `${-3 - shiftUp}px`;
      changed = true;
    }

    setSubmenuStyle(changed ? next : undefined);
  }, [isSubmenu, items]);

  const scheduleOpenSub = (nextId: string | null) => {
    clearSwitchTimer();
    if (nextId === openSubId) return;
    // Open immediately if no submenu is currently open; otherwise keep the brief diagonal-move grace delay
    if (openSubId === null) {
      setOpenSubId(nextId);
      return;
    }
    switchTimerRef.current = window.setTimeout(() => {
      switchTimerRef.current = null;
      setOpenSubId(nextId);
    }, SUBMENU_SWITCH_DELAY_MS);
  };

  const handleChildSubmenuEnter = useCallback(() => {
    clearSwitchTimer();
    setHoveredId(null);
  }, [clearSwitchTimer]);

  // Single highlighted row in this menu level: active hover wins over openSubId so two rows never highlight at once
  const activeId = hoveredId ?? openSubId;

  return (
    <ul
      ref={listRef}
      role="menu"
      aria-label={ariaLabel}
      data-w95-menu="true"
      data-w95-managed-menu="true"
      style={isSubmenu ? submenuStyle : undefined}
      className={
        isSubmenu
          ? `w95-submenu absolute z-[60] w-max ${className}`
          : `absolute left-0 top-full z-50 w-max ${className}`
      }
      onMouseEnter={(e) => {
        e.stopPropagation();
        clearSwitchTimer();
        onSubmenuEnter?.();
      }}
      onMouseLeave={() => {
        setHoveredId(null);
      }}
    >
      {items.map((entry) => {
        if (entry.kind === 'separator') {
          return <li key={entry.id} role="separator" data-w95-menu-sep="true" />;
        }

        const hasSub = Boolean(entry.children && entry.children.length > 0);
        const isSubOpen = hasSub && openSubId === entry.id;
        const isActive = activeId === entry.id;

        return (
          <li
            key={entry.id}
            role="none"
            className="relative"
            onMouseEnter={() => {
              setHoveredId(entry.id);
              scheduleOpenSub(hasSub ? entry.id : null);
            }}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup={hasSub ? 'menu' : undefined}
              aria-expanded={hasSub ? isSubOpen : undefined}
              className={`w95-ctx-item ${isActive ? 'is-active' : ''}`}
              onClick={() => {
                if (hasSub) {
                  clearSwitchTimer();
                  setHoveredId(entry.id);
                  setOpenSubId(entry.id);
                  return;
                }
                onCloseAll();
                entry.onSelect?.();
              }}
            >
              <span className="w95-ctx-gutter" aria-hidden="true">
                {entry.marker === 'check' && <Win95MenuCheckIcon />}
                {entry.marker === 'radio' && <Win95MenuRadioIcon />}
              </span>
              {entry.icon !== undefined && (
                <span className="w95-ctx-icon" aria-hidden="true">
                  {entry.icon}
                </span>
              )}
              <span className="w95-ctx-label">{entry.label}</span>
              {hasSub && (
                <span className="w95-ctx-arrow" aria-hidden="true">
                  <Win95SubmenuArrowIcon />
                </span>
              )}
            </button>

            {isSubOpen && entry.children && (
              <Win95MenuList
                items={entry.children}
                ariaLabel={entry.label}
                onCloseAll={onCloseAll}
                onSubmenuEnter={handleChildSubmenuEnter}
                isSubmenu
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
