"use client";

import { useQuery } from "@tanstack/react-query";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

/** KU-6: the workspace's Slack channels. */
export function useSlackChannels(orgId: string) {
  const { client } = useSession();
  return useQuery({ queryKey: qk.slackDestinations(orgId), queryFn: async () => (await client.slack.list(orgId)).destinations });
}
