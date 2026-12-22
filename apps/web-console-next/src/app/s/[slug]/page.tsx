import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicPage } from "@/components/public/public-page";
import { robotsFor } from "@/lib/public-page";
import { fetchPublicPage } from "@/lib/public-page-server";

// KS-10: a page published to the web, rendered on the server so a crawler gets
// the text and the owner's robots choice in the first HTML (design §2.3).
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const data = await fetchPublicPage(slug);
  return { title: data?.page.title || "Not found", robots: robotsFor(data), referrer: "no-referrer" };
}

export default async function PublishedPage({ params }: Params) {
  const { slug } = await params;
  const data = await fetchPublicPage(slug);
  if (!data) notFound();
  return <PublicPage data={data} />;
}
