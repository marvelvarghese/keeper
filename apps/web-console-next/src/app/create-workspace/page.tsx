import type { Metadata } from "next";
import { CreateWorkspaceScreen } from "@/components/auth/create-workspace-screen";

export const metadata: Metadata = { title: "Create a workspace" };

export default function CreateWorkspacePage() {
  return <CreateWorkspaceScreen />;
}
