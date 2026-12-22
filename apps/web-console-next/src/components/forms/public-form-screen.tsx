"use client";

// KA-7: /f/<slug>, a public form with no session. A centred 640px column:
// the title (30px semi-bold), the description, the questions, Submit, and
// the confirmation line afterwards; no sidebar, no app chrome but a faint
// "Made with Keeper" at the foot. It never shows a row: the routes it calls
// answer the form and "submitted", nothing else.

import * as React from "react";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import type { PublicForm } from "@saas/contracts/databases";
import { KeeperError } from "@saas/sdk";
import { useSession } from "@/lib/session";
import { appName } from "@/lib/app-config";
import { FormFields, type SubmitResult } from "./form-fields";

function failure(error: unknown): SubmitResult {
  if (error instanceof KeeperError) {
    const question =
      typeof error.details?.property === "string"
        ? error.details.property
        : undefined;
    if (error.status === 429)
      return {
        ok: false,
        message: "Too many answers just now. Try again in a minute.",
      };
    if (error.status === 410)
      return { ok: false, message: "This form is closed." };
    if (error.status === 422)
      return {
        ok: false,
        message: error.message || "Check this answer",
        question,
      };
  }
  return { ok: false, message: "Couldn't send your answer. Try again." };
}

export function PublicFormScreen() {
  const { slug } = useParams<{ slug: string }>();
  const { client } = useSession();
  const valid = typeof slug === "string" && /^[A-Za-z0-9_-]{24}$/.test(slug);
  const q = useQuery<PublicForm>({
    queryKey: ["public-form", slug],
    enabled: valid,
    retry: false,
    queryFn: () => client.databases.publicForm(slug),
  });
  const status = q.error instanceof KeeperError ? q.error.status : null;

  return (
    <main className="min-h-dvh bg-background px-4 py-12 text-foreground sm:py-20">
      <div className="mx-auto grid w-full max-w-[640px] gap-6">
        {!valid || status === 404 ? (
          <p className="text-sm text-muted-foreground">
            There is no form at this address.
          </p>
        ) : status === 410 ? (
          <p className="text-sm text-muted-foreground">This form is closed.</p>
        ) : q.isError ? (
          <p className="text-sm text-muted-foreground">
            Couldn&apos;t open this form. Try again in a moment.
          </p>
        ) : !q.data ? (
          <p className="text-sm text-faint">Loading…</p>
        ) : (
          <>
            <header className="grid gap-2">
              <h1 className="text-[30px] font-semibold leading-tight">
                {q.data.title}
              </h1>
              {q.data.description ? (
                <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                  {q.data.description}
                </p>
              ) : null}
            </header>
            <FormFields
              form={q.data}
              onSubmit={async (answers) => {
                try {
                  await client.databases.submitPublicForm(slug, { answers });
                  return { ok: true };
                } catch (error) {
                  return failure(error);
                }
              }}
            />
          </>
        )}
        <footer className="pt-10 text-center text-xs text-faint">
          <a href="/" className="hover:underline">
            Made with {appName()}
          </a>
        </footer>
      </div>
    </main>
  );
}
