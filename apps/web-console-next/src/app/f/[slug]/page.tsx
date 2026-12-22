import type { Metadata } from "next";
import { PublicFormScreen } from "@/components/forms/public-form-screen";

// KA-7: a public form. The address is its key: keep it out of referrers and
// search indexes.
export const metadata: Metadata = {
  title: "Form",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function PublicFormPage() {
  return <PublicFormScreen />;
}
