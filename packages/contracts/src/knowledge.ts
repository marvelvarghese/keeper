// keeper-knowledge KE-1 (design §1): People, Companies and Tasks are ordinary
// databases a member owns. Keeper remembers which database plays which role
// and which of its columns it may fill, by id, so a rename changes nothing.

import type { MeetingCalendarEvent } from "./calendar.js";
import type { PropertyType } from "./databases.js";
import type { PublicPage } from "./pages.js";

export const KNOWLEDGE_ROLES = ["people", "companies", "tasks"] as const;
export type KnowledgeRole = (typeof KNOWLEDGE_ROLES)[number];

export interface KnowledgeColumn {
  key: string;
  /** What the column is called in a database Keeper makes. */
  name: string;
  /** The type Keeper makes; `accepts` lists what a member's own column may be. */
  type: PropertyType;
  accepts: readonly PropertyType[];
  /** Other names a member's own column may go by. */
  aliases: readonly string[];
  /** Without it Keeper cannot tell two rows apart, so the role needs it. */
  required?: true;
  /** A relation: the role on the other end. */
  relatesTo?: KnowledgeRole;
}

/** The columns Keeper uses, by role. The row's title is its name and is not listed. */
export const KNOWLEDGE_COLUMNS: Readonly<Record<KnowledgeRole, readonly KnowledgeColumn[]>> = {
  people: [
    { key: "email", name: "Email", type: "email", accepts: ["email", "text"], aliases: ["e-mail", "email address", "mail"], required: true },
    { key: "company", name: "Company", type: "relation", accepts: ["relation"], aliases: [], relatesTo: "companies" },
    { key: "role", name: "Role", type: "text", accepts: ["text"], aliases: ["title", "job title", "position"] },
    { key: "lastMet", name: "Last met", type: "date", accepts: ["date"], aliases: ["last meeting", "last contact", "last contacted"] },
  ],
  companies: [
    { key: "domain", name: "Domain", type: "text", accepts: ["text"], aliases: ["email domain", "website"], required: true },
    { key: "people", name: "People", type: "relation", accepts: ["relation"], aliases: [], relatesTo: "people" },
    { key: "tasks", name: "Tasks", type: "relation", accepts: ["relation"], aliases: [], relatesTo: "tasks" },
    { key: "lastMet", name: "Last met", type: "date", accepts: ["date"], aliases: ["last meeting", "last contact", "last contacted"] },
  ],
  tasks: [
    { key: "status", name: "Status", type: "status", accepts: ["status"], aliases: ["state"] },
    { key: "due", name: "Due", type: "date", accepts: ["date"], aliases: ["due date", "deadline"] },
    { key: "assignee", name: "Assignee", type: "person", accepts: ["person"], aliases: ["owner", "assigned to"] },
    { key: "person", name: "Person", type: "relation", accepts: ["relation"], aliases: [], relatesTo: "people" },
    { key: "company", name: "Company", type: "relation", accepts: ["relation"], aliases: [], relatesTo: "companies" },
    { key: "from", name: "From", type: "url", accepts: ["url"], aliases: ["source", "link"] },
  ],
};

export const KNOWLEDGE_ERROR_CODES = {
  /** The database can be opened by others: what Keeper fills would be shown to them. */
  SHARED: "database_shared",
} as const;

/**
 * none: never made. on: Keeper may fill it. off: the member stopped it, or
 * the database is gone or no longer theirs to edit; Keeper makes no other
 * until asked.
 */
export type KnowledgeState = "none" | "on" | "off";

export interface PublicKnowledgeRole {
  state: KnowledgeState;
  /** Null when there is no database, or it is in the trash or gone. */
  databaseId: string | null;
  title: string;
  /** Column key → `prop_…`, only the columns that are still there. */
  columns: Record<string, string>;
  /** People other than the member can open it. */
  shared: boolean;
  /** KE-2: it became open to others since, so Keeper adds nothing until the member says yes (PUT with `allowShared`). */
  waiting: boolean;
}

