import type { Metadata } from "next";
import { QuickNoteScreen } from "@/components/quick-note/quick-note-screen";

export const metadata: Metadata = { title: "Quick note" };

/** The quick note (keeper-offline KN-6): the desktop app's Cmd/Ctrl+Shift+K window, and a page in any browser. */
export default function QuickNotePage() {
  return <QuickNoteScreen />;
}
