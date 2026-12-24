/** Radio protocols of the protocol switch, in display order. */
export const RADIO_PROTOCOLS = ['sstv', 'wefax', 'avoxa'] as const;

export type RadioProtocol = (typeof RADIO_PROTOCOLS)[number];

/** Audio band shown by the spectrum and waterfall. */
export const PROTOCOL_SPECTRUM_RANGE: Readonly<
  Record<RadioProtocol, { readonly minHz: number; readonly maxHz: number }>
> = {
  sstv: { minHz: 800, maxHz: 2600 },
  wefax: { minHz: 800, maxHz: 2600 },
  avoxa: { minHz: 300, maxHz: 2700 },
};

/** Ends a `switch` over all protocols, so that a new one fails to compile instead of acting like SSTV. */
export function unhandledProtocol(protocol: never): never {
  throw new Error(`Unhandled protocol: ${String(protocol)}`);
}
