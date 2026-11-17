import { logoImage } from "@/lib/logo-image";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

// iOS home-screen icon. iOS fills transparency with black, so give it the app ground.
export default function Icon() {
  return logoImage(180, 0.8, "#111110");
}
