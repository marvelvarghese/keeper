import type { Metadata } from "next";
import { GithubConnectedScreen } from "@/components/settings/github-connected-screen";

export const metadata: Metadata = { title: "Connecting GitHub", referrer: "no-referrer" };

/** Where GitHub's App install returns (KU-9): finish the connection as the member who started it. */
export default function GithubConnectedPage() {
  return <GithubConnectedScreen />;
}
