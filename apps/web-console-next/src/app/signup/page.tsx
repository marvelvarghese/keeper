import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginScreen } from "@/components/auth/login-screen";

export const metadata: Metadata = { title: "Sign up" };

export default function SignupPage() {
  // `useSearchParams` (the `next` address) wants a Suspense boundary.
  return (
    <Suspense>
      <LoginScreen mode="signup" />
    </Suspense>
  );
}
