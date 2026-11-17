import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Jub",
    short_name: "Jub",
    description: "Food diary and workout log.",
    start_url: "/food",
    display: "standalone",
    background_color: "#0f110d",
    theme_color: "#0f110d",
    icons: [
      { src: "/icon", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
