import type { Metadata } from "next";
import { LibraryScreen } from "@/components/library/library-screen";

export const metadata: Metadata = { title: "All pages" };

export default function AllPagesPage() {
  return <LibraryScreen />;
}
