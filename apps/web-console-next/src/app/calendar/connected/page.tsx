import type { Metadata } from "next";
import { CalendarConnectedScreen } from "@/components/settings/calendar-connected-screen";

export const metadata: Metadata = { title: "Connecting your calendar", referrer: "no-referrer" };

/** Where Google's consent returns (keeper-meetings KG-15): finish connecting the member's calendar. */
export default function CalendarConnectedPage() {
  return <CalendarConnectedScreen />;
}
