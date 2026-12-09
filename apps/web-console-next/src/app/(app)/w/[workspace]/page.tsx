import { redirect } from "next/navigation";
import { workspaceHomePath } from "@/lib/routes";

// A workspace's bare address is its Home.
export default async function WorkspacePage({ params }: { params: Promise<{ workspace: string }> }) {
  redirect(workspaceHomePath((await params).workspace));
}
