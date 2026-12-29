/**
 * Pixel-perfect Windows 95 crispEdges SVG bitmaps (integer coordinates, zero emojis).
 */

export function Win95MinIcon() {
  return (
    <svg width="6" height="2" viewBox="0 0 6 2" shapeRendering="crispEdges" aria-hidden="true">
      <rect width="6" height="2" fill="currentColor" />
    </svg>
  );
}

export function Win95MaxIcon() {
  return (
    <svg width="9" height="9" viewBox="0 0 9 9" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M0 0h9v2H0zM0 2h1v7H0zM8 2h1v7H8zM1 8h7v1H1z" fill="currentColor" />
    </svg>
  );
}

export function Win95RestoreIcon() {
  return (
    <svg width="8" height="9" viewBox="0 0 8 9" shapeRendering="crispEdges" aria-hidden="true">
      <path
        d="M2 0h6v2H2zM2 2h1v1H2zM7 2h1v4H7zM6 5h1v1H6zM0 3h6v2H0zM0 5h1v4H0zM5 5h1v4H5zM1 8h4v1H1z"
        fill="currentColor"
      />
    </svg>
  );
}

export function Win95CloseIcon() {
  return (
    <svg width="8" height="7" viewBox="0 0 8 7" shapeRendering="crispEdges" aria-hidden="true">
      <path
        d="M0 0h2v1h1v1h2V1h1V0h2v1H7v1H6v1H5v1h1v1h1v1h1v1H6V6H5V5H3v1H2v1H0V6h1V5h1V4h1V3H2V2H1V1H0z"
        fill="currentColor"
      />
    </svg>
  );
}

export function Win95AvocadoIcon({
  size = 14,
  darkOutline = false,
}: {
  readonly size?: 14 | 28 | 32;
  readonly darkOutline?: boolean;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="6" y="0" width="2" height="1" fill={darkOutline ? '#8B5A2B' : '#6B4423'} />
      <path
        d="M5 1h4v1h1v1h1v2h1v2h1v3h-1v2h-1v1h-1v1H4v-1H3v-1H2v-2H1V7h1V5h1V3h1V2h1z"
        fill={darkOutline ? '#0A280D' : '#000000'}
      />
      <path
        d="M5 2h4v1h1v2h1v2h1v3h-1v2h-1v1H4v-1H3v-2H2V7h1V5h1V3h1z"
        fill={darkOutline ? '#227A2A' : '#1E6B24'}
      />
      <path d="M5 3h4v2h1v2h1v3h-1v2H4v-2H3V7h1V5h1z" fill="#9BE048" />
      <path d="M5 4h4v1h1v5H9v1H5v-1H4V5h1z" fill="#E4FA94" />
      <path d="M6 6h2v1h1v3H8v1H6v-1H5V7h1z" fill="#6B3A14" />
      <rect x="5" y="7" width="4" height="2" fill="#8A4B1A" />
      <rect x="6" y="7" width="1" height="1" fill="#D49550" />
    </svg>
  );
}

export function Win95AppIcon({ size = 14 }: { readonly size?: 14 | 32 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="1" y="2" width="14" height="10" fill="#000" />
      <rect x="2" y="3" width="12" height="8" fill="#C0C0C0" />
      <rect x="3" y="4" width="2" height="6" fill="#FFFF00" />
      <rect x="5" y="4" width="2" height="6" fill="#00FFFF" />
      <rect x="7" y="4" width="2" height="6" fill="#00FF00" />
      <rect x="9" y="4" width="2" height="6" fill="#FF00FF" />
      <rect x="11" y="4" width="2" height="6" fill="#FF0000" />
      <rect x="5" y="12" width="6" height="1" fill="#808080" />
      <rect x="3" y="13" width="10" height="2" fill="#000" />
      <rect x="4" y="14" width="8" height="1" fill="#DFDFDF" />
    </svg>
  );
}

