import { useEffect, useRef } from 'react';
import { useI18n } from '../../i18n';
import { useTheme } from '../../theme';
import { useBodyScrollLock } from '../useBodyScrollLock';
import { Win95AvocadoIcon, Win95CloseIcon } from './Win95Icons';
import { useDraggableDialog } from './useDraggableDialog';

/**
 * Classic Windows 95 confirmation dialog shown when switching into AvocadoSSTV 95.
 * Styled identically to a native Win95 message box regardless of the currently active theme.
 */
export function Win95ConfirmDialog() {
  const { t } = useI18n();
  const { pendingWin95Confirm, confirmWin95, cancelWin95 } = useTheme();
  const yesBtnRef = useRef<HTMLButtonElement | null>(null);
  const { dialogRef, dragStyle, onTitlePointerDown } = useDraggableDialog(
    true,
    pendingWin95Confirm,
  );
  useBodyScrollLock(pendingWin95Confirm);

  useEffect(() => {
    if (!pendingWin95Confirm) return;
    yesBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cancelWin95();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingWin95Confirm, cancelWin95]);

  if (!pendingWin95Confirm) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="w95-confirm-title"
      className="w95-confirm-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) cancelWin95();
      }}
    >
      <div ref={dialogRef} style={dragStyle} className="w95-confirm-box">
        <div className="w95-confirm-titlebar" onPointerDown={onTitlePointerDown}>
          <span id="w95-confirm-title" className="w95-confirm-title">
            {t.win95.confirmTitle}
          </span>
          <button
            type="button"
            aria-label={t.win95.closeAria}
            onClick={cancelWin95}
            className="w95-caption-btn w95-caption-close"
          >
            <Win95CloseIcon />
          </button>
        </div>

        <div className="w95-confirm-content">
          <div className="w95-confirm-row">
            <Win95AvocadoIcon size={32} />
            <p className="w95-confirm-msg">{t.win95.confirmMessage}</p>
          </div>

          <div className="w95-confirm-actions">
            <button
              ref={yesBtnRef}
              type="button"
              onClick={confirmWin95}
              className="w95-confirm-btn is-default"
            >
              <span>{t.win95.confirmYes}</span>
            </button>
            <button type="button" onClick={cancelWin95} className="w95-confirm-btn">
              <span>{t.win95.confirmNo}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
