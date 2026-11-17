import { logoImage } from "@/lib/logo-image";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

// Browser tab icon: the logo on a transparent ground.
export default function Icon() {
  return logoImage(512, 1);
}
