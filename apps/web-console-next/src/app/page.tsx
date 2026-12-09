import { RootRedirect } from "@/components/auth/root-redirect";

// The app's root only redirects, so its title is the layout's default,
// "Keeper". Its server-rendered document still carries the app's name in
// <head>, which is what the deploy smoke test reads.
export default function RootPage() {
  return <RootRedirect />;
}
