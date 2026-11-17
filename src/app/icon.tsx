import { ImageResponse } from "next/og";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

// App icon: the wordmark's j on the dark app ground.
export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0f110d",
          color: "#93a6ff",
          fontSize: 317,
          fontWeight: 800,
          letterSpacing: -10,
        }}
      >
        j
      </div>
    ),
    size,
  );
}
