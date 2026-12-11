import type { Metadata } from "next";
import { RootRedirect } from "@/components/auth/root-redirect";
import { Landing } from "@/components/marketing/landing";
import { appConfig, appName } from "@/lib/app-config";

export async function generateMetadata(): Promise<Metadata> {
  const name = appName(appConfig());
  return { title: { absolute: `${name}: pages for what your team needs to remember` } };
}

// Signed out: the landing page. Signed in: straight into the app (the landing
// is hidden before first paint and <RootRedirect> navigates). The server
// renders the landing either way, so the document carries the app's name in
// <head>, which is what the deploy smoke test reads.
export default function RootPage() {
  const config = appConfig();
  return (
    <>
      <Landing name={appName(config)} storagePrefix={config.storagePrefix} />
      <RootRedirect />
    </>
  );
}
