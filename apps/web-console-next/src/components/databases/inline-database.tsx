"use client";

// KD-10: a database inside a page, as a block. Its title links to the
// database page; below it the view bar and the view, the table capped at ten
// rows with "Load more". Deleting the block keeps the database: it stays a
// child page of the host page.

import * as React from "react";
import Link from "next/link";
import { Table2 } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { pagePath } from "@/lib/routes";
import { useDatabase } from "./use-database";
import { DatabaseView } from "./database-view";

export default function InlineDatabase({ databaseId, viewId, editable }: { databaseId: string; viewId: string; editable: boolean }) {
  const { workspace } = useFrame();
  const db = useDatabase(workspace.id, databaseId);
  if (!/^pg_[0-9a-f]{32}$/.test(databaseId)) return <p className="text-sm text-faint">A database that no longer exists</p>;
  if (db.isError) return <p className="text-sm text-faint">This database isn&apos;t available.</p>;
  return (
    <div contentEditable={false} className="w-full select-text py-1" data-inline-database="">
      <Link
        href={pagePath(workspace.slug, databaseId)}
        className="mb-1 inline-flex items-center gap-1.5 text-base font-semibold text-foreground no-underline hover:underline"
      >
        {db.data?.icon ? <span aria-hidden>{db.data.icon}</span> : <Table2 className="h-4 w-4 text-muted-foreground" aria-hidden />}
        {db.data?.title || "Untitled"}
      </Link>
      <DatabaseView
        orgId={workspace.id}
        slug={workspace.slug}
        databaseId={databaseId}
        editable={editable}
        inline
        initialViewId={viewId || undefined}
      />
    </div>
  );
}