export function Win95SpeakerIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M2 5h2v4H2zM4 4h1v6H4zM5 3h1v8H5zM6 2h1v10H6z" fill="#808080" />
      <path d="M3 5h1v4H3zM5 4h1v6H5z" fill="#DFDFDF" />
      <path d="M9 5h1v4H9zM11 3h1v8h-1z" fill="currentColor" />
    </svg>
  );
}

export function Win95PcIcon({ size = 32 }: { readonly size?: 14 | 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="2" y="1" width="12" height="9" fill="#000" />
      <rect x="3" y="2" width="10" height="7" fill="#C0C0C0" />
      <rect x="4" y="3" width="8" height="5" fill="#008080" />
      <rect x="5" y="10" width="6" height="2" fill="#808080" />
      <rect x="1" y="12" width="14" height="3" fill="#000" />
      <rect x="2" y="13" width="12" height="1" fill="#DFDFDF" />
      <rect x="10" y="13" width="2" height="1" fill="#00A800" />
    </svg>
  );
}

export function Win95SettingsIcon({ size = 32 }: { readonly size?: 20 | 32 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="2" width="16" height="16" fill="#000" />
      <rect x="3" y="3" width="14" height="3" fill="#000080" />
      <rect x="3" y="6" width="14" height="11" fill="#C0C0C0" />
      <rect x="5" y="9" width="10" height="1" fill="#808080" />
      <rect x="5" y="10" width="10" height="1" fill="#FFF" />
      <rect x="7" y="8" width="3" height="4" fill="#000" />
      <rect x="5" y="14" width="10" height="1" fill="#808080" />
      <rect x="5" y="15" width="10" height="1" fill="#FFF" />
      <rect x="11" y="13" width="3" height="4" fill="#000" />
    </svg>
  );
}

export function Win95TrashIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="4" y="1" width="8" height="2" fill="#000" />
      <rect x="2" y="3" width="12" height="2" fill="#000" />
      <rect x="3" y="3" width="10" height="1" fill="#DFDFDF" />
      <rect x="3" y="5" width="10" height="10" fill="#000" />
      <rect x="4" y="6" width="8" height="8" fill="#C0C0C0" />
      <rect x="5" y="7" width="1" height="6" fill="#808080" />
      <rect x="7" y="7" width="2" height="6" fill="#808080" />
      <rect x="10" y="7" width="1" height="6" fill="#808080" />
    </svg>
  );
}

export function Win95MenuEncodeIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" shapeRendering="crispEdges" aria-hidden="true" className="shrink-0">
      <rect x="1" y="2" width="14" height="16" fill="#000" />
      <rect x="2" y="3" width="12" height="14" fill="#FFF" />
      <rect x="3" y="4" width="5" height="5" fill="#FF0000" />
      <rect x="8" y="4" width="5" height="5" fill="#FFFF00" />
      <rect x="3" y="9" width="5" height="5" fill="#0000FF" />
      <rect x="8" y="9" width="5" height="5" fill="#00A800" />
      <rect x="3" y="15" width="10" height="1" fill="#808080" />
      <path d="M16 1h3v3h-1v1h-1v1h-1v1h-1v1h-1v1h-1v1h-1v1h-1v1H9v-2h1V9h1V8h1V7h1V6h1V5h1V4h1V3h1V2h-1z" fill="#000" />
      <path d="M16 2h2v2h-1v1h-1v1h-1v1h-1v1h-1v1h-1v1h-1v-1h1V7h1V6h1V5h1V4h1V3h1z" fill="#FFFF00" />
    </svg>
  );
}

export function Win95MenuDecodeIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" shapeRendering="crispEdges" aria-hidden="true" className="shrink-0">
      <rect x="1" y="2" width="18" height="13" fill="#000" />
      <rect x="2" y="3" width="16" height="11" fill="#C0C0C0" />
      <rect x="3" y="4" width="14" height="9" fill="#003322" />
      <path d="M4 8h2V6h1v6h1V5h1v7h1V6h1v4h1V7h1v2h3v1h-4V8h-1v3h-1V7H9v6H8V6H7v7H6V7H4z" fill="#00FF00" />
      <rect x="6" y="15" width="8" height="1" fill="#808080" />
      <rect x="4" y="16" width="12" height="2" fill="#000" />
      <rect x="5" y="17" width="10" height="1" fill="#DFDFDF" />
    </svg>
  );
}

