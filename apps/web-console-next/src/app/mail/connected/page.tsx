import type { Metadata } from "next";
import { MailConnectedScreen } from "@/components/settings/mail-connected-screen";

export const metadata: Metadata = { title: "Connecting your mail", referrer: "no-referrer" };

/** Where Google's or Microsoft's consent to send returns (keeper-followup KX-3). */
export default function MailConnectedPage() {
  return <MailConnectedScreen />;
}