/** `GET …/knowledge`, and what every change answers. */
export interface KnowledgeResponse {
  /** The page that holds them, or null. */
  pageId: string | null;
  /** Whether the caller may make them: a viewer may not. */
  canSetUp: boolean;
  roles: Record<KnowledgeRole, PublicKnowledgeRole>;
  /** KE-8: the member's About me page, and whether Keeper reads it. Left out for a teamspace. */
  about?: {
    pageId: string | null;
    use: boolean;
    /** Others can open it, so Keeper does not read it, whatever `use` says, and writes no draft there. */
    shared: boolean;
  };
}

/** `POST …/knowledge`: makes, or turns back on, the roles named (all of them without `roles`). */
export interface SetUpKnowledgeRequest {
  roles?: KnowledgeRole[];
}

/** `PUT …/knowledge/{role}`: use a database the member already has. */
export interface UseDatabaseRequest {
  databaseId: string;
  /** Column key → `prop_…`. Left out, the columns are matched by name and type. */
  columns?: Record<string, string>;
  /** Yes to filling a database that others can open. */
  allowShared?: boolean;
}

/** More people than this were invited: an event, not a meeting. It fills nobody. */
export const FILL_ATTENDEES_MAX = 25;

/** `POST …/knowledge/fill`, from meetings-worker only, as the meeting's member (KE-2). */
export interface FillKnowledgeRequest {
  meetingPageId: string;
  /** When the recording ended. */
  endedAt: string;
  /** The day of the meeting, `YYYY-MM-DD`. */
  day: string;
  attendees: { name: string | null; email: string | null }[];
  /** The member's address in the calendar the meeting is from. */
  ownAddress?: string;
  /** The member agreed to use meetings from before they made the databases. */
  past?: boolean;
}

/**
 * done: nothing is left to do for this meeting. more: ask again at once, for
 * the rest. off: the member has no People or Companies for Keeper to fill, or
 * the meeting is from before they had, so it waits for them to say yes.
 */
export interface FillKnowledgeResponse {
  status: "done" | "more" | "off";
}

/** `GET` and `POST …/meeting-people`: past meetings whose people could be added; POST adds them (KE-2). */
export interface MeetingPeopleResponse {
  /** Whether Keeper fills people from meetings here at all. */
  enabled: boolean;
  /** Past meetings the member could still use. */
  past: number;
  /** Meetings waiting to be read. */
  waiting: number;
}

/** One action item of a meeting's notes, for a tasks database (KE-4). */
export interface ActionItemInput {
  /** As the notes name them: a first name, "Me", or "Unassigned". */
  owner: string;
  task: string;
  /** The item is the member's own. */
  mine: boolean;
  /** The moment it was said, in milliseconds, or null. */
  ms: number | null;
  /** `YYYY-MM-DD` when the item says a day, else null. */
  due: string | null;
}

/** `POST …/knowledge/tasks`, from meetings-worker only, as a member who can open the meeting. */
export interface FillTasksRequest {
  meetingPageId: string;
  items: ActionItemInput[];
  /** Which to add: the member's own, those at these places in `items`, or none (to ask how they stand). */
  add: "mine" | "none" | number[];
}

/** new: not a task yet. there: a task already, whatever became of it. removed: it was, and a person deleted it. */
export type ActionItemState = "new" | "there" | "removed";

export interface TaskPlace {
  databaseId: string;
  title: string;
  /** It is the teamspace's of the meeting, not the member's own. */
  teamspace: boolean;
}

export interface FillTasksResponse {
  /** Null: the member has no tasks database for this meeting. */
  place: TaskPlace | null;
  /** In the order of the request. */
  states: ActionItemState[];
}

/** `GET …/meetings/{id}/action-items`, and what adding answers. */
export interface ActionItemsResponse {
  place: TaskPlace | null;
  items: Array<ActionItemInput & { /** Names the item when adding it. */ key: string; state: ActionItemState }>;
}

/** `POST …/meetings/{id}/action-items`: adds these to the tasks database. */
export interface AddActionItemsRequest {
  keys: string[];
  /** What the member is called, so their own are told from others'. */
  names?: string[];
}

