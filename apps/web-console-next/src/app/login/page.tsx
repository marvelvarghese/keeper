import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginScreen } from "@/components/auth/login-screen";

export const metadata: Metadata = { title: "Log in" };

export default function LoginPage() {
  // `useSearchParams` (the `next` address) wants a Suspense boundary.
  return (
    <Suspense>
      <LoginScreen />
    </Suspense>
  );
}
