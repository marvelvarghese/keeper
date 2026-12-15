import type { Metadata } from "next";
import { MeetingsScreen } from "@/components/meetings/meetings-screen";

export const metadata: Metadata = { title: "Meetings" };

export default function MeetingsPage() {
  return <MeetingsScreen />;
}
