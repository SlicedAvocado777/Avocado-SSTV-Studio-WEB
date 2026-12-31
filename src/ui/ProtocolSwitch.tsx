import { RADIO_PROTOCOLS } from '../audio';
import type { RadioProtocol } from '../audio';
import { useI18n } from '../i18n';
import { getWin95LatchHandlers } from './win95/win95PressLatch';

interface ProtocolSwitchProps {
  readonly protocol: RadioProtocol;
  readonly onChange: (protocol: RadioProtocol) => void;
}

export function ProtocolSwitch({ protocol, onChange }: ProtocolSwitchProps) {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={t.wefax.protocolSwitchAria}
      data-w95-proto-switch="true"
      className="grid shrink-0 grid-cols-[repeat(3,70px)] rounded-[2px] border border-[var(--border-hairline)] text-xs"
    >
      {RADIO_PROTOCOLS.map((id) => {
        const active = protocol === id;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={active}
            {...getWin95LatchHandlers(active)}
            onClick={() => onChange(id)}
            className={`touch-target flex items-center justify-center px-1 tracking-wider ${
              active
                ? 'bg-[var(--ink-primary)] font-medium text-[var(--bg-paper)]'
                : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {id.toUpperCase()}
          </button>
        );
      })}
    </div>
  );
}
