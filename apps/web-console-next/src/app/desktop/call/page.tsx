import type { Metadata } from "next";
import { CallPromptScreen } from "@/components/meetings/call-prompt-screen";

export const metadata: Metadata = { title: "Call noticed" };

/** The desktop app's corner prompt when it notices a call (keeper-meetings KG-20). */
export default function CallPromptPage() {
  return <CallPromptScreen />;
}