export type LinkedKind = "meeting" | "mention";

/** `GET …/pages/{row}/linked` (KE-3): only pages the caller can open, newest first, at most 100. */
export interface LinkedPagesResponse {
  /** False for a row that is no one's person or company: it has backlinks, as any page has. */
  listed: boolean;
  /** KE-7: what else can be said and done with a person or company; left out for any other row. */
  about?: {
    role: "people" | "companies";
    databaseId: string;
    /** It is in the caller's own People or Companies, so they may share it with a teamspace. */
    own: boolean;
    /** Where the caller shared it, as far as they can open that row. */
    shares: Array<{ teamspaceId: string; pageId: string; title: string }>;
    /** Other rows here with the same address or domain. */
    same: Array<{ pageId: string; title: string }>;
  };
  links: Array<{
    page: PublicPage;
    kind: LinkedKind;
    /** When the meeting was; for a mention, when the page last changed. */
    at: string;
  }>;
}

/** `DELETE …/pages/{row}/linked/{page}`: the page stays; the link is not put back. */
export interface RemoveLinkResponse {
  pageId: string;
  removed: true;
}

interface MatchableProperty {
  id: string;
  name: string;
  type: PropertyType;
  config?: { targetDatabaseId?: string };
}

const plain = (name: string) => name.toLowerCase().replace(/\s+/g, " ").trim();

/** Types that say what a column is for on their own: the only email column is the email. */
const TELLING: ReadonlySet<PropertyType> = new Set(["email", "status", "person"]);

/** Whether a property may stand for a column, whatever its name. */
export function fitsColumn(column: KnowledgeColumn, property: MatchableProperty, databases: Partial<Record<KnowledgeRole, string | null>>): boolean {
  if (!column.accepts.includes(property.type)) return false;
  if (!column.relatesTo) return true;
  const target = databases[column.relatesTo];
  return Boolean(target) && property.config?.targetDatabaseId === target;
}

/**
 * Which of a database's properties are the role's columns: by name, then by
 * another name for the same thing, then the only one of a telling type. A
 * relation is matched by the database it leads to. `databases` are the other
 * roles' databases.
 */
export function matchColumns(
  role: KnowledgeRole,
  properties: readonly MatchableProperty[],
  databases: Partial<Record<KnowledgeRole, string | null>> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  const taken = new Set<string>();
  for (const column of KNOWLEDGE_COLUMNS[role]) {
    const free = properties.filter((p) => !taken.has(p.id) && fitsColumn(column, p, databases));
    const names = [column.name, ...column.aliases].map(plain);
    let found: MatchableProperty | undefined;
    for (const name of names) found ??= free.find((p) => plain(p.name) === name);
    if (!found && column.relatesTo) found = free[0];
    if (!found && TELLING.has(column.type)) {
      const telling = free.filter((p) => p.type === column.type);
      if (telling.length === 1) found = telling[0];
    }
    if (!found) continue;
    out[column.key] = found.id;
    taken.add(found.id);
  }
  return out;
}

/** The names of the columns a role cannot do without that are not in `columns`. */
export function missingRequired(role: KnowledgeRole, columns: Readonly<Record<string, string>>): string[] {
  return KNOWLEDGE_COLUMNS[role].filter((c) => c.required && !columns[c.key]).map((c) => c.name);
}

// ── The brief before a meeting (KE-6) ────────────────────────

/** `POST …/meeting-briefs`: what the member's own notes say of the people they are about to meet. */
export interface MeetingBriefRequest {
  /** The invite, as a meeting keeps it. Without one, `title` says what the meeting is about. */
  event?: MeetingCalendarEvent;
  /** KE-9: the title of a meeting made by hand, when there is no invite. */
  title?: string;
  /** KE-9: what the member is called, so their own action items are told from others'. */
  names?: string[];
  /** The meeting's page when there is one, so it is not its own last time. */
  pageId?: string;
  /** Also when nobody from outside is invited and nothing was left open. */
  ask?: boolean;
}

