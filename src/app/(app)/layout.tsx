import { Shell } from "@/components/shell";

// Every signed-in screen renders in the browser once the session is known, so there
// is no server-rendered content for Next to validate for instant navigation.
export const instant = false;

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <Shell>{children}</Shell>;
}