export function Win95MenuAdjustIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" shapeRendering="crispEdges" aria-hidden="true" className="shrink-0">
      <rect x="1" y="2" width="18" height="16" fill="#000" />
      <rect x="2" y="3" width="16" height="14" fill="#C0C0C0" />
      <rect x="3" y="4" width="3" height="7" fill="#FFFF00" />
      <rect x="6" y="4" width="3" height="7" fill="#00FFFF" />
      <rect x="9" y="4" width="3" height="7" fill="#00FF00" />
      <rect x="12" y="4" width="3" height="7" fill="#FF00FF" />
      <rect x="15" y="4" width="2" height="7" fill="#FF0000" />
      <rect x="3" y="13" width="14" height="1" fill="#808080" />
      <rect x="3" y="14" width="14" height="1" fill="#FFF" />
      <rect x="9" y="12" width="3" height="4" fill="#000080" />
    </svg>
  );
}

export function Win95MenuAboutIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" shapeRendering="crispEdges" aria-hidden="true" className="shrink-0">
      <path d="M6 1h8v1h2v1h1v1h1v2h1v8h-1v2h-1v1h-1v1h-2v1H6v-1H4v-1H3v-1H2v-2H1V6h1V4h1V3h1V2h2z" fill="#000" />
      <path d="M6 2h8v1h2v1h1v2h1v8h-1v2h-1v1h-2v1H6v-1H4v-1H3v-2H2V6h1V4h1V3h2z" fill="#0000CC" />
      <rect x="9" y="5" width="2" height="2" fill="#FFF" />
      <rect x="9" y="9" width="2" height="6" fill="#FFF" />
      <rect x="8" y="9" width="1" height="1" fill="#FFF" />
      <rect x="7" y="14" width="6" height="1" fill="#FFF" />
    </svg>
  );
}

export function Win95MenuExitIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" shapeRendering="crispEdges" aria-hidden="true" className="shrink-0">
      <rect x="2" y="2" width="12" height="16" fill="#000" />
      <rect x="3" y="3" width="10" height="14" fill="#FFFF80" />
      <rect x="4" y="4" width="8" height="12" fill="#E6C200" />
      <path d="M10 9h5V7h1v1h1v1h1v2h-1v1h-1v1h-1v-2h-5z" fill="#000" />
      <path d="M11 10h5V9h1v2h-1v-1h-5z" fill="#FF3B30" />
    </svg>
  );
}

export function Win95TriUpIcon() {
  return (
    <svg width="7" height="4" viewBox="0 0 7 4" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="#000" d="M3 0h1v1H2v1H1v1H0v1h7V3H6V2H5V1H4z" />
    </svg>
  );
}

export function Win95TriDownIcon() {
  return (
    <svg width="7" height="4" viewBox="0 0 7 4" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="#000" d="M0 0h7v1H6v1H5v1H4v1H3V3H2V2H1V1H0z" />
    </svg>
  );
}

/** Authentic 7x7 pixel checkmark used in Windows 95 context menus. */
export function Win95MenuCheckIcon() {
  return (
    <svg width="7" height="7" viewBox="0 0 7 7" shapeRendering="crispEdges" aria-hidden="true" className="shrink-0">
      <path fill="currentColor" d="M0 2h1v3H0zM1 3h1v3H1zM2 4h1v3H2zM3 3h1v3H3zM4 2h1v3H4zM5 1h1v3H5zM6 0h1v3H6z" />
    </svg>
  );
}

/** Authentic 5x5 pixel radio bullet used in Windows 95 context menus. */
export function Win95MenuRadioIcon() {
  return (
    <svg width="5" height="5" viewBox="0 0 5 5" shapeRendering="crispEdges" aria-hidden="true" className="shrink-0">
      <path fill="currentColor" d="M1 0h3v1H1zM0 1h5v3H0zM1 4h3v1H1z" />
    </svg>
  );
}
