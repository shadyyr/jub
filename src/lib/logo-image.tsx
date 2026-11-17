import { ImageResponse } from "next/og";
import { LOGO_DATA_URI } from "./logo-data";

/**
 * Renders the logo as a square PNG.
 * `scale` is how much of the square the logo fills; `background` is omitted for transparent.
 */
export function logoImage(size: number, scale: number, background?: string) {
  const inner = Math.round(size * scale);
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", ...(background ? { background } : {}) }}>
        {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
        <img src={LOGO_DATA_URI} width={inner} height={inner} />
      </div>
    ),
    { width: size, height: size },
  );
}
