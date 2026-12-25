import { AVOXA_ASPECT_LABELS, AVOXA_MODES, getAvoxaDimensions } from '../../dsp';
import type { AvoxaAspectCode, AvoxaModeId, AvoxaModeSpec } from '../../dsp';
import { formatMessage, useI18n } from '../../i18n';

export type AvoxaAspectChoice = 'auto' | AvoxaAspectCode;

/**
 * Smallest text (output pixels) that stays readable in the 320-class modes, whose fine detail is coarser
 * than in the larger ones.
 */
const MIN_READABLE_TEXT_PX = 30;

export function isAvoxaTextTooSmall(mode: AvoxaModeSpec, textHeightPx: number): boolean {
  return mode.tier === '320p' && textHeightPx < MIN_READABLE_TEXT_PX;
}

interface AvoxaModeControlsProps {
  readonly modeId: AvoxaModeId;
  readonly onChangeMode: (id: AvoxaModeId) => void;
  readonly aspect: AvoxaAspectChoice;
  /** Aspect ratio that "auto" currently stands for. */
  readonly autoAspect: AvoxaAspectCode;
  readonly onChangeAspect: (aspect: AvoxaAspectChoice) => void;
}

const SELECT_CLASS =
  'touch-target min-w-0 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-moss)] focus:outline-none';

export function AvoxaModeControls({
  modeId,
  onChangeMode,
  aspect,
  autoAspect,
  onChangeAspect,
}: AvoxaModeControlsProps) {
  const { t } = useI18n();
  const shownAspect = aspect === 'auto' ? autoAspect : aspect;
  const groups = [
    { label: t.avoxa.groupAnalog, modes: AVOXA_MODES.filter((m) => m.analogCutoff) },
    {
      label: t.avoxa.groupStandard,
      modes: AVOXA_MODES.filter((m) => m.color && m.profile === 'std' && !m.analogCutoff),
    },
    { label: t.avoxa.groupDx, modes: AVOXA_MODES.filter((m) => m.profile === 'dx') },
    { label: t.avoxa.groupBw, modes: AVOXA_MODES.filter((m) => !m.color) },
  ];
  return (
    <>
      <select
        aria-label={t.avoxa.modeAria}
        value={modeId}
        onChange={(e) => onChangeMode(e.target.value as AvoxaModeId)}
        className={SELECT_CLASS}
      >
        {groups.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.modes.map((m) => {
              const { width, height } = getAvoxaDimensions(m.tier, shownAspect);
              return (
                <option key={m.id} value={m.id}>
                  {m.shortName} · {Math.round(m.durationMs / 1000)} s ({width}×{height})
                </option>
              );
            })}
          </optgroup>
        ))}
      </select>
      <select
        aria-label={t.avoxa.aspectAria}
        value={String(aspect)}
        onChange={(e) =>
          onChangeAspect(
            e.target.value === 'auto' ? 'auto' : (Number(e.target.value) as AvoxaAspectCode),
          )
        }
        className={SELECT_CLASS}
      >
        <option value="auto">
          {formatMessage(t.avoxa.aspectAuto, { ratio: AVOXA_ASPECT_LABELS[autoAspect] })}
        </option>
        {Object.entries(AVOXA_ASPECT_LABELS).map(([code, label]) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </select>
    </>
  );
}