/** KE-9: a line of the notes of an earlier meeting, and the page it is on. */
export interface BriefLine {
  text: string;
  pageId: string;
  title: string;
  /** When that meeting was. */
  at: string;
}

export interface BriefPerson {
  name: string | null;
  email: string;
  /** Their row in the member's People, when there is one. */
  pageId: string | null;
  company: { name: string; pageId: string | null } | null;
}

export interface BriefTask {
  pageId: string;
  databaseId: string;
  title: string;
  /** `YYYY-MM-DD`, or null. */
  due: string | null;
}

export interface MeetingBriefResponse {
  /** Null: nobody from outside is invited, nothing was left open last time, and it was not asked for. */
  brief: {
    people: BriefPerson[];
    /** KE-9: what the member said they would do and has not; at most three, like the next two. */
    promised: BriefLine[];
    /** What the others said they would do. */
    waiting: BriefLine[];
    /** Questions without an answer, and what was put off to next time. */
    questions: BriefLine[];
    /** Pages about it that are not finished, and why they look it; at most two. */
    unfinished: Array<{ pageId: string; title: string; why: string }>;
    lastTime: { pageId: string; title: string; at: string; decisions: string[] } | null;
    tasks: BriefTask[];
    /** At most three, each from the page it names. */
    points: Array<{ text: string; pageId: string; title: string }>;
    /** The points are being written: ask again in a few seconds. */
    writing: boolean;
  } | null;
}

/** `POST …/knowledge/brief`, from meetings-worker only, as the member. */
export interface BriefSourcesRequest {
  attendees: MeetingCalendarEvent["attendees"];
  ownAddress?: string;
  /** Only meetings before this. */
  before: string;
  exceptPageId?: string;
  ask?: boolean;
  /** Pages to name, those the member can still open. */
  pages?: string[];
  /** KE-9: the member's own meetings about the same, newest first. With it the answer has `notes`, `todos` and `near`. */
  earlier?: Array<{ pageId: string; at: string; /** One that was not, with nothing written in it, never took place. */ recorded: boolean }>;
  /** KE-9: names, of who is coming, to find the member's pages by. */
  topics?: string[];
}

export interface BriefSourcesResponse {
  outside: boolean;
  people: BriefPerson[];
  /** Meetings with them, newest first. */
  meetings: Array<{ pageId: string; title: string; at: string }>;
  tasks: BriefTask[];
  pages: Array<{ pageId: string; title: string }>;
  /** KE-9: what the latest of `meetings` have in their pages. */
  notes?: Array<{ pageId: string; title: string; at: string; blocks: unknown[] }>;
  /** KE-9: the member's own tasks that came from those pages. */
  todos?: Array<{ pageId: string; text: string; done: boolean }>;
  /** KE-9: pages those link to, and the member's that name who is coming. */
  near?: Array<{ pageId: string; title: string; blocks: unknown[] }>;
}

/** KE-9: the most meetings `earlier` may name. */
export const BRIEF_EARLIER_MAX = 8;

// ── Sharing with a teamspace, and merging (KE-7) ─────────────

export const SHARE_ERROR_CODES = {
  /** A value differs and no choice was sent for it: `details.fields` names them. */
  CHOOSE: "choose_values",
  /** The row that would go has pages inside it, or access of its own. */
  CANNOT_MERGE: "cannot_merge",
} as const;

export interface ShareField {
  /** `title`, or the key of one of Keeper's columns. */
  key: string;
  name: string;
  /** As text; null for none. */
  mine: string | null;
  theirs: string | null;
  /** Always sent: it is how the row is found again. */
  fixed?: true;
  /** Both have one and they are not the same: sharing it needs a choice. */
  differs: boolean;
}

/** `GET …/pages/{row}/share?teamspace=prj_…`: what sharing this person or company there would do. */
export interface SharePreviewResponse {
  /** The teamspace has the database already; else sharing makes it. */
  ready: boolean;
  /** The row there with the same address or domain. */
  match: { pageId: string; title: string } | null;
  fields: ShareField[];
}

/** Which value stays where two differ. */
export type ValueChoice = "mine" | "theirs";

