"use client";

import * as React from "react";
import type { PublicRow } from "@saas/contracts/databases";
import { LineWords } from "@/components/phone/page-line";

const INITIALS = ["M", "T", "W", "T", "F", "S", "S"];

/**
 * A month on a phone (keeper-phones KZ-21): a day is a square, tinted when it
 * has rows, and the rows of the chosen day are under the month.
 */
export function PhoneMonth({ weeks, month, today, rowsOf, dayOf, drawRow }: { weeks: readonly (readonly string[])[]; month: number; today: string; rowsOf: (day: string) => readonly PublicRow[]; /** The day of the month, and which month, of a day of the grid. */ dayOf: (day: string) => { date: number; month: number }; drawRow: (row: PublicRow, className: string, children: React.ReactNode) => React.ReactNode }) {
  const [chosen, setChosen] = React.useState(today);
  const inMonth = (day: string) => dayOf(day).month === month;
  const shown = inMonth(chosen) ? chosen : (weeks.flat().find((d) => inMonth(d) && rowsOf(d).length > 0) ?? "");
  const rows = shown ? rowsOf(shown) : [];
  return (
    <div>
      <div className="db-month" role="group" aria-label="Days">
        {INITIALS.map((letter, i) => (
          <small key={i} aria-hidden>
            {letter}
          </small>
        ))}
        {weeks.flat().map((day) => {
          if (!inMonth(day)) return <span key={day} />;
          const count = rowsOf(day).length;
          return (
            <button key={day} type="button" data-has={count > 0 ? "" : undefined} aria-pressed={day === shown} aria-current={day === today ? "date" : undefined} aria-label={`${dayOf(day).date}${count > 0 ? `, ${count} ${count === 1 ? "row" : "rows"}` : ""}`} onClick={() => setChosen(day)}>
              {dayOf(day).date}
            </button>
          );
        })}
      </div>
      {rows.length > 0 ? (
        <ul className="lines mt-3">
          {rows.map((row) => (
            <li key={row.id}>{drawRow(row, "line-in", <LineWords title={row.title || "Untitled"} faint={!row.title} />)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
