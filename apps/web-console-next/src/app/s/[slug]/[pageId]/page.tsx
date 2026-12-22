import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicPage } from "@/components/public/public-page";
import { robotsFor } from "@/lib/public-page";
import { fetchPublicPage } from "@/lib/public-page-server";

// KS-10: a page below a published page, within its published tree.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug, pageId } = await params;
  const data = await fetchPublicPage(slug, pageId);
  return { title: data?.page.title || "Not found", robots: robotsFor(data), referrer: "no-referrer" };
}

export default async function PublishedSubPage({ params }: Params) {
  const { slug, pageId } = await params;
  const data = await fetchPublicPage(slug, pageId);
  if (!data) notFound();
  return <PublicPage data={data} />;
}
