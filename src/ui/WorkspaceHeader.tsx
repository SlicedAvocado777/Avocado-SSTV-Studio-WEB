import type { ReactNode } from 'react';
import type { RadioProtocol } from '../audio';
import { ProtocolSwitch } from './ProtocolSwitch';

interface WorkspaceHeaderProps {
  readonly protocol: RadioProtocol;
  readonly onChangeProtocol: (protocol: RadioProtocol) => void;
  readonly eyebrow: string;
  readonly title: string;
  /** Controls at the right end, below the title on narrow screens. */
  readonly children: ReactNode;
}

/**
 * Header of the Encode and Decode pages. The protocol switch comes first, so that it stays in the same place
 * whatever the page, protocol and language; the text beside it gives way when space runs out.
 */
export function WorkspaceHeader({
  protocol,
  onChangeProtocol,
  eyebrow,
  title,
  children,
}: WorkspaceHeaderProps) {
  return (
    <div
      data-w95-ws-header="true"
      className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-3 lg:flex-row lg:items-center"
    >
      <div
        data-w95-ws-head-left="true"
        className="flex min-w-0 flex-1 flex-col items-start gap-3 sm:flex-row sm:items-center"
      >
        <ProtocolSwitch protocol={protocol} onChange={onChangeProtocol} />
        <div className="w-full min-w-0 sm:w-auto sm:flex-1">
          <p
            title={eyebrow}
            className="truncate text-[11px] uppercase tracking-[0.18em] text-[var(--ink-secondary)]"
          >
            {eyebrow}
          </p>
          <h2 className="font-editorial truncate text-lg text-[var(--ink-primary)]">{title}</h2>
        </div>
      </div>
      <div
        data-w95-ws-actions="true"
        className="flex shrink-0 flex-wrap items-center gap-2 lg:gap-1.5"
      >
        {children}
      </div>
    </div>
  );
}
