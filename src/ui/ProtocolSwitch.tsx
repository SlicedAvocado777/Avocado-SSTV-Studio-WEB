import { RADIO_PROTOCOLS } from '../audio';
import type { RadioProtocol } from '../audio';
import { useI18n } from '../i18n';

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
      className="flex shrink-0 rounded-[2px] border border-[var(--border-hairline)] text-xs"
    >
      {RADIO_PROTOCOLS.map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed={protocol === id}
          onClick={() => onChange(id)}
          className={`touch-target px-3 tracking-wider ${
            protocol === id
              ? 'bg-[var(--ink-primary)] font-medium text-[var(--bg-paper)]'
              : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
          }`}
        >
          {id.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
