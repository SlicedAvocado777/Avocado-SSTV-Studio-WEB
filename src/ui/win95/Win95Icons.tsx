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
  if (size === 32) {
    return (
      <svg
        width="32"
        height="32"
        viewBox="0 0 32 32"
        shapeRendering="crispEdges"
        aria-hidden="true"
        className="shrink-0"
      >
        <path d="M4 2h24v1h-24zM3 3h1v1h-1zM28 3h1v1h-1zM2 4h1v1h-1zM29 4h1v1h-1zM2 5h1v1h-1zM6 5h20v1h-20zM29 5h1v1h-1zM2 6h1v1h-1zM5 6h1v1h-1zM26 6h1v1h-1zM29 6h1v1h-1zM2 7h1v1h-1zM5 7h1v1h-1zM26 7h1v1h-1zM29 7h1v1h-1zM2 8h1v1h-1zM5 8h1v1h-1zM26 8h1v1h-1zM29 8h1v1h-1zM2 9h1v1h-1zM5 9h1v1h-1zM26 9h1v1h-1zM29 9h1v1h-1zM2 10h1v1h-1zM5 10h1v1h-1zM26 10h1v1h-1zM29 10h1v1h-1zM2 11h1v1h-1zM5 11h1v1h-1zM26 11h1v1h-1zM29 11h1v1h-1zM2 12h1v1h-1zM5 12h1v1h-1zM26 12h1v1h-1zM29 12h1v1h-1zM2 13h1v1h-1zM5 13h1v1h-1zM26 13h1v1h-1zM29 13h1v1h-1zM2 14h1v1h-1zM5 14h1v1h-1zM26 14h1v1h-1zM29 14h1v1h-1zM2 15h1v1h-1zM5 15h1v1h-1zM26 15h1v1h-1zM29 15h1v1h-1zM2 16h1v1h-1zM5 16h1v1h-1zM26 16h1v1h-1zM29 16h1v1h-1zM2 17h1v1h-1zM5 17h1v1h-1zM26 17h1v1h-1zM29 17h1v1h-1zM2 18h1v1h-1zM5 18h1v1h-1zM26 18h1v1h-1zM29 18h1v1h-1zM2 19h1v1h-1zM5 19h1v1h-1zM26 19h1v1h-1zM29 19h1v1h-1zM2 20h1v1h-1zM5 20h1v1h-1zM26 20h1v1h-1zM29 20h1v1h-1zM2 21h1v1h-1zM6 21h20v1h-20zM29 21h1v1h-1zM2 22h1v1h-1zM29 22h1v1h-1zM2 23h1v1h-1zM29 23h1v1h-1zM3 24h1v1h-1zM28 24h1v1h-1zM4 25h24v1h-24zM9 26h1v1h-1zM22 26h1v1h-1zM8 27h1v1h-1zM23 27h1v1h-1zM8 28h1v1h-1zM23 28h1v1h-1zM7 29h18v1h-18z" fill="#000000" />
        <path d="M4 4h24v1h-24zM4 5h2v1h-2zM26 5h2v1h-2zM4 6h1v1h-1zM27 6h1v1h-1zM4 7h1v1h-1zM27 7h1v1h-1zM4 8h1v1h-1zM27 8h1v1h-1zM4 9h1v1h-1zM27 9h1v1h-1zM4 10h1v1h-1zM27 10h1v1h-1zM4 11h1v1h-1zM27 11h1v1h-1zM4 12h1v1h-1zM27 12h1v1h-1zM4 13h1v1h-1zM27 13h1v1h-1zM4 14h1v1h-1zM27 14h1v1h-1zM4 15h1v1h-1zM27 15h1v1h-1zM4 16h1v1h-1zM27 16h1v1h-1zM4 17h1v1h-1zM27 17h1v1h-1zM4 18h1v1h-1zM27 18h1v1h-1zM4 19h1v1h-1zM27 19h1v1h-1zM4 20h1v1h-1zM27 20h1v1h-1zM4 21h2v1h-2zM26 21h2v1h-2zM4 22h2v1h-2zM27 22h1v1h-1zM4 23h21v1h-21zM27 23h1v1h-1z" fill="#33353D" />
        <path d="M4 3h24v1h-24zM3 4h1v1h-1zM3 5h1v1h-1zM3 6h1v1h-1zM3 7h1v1h-1zM3 8h1v1h-1zM3 9h1v1h-1zM3 10h1v1h-1zM3 11h1v1h-1zM3 12h1v1h-1zM3 13h1v1h-1zM3 14h1v1h-1zM3 15h1v1h-1zM3 16h1v1h-1zM3 17h1v1h-1zM3 18h1v1h-1zM3 19h1v1h-1zM3 20h1v1h-1zM3 21h1v1h-1zM3 22h1v1h-1zM3 23h1v1h-1z" fill="#5A5E6B" />
        <path d="M28 4h1v1h-1zM28 5h1v1h-1zM28 6h1v1h-1zM28 7h1v1h-1zM28 8h1v1h-1zM28 9h1v1h-1zM28 10h1v1h-1zM28 11h1v1h-1zM28 12h1v1h-1zM28 13h1v1h-1zM28 14h1v1h-1zM28 15h1v1h-1zM28 16h1v1h-1zM28 17h1v1h-1zM28 18h1v1h-1zM28 19h1v1h-1zM28 20h1v1h-1zM28 21h1v1h-1zM28 22h1v1h-1zM28 23h1v1h-1zM4 24h24v1h-24z" fill="#202228" />
        <path d="M12 7h3v1h-3zM10 8h2v1h-2zM14 8h2v1h-2zM10 9h1v1h-1zM15 9h2v1h-2zM10 10h1v1h-1zM16 10h2v1h-2zM11 11h1v1h-1zM17 11h2v1h-2zM11 12h1v1h-1zM18 12h2v1h-2zM11 13h1v1h-1zM19 13h1v1h-1zM11 14h1v1h-1zM20 14h1v1h-1zM11 15h1v1h-1zM20 15h1v1h-1zM11 16h1v1h-1zM20 16h1v1h-1zM12 17h1v1h-1zM19 17h2v1h-2zM12 18h2v1h-2zM18 18h1v1h-1zM13 19h5v1h-5z" fill="#1E5C24" />
        <path d="M6 6h3v1h-3zM6 7h3v1h-3zM6 8h3v1h-3zM6 9h3v1h-3zM6 11h3v1h-3zM6 12h3v1h-3zM6 13h3v1h-3zM6 14h3v1h-3zM6 15h3v1h-3zM6 16h3v1h-3zM24 17h2v1h-2z" fill="#DFDFDF" />
        <path d="M21 6h3v1h-3zM21 7h3v1h-3zM21 8h3v1h-3zM21 9h3v1h-3zM21 11h3v1h-3zM21 12h3v1h-3zM21 13h3v1h-3zM21 14h3v1h-3zM21 15h3v1h-3zM21 16h3v1h-3z" fill="#CC0000" />
        <path d="M12 8h2v1h-2zM14 9h1v1h-1zM15 10h1v1h-1zM16 11h1v1h-1zM17 12h1v1h-1zM18 13h1v1h-1zM12 14h1v1h-1zM18 14h2v1h-2zM12 15h1v1h-1zM18 15h2v1h-2zM12 16h2v1h-2zM17 16h3v1h-3zM13 17h6v1h-6zM14 18h4v1h-4z" fill="#C8EC78" />
        <path d="M9 27h14v1h-14zM9 28h14v1h-14z" fill="#2A2C33" />
        <path d="M24 6h2v1h-2zM24 7h2v1h-2zM24 8h2v1h-2zM24 9h2v1h-2zM24 11h2v1h-2zM24 12h2v1h-2zM24 13h2v1h-2zM24 14h2v1h-2zM24 15h2v1h-2zM24 16h2v1h-2zM6 17h3v1h-3z" fill="#0000CC" />
        <path d="M9 6h3v1h-3zM9 7h3v1h-3zM9 8h1v1h-1zM9 9h1v1h-1zM9 10h1v1h-1zM9 11h2v1h-2zM9 12h2v1h-2zM9 13h2v1h-2zM9 14h2v1h-2zM9 15h2v1h-2zM9 16h2v1h-2z" fill="#E6D800" />
        <path d="M6 22h19v1h-19z" fill="#525560" />
        <path d="M18 6h3v1h-3zM18 7h3v1h-3zM18 8h3v1h-3zM18 9h3v1h-3zM18 10h2v1h-2zM19 11h2v1h-2zM20 12h1v1h-1zM20 13h1v1h-1z" fill="#C800C8" />
        <path d="M11 9h3v1h-3zM11 10h4v1h-4zM12 11h4v1h-4zM12 12h2v1h-2zM12 13h1v1h-1z" fill="#E0F79A" />
        <path d="M14 12h3v1h-3zM13 13h1v1h-1zM17 13h1v1h-1zM13 14h1v1h-1zM17 14h1v1h-1zM13 15h1v1h-1zM17 15h1v1h-1zM14 16h3v1h-3z" fill="#6B3A14" />
        <path d="M10 26h12v1h-12z" fill="#4E515C" />
        <path d="M22 18h1v1h-1zM25 18h1v1h-1zM18 19h1v1h-1zM22 19h1v1h-1zM25 19h1v1h-1zM18 20h1v1h-1zM22 20h4v1h-4z" fill="#111113" />
        <path d="M15 6h3v1h-3zM15 7h3v1h-3zM16 8h2v1h-2zM17 9h1v1h-1z" fill="#00C400" />
        <path d="M10 18h2v1h-2zM10 19h3v1h-3zM10 20h4v1h-4z" fill="#FFFFFF" />
        <path d="M19 18h3v1h-3zM19 19h3v1h-3zM19 20h3v1h-3z" fill="#FF3B30" />
        <path d="M15 13h2v1h-2zM15 14h2v1h-2zM14 15h3v1h-3z" fill="#8A4B1A" />
        <path d="M6 18h1v1h-1zM9 18h1v1h-1zM6 19h1v1h-1zM9 19h1v1h-1zM6 20h3v1h-3z" fill="#001B44" />
        <path d="M20 10h2v1h-2zM23 18h2v1h-2zM23 19h2v1h-2z" fill="#FFFF00" />
        <path d="M9 17h3v1h-3zM21 17h3v1h-3z" fill="#181818" />
        <path d="M7 18h2v1h-2zM7 19h2v1h-2zM9 20h1v1h-1z" fill="#00FFFF" />
        <path d="M6 10h2v1h-2zM22 10h2v1h-2z" fill="#00FF00" />
        <path d="M14 20h4v1h-4z" fill="#3B0066" />
        <path d="M12 6h3v1h-3z" fill="#00B8C8" />
        <path d="M26 22h1v1h-1zM25 23h2v1h-2z" fill="#E69A28" />
        <path d="M24 10h2v1h-2z" fill="#FF00FF" />
        <path d="M14 13h1v1h-1zM14 14h1v1h-1z" fill="#C88240" />
        <path d="M8 10h1v1h-1z" fill="#FF0000" />
        <path d="M25 22h1v1h-1z" fill="#FFE680" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M2 0h10v1h-10zM1 1h1v1h-1zM12 1h1v1h-1zM0 2h1v1h-1zM13 2h1v1h-1zM0 3h1v1h-1zM13 3h1v1h-1zM0 4h1v1h-1zM13 4h1v1h-1zM0 5h1v1h-1zM13 5h1v1h-1zM0 6h1v1h-1zM13 6h1v1h-1zM0 7h1v1h-1zM13 7h1v1h-1zM0 8h1v1h-1zM13 8h1v1h-1zM0 9h1v1h-1zM13 9h1v1h-1zM1 10h1v1h-1zM12 10h1v1h-1zM2 11h10v1h-10zM3 12h1v1h-1zM10 12h1v1h-1zM3 13h8v1h-8z" fill="#000000" />
      <path d="M12 2h1v1h-1zM12 3h1v1h-1zM12 4h1v1h-1zM12 5h1v1h-1zM12 6h1v1h-1zM12 7h1v1h-1zM12 8h1v1h-1zM2 9h11v1h-11zM2 10h9v1h-9z" fill="#33353D" />
      <path d="M4 2h3v1h-3zM3 3h1v1h-1zM7 3h2v1h-2zM3 4h1v1h-1zM9 4h1v1h-1zM4 5h1v1h-1zM10 5h1v1h-1zM4 6h1v1h-1zM10 6h1v1h-1zM5 7h1v1h-1zM9 7h2v1h-2zM6 8h4v1h-4z" fill="#1E5C24" />
      <path d="M2 1h10v1h-10zM1 2h1v1h-1zM1 3h1v1h-1zM1 4h1v1h-1zM1 5h1v1h-1zM1 6h1v1h-1zM1 7h1v1h-1zM1 8h1v1h-1zM1 9h1v1h-1z" fill="#5A5E6B" />
      <path d="M4 3h3v1h-3zM4 4h5v1h-5zM5 5h1v1h-1zM8 5h2v1h-2zM5 6h1v1h-1zM8 6h2v1h-2zM6 7h3v1h-3z" fill="#D8F288" />
      <path d="M2 2h2v1h-2zM2 3h1v1h-1zM2 4h1v1h-1zM2 5h2v1h-2zM2 6h2v1h-2zM2 7h2v1h-2z" fill="#DFDFDF" />
      <path d="M10 2h2v1h-2zM10 3h2v1h-2zM10 4h2v1h-2zM11 5h1v1h-1zM11 6h1v1h-1zM11 7h1v1h-1z" fill="#CC0000" />
      <path d="M4 12h6v1h-6z" fill="#4E515C" />
      <path d="M6 5h2v1h-2zM6 6h2v1h-2z" fill="#8A4B1A" />
      <path d="M8 2h2v1h-2zM9 3h1v1h-1z" fill="#C800C8" />
      <path d="M2 8h2v1h-2z" fill="#001B44" />
      <path d="M4 8h2v1h-2z" fill="#FFFFFF" />
      <path d="M10 8h2v1h-2z" fill="#181818" />
      <path d="M7 2h1v1h-1z" fill="#00C400" />
      <path d="M4 7h1v1h-1z" fill="#E6D800" />
      <path d="M11 10h1v1h-1z" fill="#FFB82E" />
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
  if (size === 32) {
    return (
      <svg
        width="32"
        height="32"
        viewBox="0 0 32 32"
        shapeRendering="crispEdges"
        aria-hidden="true"
        className="shrink-0"
      >
        {/* 3D CRT Monitor (beige/silver Win95 chassis with top-left highlight & right depth) */}
        <path d="M7 2h17v1h2v13h-1v1H7v-1H6V3h1z" fill="#000" />
        <rect x="7" y="3" width="16" height="13" fill="#C0C0C0" />
        <rect x="7" y="3" width="16" height="1" fill="#FFF" />
        <rect x="7" y="4" width="1" height="12" fill="#FFF" />
        <rect x="8" y="4" width="14" height="1" fill="#DFDFDF" />
        <rect x="23" y="3" width="2" height="13" fill="#808080" />
        <rect x="23" y="4" width="1" height="11" fill="#C0C0C0" />
        <rect x="8" y="15" width="15" height="1" fill="#808080" />

        {/* Recessed 3D CRT screen (teal desktop glass + cyan reflection glare) */}
        <rect x="9" y="5" width="12" height="9" fill="#808080" />
        <rect x="10" y="6" width="11" height="8" fill="#000" />
        <rect x="10" y="6" width="10" height="7" fill="#008080" />
        <rect x="10" y="13" width="11" height="1" fill="#FFF" />
        <rect x="20" y="6" width="1" height="8" fill="#FFF" />
        <path d="M11 7h3v1h-2v2h-1zM15 7h1v1h-1zM11 11h1v1h-1z" fill="#00FFFF" />
        <rect x="11" y="7" width="1" height="1" fill="#FFF" />
        {/* Monitor green power LED */}
        <rect x="19" y="15" width="2" height="1" fill="#00A800" />

        {/* Monitor swivel neck & pedestal */}
        <rect x="11" y="17" width="9" height="2" fill="#000" />
        <rect x="12" y="17" width="7" height="1" fill="#808080" />
        <rect x="12" y="18" width="6" height="1" fill="#C0C0C0" />

        {/* Horizontal Desktop PC Case (wide Win95 box with 3.5" floppy drive & vents) */}
        <path d="M4 19h23v1h2v6h-1v1H4v-1H3v-6h1z" fill="#000" />
        <rect x="4" y="20" width="22" height="6" fill="#DFDFDF" />
        <rect x="4" y="20" width="22" height="1" fill="#FFF" />
        <rect x="4" y="21" width="1" height="5" fill="#FFF" />
        <rect x="26" y="20" width="2" height="6" fill="#808080" />
        <rect x="26" y="21" width="1" height="4" fill="#C0C0C0" />
        <rect x="5" y="25" width="21" height="1" fill="#808080" />
        {/* Left cooling vents & power switch */}
        <rect x="6" y="22" width="5" height="1" fill="#808080" />
        <rect x="6" y="24" width="5" height="1" fill="#808080" />
        <rect x="12" y="22" width="2" height="2" fill="#C0C0C0" />
        <rect x="12" y="22" width="1" height="1" fill="#FFF" />
        {/* 3.5" Floppy drive bay + dark slot + green LED */}
        <rect x="16" y="21" width="8" height="3" fill="#C0C0C0" />
        <rect x="16" y="21" width="8" height="1" fill="#808080" />
        <rect x="17" y="22" width="6" height="1" fill="#000" />
        <rect x="19" y="23" width="2" height="1" fill="#808080" />
        <rect x="22" y="24" width="2" height="1" fill="#00A800" />

        {/* Classic 3D Win95 Keyboard in front */}
        <path d="M2 27h21v1h1v2h-1v1H2v-1H1v-2h1z" fill="#000" />
        <rect x="2" y="28" width="20" height="2" fill="#DFDFDF" />
        <rect x="2" y="28" width="20" height="1" fill="#FFF" />
        <rect x="22" y="28" width="1" height="2" fill="#808080" />
        <path d="M3 29h2v1H3zM6 29h2v1H6zM9 29h2v1H9zM12 29h2v1h-2zM15 29h2v1h-2zM18 29h3v1h-3z" fill="#808080" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="1" width="10" height="8" fill="#000" />
      <rect x="3" y="2" width="8" height="6" fill="#C0C0C0" />
      <rect x="3" y="2" width="8" height="1" fill="#FFF" />
      <rect x="4" y="3" width="6" height="4" fill="#008080" />
      <rect x="5" y="4" width="1" height="1" fill="#00FFFF" />
      <rect x="5" y="9" width="4" height="1" fill="#808080" />
      <rect x="1" y="10" width="12" height="3" fill="#000" />
      <rect x="2" y="11" width="10" height="1" fill="#DFDFDF" />
      <rect x="8" y="11" width="3" height="1" fill="#808080" />
      <rect x="9" y="12" width="2" height="1" fill="#00A800" />
    </svg>
  );
}

export function Win95SettingsIcon({ size = 32 }: { readonly size?: 20 | 32 }) {
  if (size === 32) {
    return (
      <svg
        width="32"
        height="32"
        viewBox="0 0 32 32"
        shapeRendering="crispEdges"
        aria-hidden="true"
        className="shrink-0"
      >
        {/* Classic Win95 Control Panel Yellow Folder */}
        <path d="M3 5h9v1h1v1h15v1h1v19h-1v1H3v-1H2V6h1z" fill="#000" />
        <path d="M3 6h9v1h1v1h15v19H3z" fill="#E6C200" />
        <rect x="3" y="6" width="9" height="1" fill="#FFFF80" />
        <rect x="3" y="7" width="1" height="20" fill="#FFFF80" />
        <rect x="4" y="8" width="24" height="1" fill="#FFFF80" />
        <rect x="4" y="9" width="24" height="1" fill="#C0A000" />
        <rect x="3" y="26" width="25" height="1" fill="#808000" />
        <rect x="27" y="8" width="1" height="19" fill="#808000" />
        {/* Inner front folder highlight */}
        <rect x="4" y="10" width="23" height="16" fill="#F0D858" />
        <rect x="4" y="10" width="23" height="1" fill="#FFFFA8" />

        {/* Left Tool: Win95 Hammer (authentic Control Panel folder emblem) */}
        <path d="M7 11h8v1h1v3h-1v1h-2v9h-3v-9H7v-1H6v-3h1z" fill="#000" />
        <rect x="7" y="12" width="8" height="3" fill="#C0C0C0" />
        <rect x="7" y="12" width="8" height="1" fill="#FFF" />
        <rect x="13" y="12" width="2" height="3" fill="#808080" />
        <rect x="7" y="14" width="8" height="1" fill="#808080" />
        <rect x="11" y="16" width="1" height="8" fill="#FFFF80" />
        <rect x="12" y="16" width="1" height="8" fill="#808000" />

        {/* Right Tool: Win95 Screwdriver (teal/blue handle + silver shaft) */}
        <path d="M19 11h4v1h1v5h-1v1h-1v7h-2v-7h-1v-1h-1v-5h1z" fill="#000" />
        <rect x="19" y="12" width="4" height="5" fill="#008080" />
        <rect x="19" y="12" width="2" height="5" fill="#00C0C0" />
        <rect x="20" y="12" width="1" height="4" fill="#00FFFF" />
        <rect x="22" y="12" width="1" height="5" fill="#004040" />
        <rect x="20" y="18" width="2" height="6" fill="#DFDFDF" />
        <rect x="21" y="18" width="1" height="6" fill="#808080" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* Compact 20x20 Start Menu Win95 Settings Folder + Tools */}
      <path d="M2 3h6v1h1v1h9v12H2z" fill="#000" />
      <path d="M3 4h5v1h1v1h8v10H3z" fill="#E6C200" />
      <rect x="3" y="4" width="5" height="1" fill="#FFFF80" />
      <rect x="3" y="6" width="14" height="1" fill="#FFFFA8" />
      <rect x="3" y="15" width="14" height="1" fill="#808000" />
      {/* Mini hammer */}
      <path d="M5 7h5v3H8v5H6v-5H5z" fill="#000" />
      <rect x="5" y="8" width="4" height="1" fill="#FFF" />
      <rect x="7" y="10" width="1" height="4" fill="#808000" />
      {/* Mini screwdriver */}
      <path d="M12 7h3v4h-1v4h-1v-4h-1z" fill="#000" />
      <rect x="12" y="8" width="2" height="2" fill="#00C0C0" />
      <rect x="13" y="11" width="1" height="3" fill="#DFDFDF" />
    </svg>
  );
}

export function Win95TrashIcon() {
  return (
    <svg
      width="32"
      height="32"
      viewBox="0 0 32 32"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* Classic Win95 Recycle Bin: 3D tapered light-gray basket with open rim & green recycling emblem */}
      <path
        d="M8 3h16v1h2v1h1v4h-1v6h-1v6h-1v6h-1v2h-2v1H11v-1H9v-2H8v-6H7v-6H6V9H5V5h1V4h2z"
        fill="#000"
      />
      {/* Open oval rim & recessed dark interior */}
      <path d="M8 4h16v1h2v2h-2v1H8V7H6V5h2z" fill="#DFDFDF" />
      <rect x="8" y="4" width="16" height="1" fill="#FFF" />
      <path d="M8 5h16v2H8z" fill="#808080" />
      <rect x="10" y="5" width="12" height="1" fill="#404040" />
      <rect x="7" y="7" width="18" height="1" fill="#FFF" />

      {/* Tapered cylindrical metallic/wire basket body */}
      <path d="M6 8h20v1h-1v6h-1v6h-1v6h-2v2H11v-2H9v-6H8v-6H7V9H6z" fill="#C0C0C0" />
      {/* Left specular highlight & right cylindrical shading */}
      <path d="M7 9h3v6H8v-6zM8 15h2v6H9v-6zM9 21h2v6h-1v-6z" fill="#FFF" />
      <path d="M10 9h2v19h-1v-1h-1z" fill="#DFDFDF" />
      <path d="M22 9h3v6h-1v6h-1v6h-2v1h-1V9z" fill="#808080" />
      <path d="M20 9h2v19h-2z" fill="#A0A0A0" />

      {/* Subtle vertical basket ribs */}
      <rect x="9" y="9" width="1" height="18" fill="#808080" />
      <rect x="22" y="9" width="1" height="17" fill="#404040" />
      <rect x="10" y="27" width="12" height="1" fill="#808080" />
      <rect x="11" y="28" width="10" height="1" fill="#DFDFDF" />

      {/* Iconic Win95 Green Recycling 3-Arrow Emblem on front */}
      {/* Top arrow */}
      <path d="M14 12h4v1h1v2h-2v-1h-3z" fill="#008000" />
      <path d="M15 12h2v1h1v1h-1v-1h-2z" fill="#00C800" />
      {/* Left upward arrow */}
      <path d="M11 16h2v-1h1v2h-1v2h1v2h-2v-1h-1z" fill="#008000" />
      <path d="M12 16h1v3h-1z" fill="#00C800" />
      {/* Right downward-to-left arrow */}
      <path d="M19 16h2v4h-1v1h-5v-2h4z" fill="#008000" />
      <path d="M19 17h1v2h-4v1h3v-1h1z" fill="#00C800" />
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

export function Win95MenuGitHubIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" shapeRendering="crispEdges" aria-hidden="true" className="shrink-0">
      <path d="M6 1h8v1h2v1h1v1h1v2h1v8h-1v2h-1v1h-1v1h-2v1H6v-1H4v-1H3v-1H2v-2H1V6h1V4h1V3h1V2h2z" fill="#000" />
      <path d="M6 2h4v1H6zM4 3h2v1H4zM3 4h1v2H3zM2 6h1v3H2z" fill="#808080" />
      <path
        d="M6 5h2v1h1v1h2V6h1V5h2v2h1v4h-1v1h-2v1h-1v1h1v4H7v-3H6v-1H5v-1H4v-1h2v1h1v1h1v-1H7v-1H6v-1H5V7h1z"
        fill="#FFF"
      />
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
