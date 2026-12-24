/** Radio protocols of the SSTV / WEFAX switch, in display order. */
export const RADIO_PROTOCOLS = ['sstv', 'wefax'] as const;

export type RadioProtocol = (typeof RADIO_PROTOCOLS)[number];

/** Ends a `switch` over all protocols, so that a new one fails to compile instead of acting like SSTV. */
export function unhandledProtocol(protocol: never): never {
  throw new Error(`Unhandled protocol: ${String(protocol)}`);
}
