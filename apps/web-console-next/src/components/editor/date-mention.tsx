"use client";

import * as React from "react";
import { createReactInlineContentSpec } from "@blocknote/react";
import { DATE_MENTION_INLINE_CONFIG } from "@saas/blocks/schema";
import { REMINDER_OFFSETS, localReminderDueAt, parseReminder, serializeReminder, type ReminderOffset } from "@saas/blocks/reminders";
import { Bell } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { REMINDER_OFFSET_LABELS, formatMentionDate, isoDay, mentionDate, newReminderId } from "@/lib/date-mention";
import { useEditorPage } from "./editor-page-context";

// A date in a line of text (KB-7): "Friday 3:00 PM" in a faint accent, a bell
// when a reminder is set. Clicking it opens the picker: the date, a time,
// and "Remind me". A reminder is its setter's alone: someone else sees the
// bell but cannot change or remove it (the server keeps only reminders a
// person set for themself).

export const DateMentionInline = createReactInlineContentSpec(DATE_MENTION_INLINE_CONFIG, {
  render: function DateMentionRender({ inlineContent, updateInlineContent, editor }) {
    const { date, includeTime, reminder: rawReminder } = inlineContent.props;
    const me = useEditorPage().userId;
    const reminder = parseReminder(rawReminder);
    const editable = editor.isEditable;
    const [open, setOpen] = React.useState(false);
    const mine = !reminder || reminder.userId === me;

    const write = (next: { date: string; includeTime: boolean; offset: ReminderOffset | "" }) => {
      let reminderJson = rawReminder;
      if (mine) {
        if (next.offset === "" || !me) reminderJson = "";
        else {
          const dueAt = localReminderDueAt(next.date, next.includeTime, next.offset);
          reminderJson = dueAt ? serializeReminder({ id: reminder?.id ?? newReminderId(), offset: next.offset, userId: me, dueAt }) : "";
        }
      }
      updateInlineContent({
        type: "dateMention",
        props: { date: next.date, endDate: "", includeTime: next.includeTime, reminder: reminderJson },
      });
    };

    return (
      <Popover open={open && editable} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <span
            contentEditable={false}
            data-date-mention={date}
            onClick={() => editable && setOpen(true)}
            className={cn("inline-flex items-center gap-0.5 rounded-[3px] px-0.5 text-accent-foreground/80", editable && "cursor-pointer hover:bg-hover")}
          >
            {formatMentionDate(date, includeTime)}
            {reminder ? <Bell className="h-3 w-3" aria-label="Reminder set" /> : null}
          </span>
        </PopoverAnchor>
        <PopoverContent align="start" onOpenAutoFocus={(e) => e.preventDefault()}>
          {open ? (
            <DatePicker
              date={date}
              includeTime={includeTime}
              offset={reminder?.offset ?? ""}
              canRemind={mine && Boolean(me)}
              onChange={write}
              onDone={() => setOpen(false)}
            />
          ) : null}
        </PopoverContent>
      </Popover>
    );
  },
});

function DatePicker(props: {
  date: string;
  includeTime: boolean;
  offset: ReminderOffset | "";
  canRemind: boolean;
  onChange: (next: { date: string; includeTime: boolean; offset: ReminderOffset | "" }) => void;
  onDone: () => void;
}) {
  const at = mentionDate(props.date) ?? new Date();
  const day = isoDay(at);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const emit = (dayValue: string, withTime: boolean, timeValue: string, offset: ReminderOffset | "") => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dayValue)) return;
    const next = withTime ? new Date(`${dayValue}T${timeValue || "09:00"}`).toISOString() : dayValue;
    props.onChange({ date: next, includeTime: withTime, offset });
  };
  return (
    <div className="flex w-64 flex-col gap-2 p-2 text-sm" onKeyDown={(e) => e.key === "Escape" && props.onDone()}>
      <input
        type="date"
        aria-label="Date"
        value={day}
        onChange={(e) => emit(e.target.value, props.includeTime, time, props.offset)}
        className="h-7 rounded-[4px] border border-border bg-transparent px-2"
      />
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={props.includeTime} onChange={(e) => emit(day, e.target.checked, time, props.offset)} /> Include a time
      </label>
      {props.includeTime ? (
        <input type="time" aria-label="Time" value={time} onChange={(e) => emit(day, true, e.target.value, props.offset)} className="h-7 rounded-[4px] border border-border bg-transparent px-2" />
      ) : null}
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Remind me
        <select
          value={props.offset}
          disabled={!props.canRemind}
          onChange={(e) => emit(day, props.includeTime, time, e.target.value as ReminderOffset | "")}
          className="h-7 rounded-[4px] border border-border bg-transparent px-1 text-sm text-foreground disabled:opacity-60"
        >
          <option value="">No reminder</option>
          {REMINDER_OFFSETS.map((o) => (
            <option key={o} value={o}>
              {REMINDER_OFFSET_LABELS[o]}
            </option>
          ))}
        </select>
        {!props.canRemind ? <span className="text-faint">Only the person who set this reminder can change it.</span> : null}
      </label>
    </div>
  );
}