/** `POST …/pages/{row}/share`: copies the fields named to the teamspace's row. The row itself stays private. */
export interface ShareRowRequest {
  teamspaceId: string;
  fields: string[];
  choices?: Record<string, ValueChoice>;
}

export interface ShareRowResponse {
  pageId: string;
  teamspaceId: string;
}

/** `GET …/pages/{row}/merge/{other}`: the values that differ between two rows of one database. */
export interface MergePreviewResponse {
  keep: { pageId: string; title: string };
  other: { pageId: string; title: string };
  /** `mine` is the row that stays, `theirs` the one that goes. `seen` stands for the two, to send with the choice. */
  fields: Array<{ key: string; name: string; mine: string; theirs: string; seen: string }>;
}

/** `POST …/pages/{row}/merge/{other}`: the other's values, notes and links go to the row; the other goes to the trash. */
export interface MergeRowsRequest {
  choices?: Record<string, ValueChoice>;
  /** `seen` of each field chosen: a value changed since is asked about again. */
  seen?: Record<string, string>;
}

export interface MergeRowsResponse {
  pageId: string;
}

// ── About me, and finding someone (KE-8) ─────────────────────

/** `PUT …/knowledge/about`: makes the page when there is none, and says whether Enhance and the chat read it. */
export interface AboutMeRequest {
  use: boolean;
}

/** What Enhance and the chat are given of it, at most, in characters. */
export const ABOUT_ME_MAX = 4_000;

/** `POST …/knowledge/about-text`, from meetings-worker only, as the member. */
export interface AboutMeTextResponse {
  /** Null: there is no page, it is empty, or the member did not turn it on. */
  text: string | null;
}

/** `POST …/about-me-draft`: writes a first version from the member's own meetings to the end of their About me page. */
export interface AboutMeDraftResponse {
  pageId: string;
}

/** `GET …/knowledge/find?role=people&q=…`: people or companies by name, address or domain. For agents, within their connection. */
export interface FindKnownResponse {
  matches: Array<{
    pageId: string;
    title: string;
    databaseId: string;
    databaseTitle: string;
    values: Array<{ name: string; text: string }>;
    linked: Array<{ pageId: string; title: string; kind: LinkedKind; at: string }>;
  }>;
}

// ── The to-do list as tasks (KE-5) ───────────────────────────

/** A to-do still on the plain list, to be copied to the member's Tasks. */
export interface TodoToMove {
  /** Its UUID, which the row gets too: so it is copied once. */
  id: string;
  text: string;
  dueDay: string;
  doneAt: string | null;
  createdAt: string;
  /** When the member last changed it: a row they changed later than this stays as it is. */
  updatedAt: string;
  sourcePageId: string | null;
  sourceMs: number | null;
}

/** `POST …/knowledge/todos`, from meetings-worker only, as the member. */
export type TodosRequest =
  | { do: "list"; day: string; doneSince: string; all: boolean }
  | { do: "add"; text: string; dueDay: string }
  | { do: "change"; id: string; text?: string; dueDay?: string; done?: boolean }
  | { do: "remove"; id: string }
  | { do: "move"; todos: TodoToMove[] };

/** A task as the to-do list has it. */
export interface TaskTodo {
  /** The row's UUID. */
  id: string;
  text: string;
  dueDay: string | null;
  doneAt: string | null;
  createdAt: string;
  databaseId: string;
  databaseTitle: string;
  own: boolean;
  source: { pageId: string; title: string; ms: number | null } | null;
}

export interface TodosResponse {
  /** `list`. */
  todos?: TaskTodo[];
  /** `list`: the member has a Tasks database that is on, so what is on the plain list may be moved. */
  on?: boolean;
  /** `add` and `change`; null when there is nowhere to add it, or it cannot be changed. */
  todo?: TaskTodo | null;
  /** `change`: it is there, and has nothing to tick. */
  noStatus?: boolean;
  /** `remove`. */
  removed?: boolean;
  /** `move`: which of them are rows now, counted after the copying; null when there is nowhere to move them. */
  there?: string[] | null;
}
