import { logoImage } from "@/lib/logo-image";

// Android adaptive icon: the logo sits inside the safe zone so no launcher shape crops it.
export function GET() {
  return logoImage(512, 0.66, "#111110");
}
