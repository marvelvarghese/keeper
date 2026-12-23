import { askEdge } from "@/lib/edge-server";
import { publicRecordingPath } from "@/lib/public-recording";

// KW-2: the Stop form of a recording's page. A form's POST and not a link, so
// nothing that merely opens addresses (a chat's preview, a scanner) stops
// a recording. Then back to the page, which asks the server how it stands.
export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const path = publicRecordingPath(token, true);
  if (!path) return new Response("Not found", { status: 404 });
  const done = await askEdge("POST", path).then(
    // 404: over already, which the page says.
    (res) => res.ok || res.status === 404,
    () => false,
  );
  // Relative: behind the Worker the request's own address may not be the visitor's.
  return new Response(null, { status: 303, headers: { location: `/r/${token}${done ? "" : "?failed=1"}`, "cache-control": "no-store" } });
}
