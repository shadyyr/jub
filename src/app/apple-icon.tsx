import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

// App icon: the wordmark's J on the dark app ground.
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
          fontSize: 111,
          fontWeight: 800,
          letterSpacing: -3,
        }}
      >
        J
      </div>
    ),
    size,
  );
}
