import * as React from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import { BrandLockup, CoverArt } from "@/components/marketing/brand";

/**
 * Log in and sign up: the form in a calm column on the left, and on wide
 * screens a cover on the right holding one remembered page, which is the
 * thing Memorize is for.
 */
export function AuthShell({
  name,
  heading,
  sub,
  switchPrompt,
  switchLabel,
  switchHref,
  children,
}: {
  name: string;
  heading: string;
  sub: string;
  switchPrompt: string;
  switchLabel: string;
  switchHref: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mz mz-auth">
      <div className="mz-auth-side">
        <div>
          <BrandLockup name={name} />
        </div>
        <main className="mz-auth-body">
          <h1>{heading}</h1>
          <p className="mz-auth-sub">{sub}</p>
          <div className="mz-auth-form">{children}</div>
          <p className="mz-auth-switch">
            {switchPrompt} <Link href={switchHref}>{switchLabel}</Link>
          </p>
        </main>
      </div>
      <aside className="mz-auth-art" aria-hidden>
        <CoverArt seed={1} />
        <div className="mz-recall-card">
          <div className="mz-recall-path">
            <FileText size={14} /> Engineering / Decisions
          </div>
          <h2>Why we chose SQLite at the edge</h2>
          <p>
            One database per environment, <span className="mz-mark">migrations applied on merge</span>, and
            no interactive transactions, so every write is a single batch.
          </p>
          <p>Decided in March. Revisit when a workspace passes 10 GB.</p>
        </div>
        <p className="mz-recall-caption">
          The decision from March, the runbook from last year, the link someone shared once. Write it down
          once and find it when you need it.
        </p>
      </aside>
    </div>
  );
}
