import type { Metadata } from "next";
import type { PublicRecordingResponse } from "@saas/contracts/meetings";
import { RecordingPage } from "@/components/public/recording-page";
import { appName } from "@/lib/app-config";
import { askEdge } from "@/lib/edge-server";
import { publicRecordingPath, recordingView } from "@/lib/public-recording";

// KW-2: who is recording a meeting, and Stop, for the people in it. Rendered
// on the server and complete without script. The address is its key: it stays
// out of referrers and search indexes.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Recording",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function load(token: string): Promise<PublicRecordingResponse | null | "unknown"> {
  const path = publicRecordingPath(token);
  if (!path) return null;
  const res = await askEdge("GET", path).catch(() => null);
  if (res?.status === 404) return null;
  // Too many asking at once, or an outage: the page still offers Stop.
  if (!res?.ok) return "unknown";
  return ((await res.json()) as { data: PublicRecordingResponse }).data;
}

export default async function Page({ params, searchParams }: Props) {
  const { token } = await params;
  const now = Date.now();
  return <RecordingPage token={token} view={recordingView(await load(token), await searchParams, now)} app={appName()} now={now} />;
}
