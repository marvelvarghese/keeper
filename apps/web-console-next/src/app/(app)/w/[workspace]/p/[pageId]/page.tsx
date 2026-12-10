import type { Metadata } from "next";
import { PageScreen } from "@/components/pages/page-screen";

// The tab's title becomes the page's own once it has loaded.
export const metadata: Metadata = { title: "Page" };

export default async function PageRoute({ params }: { params: Promise<{ pageId: string }> }) {
  const { pageId } = await params;
  return <PageScreen pageId={decodeURIComponent(pageId)} />;
}
