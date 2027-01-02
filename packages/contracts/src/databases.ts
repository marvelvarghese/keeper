// Databases (keeper-databases KD-1, design §1–§2): a database is a page of
// kind `database`; its rows are pages of kind `row` under it. These are the
// wire types the routes, the SDK, the app and the MCP tools share.

/** The fifteen property types (design §1.1). The row's title is not one of them. */
import type { PublicGithubLink } from "./github.js";
import type { AutomationSummary } from "./automations.js";

export const PROPERTY_TYPES = [
  "text",
  "number",
  "select",
  "multi_select",
  "status",
  "date",
  "person",
  "checkbox",
  "url",
  "email",
  "phone",
  "files",
  "created_time",
  "created_by",
  "last_edited_time",
  // keeper-databases-plus (KA): need a config to exist.
  "relation",
  "rollup",
  "formula",
] as const;

export type PropertyType = (typeof PROPERTY_TYPES)[number];

/** Types whose value is computed from the row page, never written. */
export const COMPUTED_PROPERTY_TYPES: ReadonlySet<PropertyType> = new Set(["created_time", "created_by", "last_edited_time"]);

/** KA: types whose value the server computes from other properties, never written. */
export const DERIVED_PROPERTY_TYPES: ReadonlySet<PropertyType> = new Set(["rollup", "formula"]);

/** KA: types that cannot be made without a config naming what they read. */
export const CONFIGURED_PROPERTY_TYPES: ReadonlySet<PropertyType> = new Set(["relation", "rollup", "formula"]);

/** KA-2: a relation's links per row and side, and per request. */
export const RELATION_LIMITS = { linksPerRow: 1000, perRequest: 100, shownPerCell: 25 } as const;

export const VIEW_TYPES = ["table", "board", "list", "calendar", "timeline", "gallery", "chart", "form"] as const;
export type ViewType = (typeof VIEW_TYPES)[number];

/** The three fixed status groups, in order. */
export const STATUS_GROUPS = ["To-do", "In progress", "Complete"] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

export const OPTION_COLORS = ["default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
export type OptionColor = (typeof OPTION_COLORS)[number];

export interface SelectOption {
  /** `opt_<32 hex>`. */
  id: string;
  name: string;
  color: OptionColor;
  /** Status only: which of the three groups it is in. */
  group?: StatusGroup;
}

/** A currency's code, as `config.currency` holds it. */
export const CURRENCY_RE = /^[A-Z]{3}$/;
/** The longest `config.unit`. */
export const UNIT_MAX = 12;

/** A property's `config`, by type; every field optional. */
export interface PropertyConfig {
  /** select, multi_select, status. */
  options?: SelectOption[];
  /** number: how to show it. */
  numberFormat?: "number" | "percent" | "currency";
  /** number, as currency: an ISO 4217 code such as `INR`; US dollars when absent (KQ-1). */
  currency?: string;
  /** number, as a plain number: what is counted, shown after it, such as `km` (KQ-1). */
  unit?: string;
  /** date: how to show it. */
  dateFormat?: "relative" | "short" | "long" | "iso";
  /** relation: the database linked to, `pg_…`. */
  targetDatabaseId?: string;
  /** relation: the property on the other side, `prop_…`, or null for one-way. */
  reversePropertyId?: string | null;
  /** relation: forward owns the links; reverse reads them from the other end. */
  side?: "forward" | "reverse";
  /** relation: how many rows one row may link to (the forward side). */
  limit?: "one" | "many";
  /** rollup: the relation property on this database it reads through, `prop_…`. */
  relationPropertyId?: string;
  /** rollup: the property of the related rows it reads, `prop_…`, or `title`. */
  targetPropertyId?: string;
  /** rollup: what it calculates. */
  fn?: RollupFunction;
  /** formula: its source text. */
  source?: string;
  /** rollup and formula: the type of the value (set by the server). */
  resultType?: FormulaResultType;
  /** formula: reads now() or today() (or a formula that does): never stored, never sorted or filtered on. */
  volatile?: boolean;
  /** formula: the properties it reads, `prop_…` (or `title`). */
  dependsOn?: string[];
}

/** KA-3: what a rollup calculates over the related rows' values (design §1.1). */
export const ROLLUP_FUNCTIONS = [
  "count",
  "count_values",
  "count_unique",
  "count_empty",
  "count_not_empty",
  "percent_empty",
  "percent_not_empty",
  "sum",
  "average",
  "median",
  "min",
  "max",
  "range",
  "earliest",
  "latest",
  "date_range",
  "checked",
  "unchecked",
  "percent_checked",
  "show_original",
  "show_unique",
] as const;
export type RollupFunction = (typeof ROLLUP_FUNCTIONS)[number];

/** KA-3: the stored type of a rollup's or formula's value. */
export type FormulaResultType = "number" | "text" | "boolean" | "date" | "list";

/** `POST …/formulas/check` (KA-3). */
export interface CheckFormulaRequest {
  databaseId: string;
  source: string;
}
export interface CheckFormulaResponse {
  resultType: FormulaResultType | null;
  volatile: boolean;
  dependsOn: string[];
  error: { code: string; message: string; at: number } | null;
}

/** KA-2: `POST …/properties` with type relation takes this config. */
export interface CreateRelationConfig {
  targetDatabaseId: string;
  /** Also show the relation on the target database. Not for a self-relation. */
  twoWay?: boolean;
  /** The name of the property on the target database; defaults to this database's title. */
  reverseName?: string;
  limit?: "one" | "many";
}

export interface PublicProperty {
  /** `prop_<32 hex>`. */
  id: string;
  databaseId: string;
  name: string;
  type: PropertyType;
  config: PropertyConfig;
  position: string;
}

export interface DateValue {
  /** `YYYY-MM-DD`, or an ISO date-time when `time` is true. */
  start: string;
  end?: string | null;
  time?: boolean;
}

/** A value as the API takes and returns it, by property type (design §1.1). */
export type PropertyValue =
  | string // text, url, email, phone, select/status option id
  | number // number
  | boolean // checkbox
  | string[] // multi_select option ids, person usr_ ids, files file_ ids
  | DateValue // date
  | null;

export interface PropertyFilterCondition {
  /** `prop_…`, or one of the row's own fields. */
  property: string;
  op: string;
  value?: unknown;
}

export interface PropertyFilterGroup {
  and?: Array<PropertyFilterCondition | PropertyFilterGroup>;
  or?: Array<PropertyFilterCondition | PropertyFilterGroup>;
}

export interface ViewSort {
  property: string;
  direction: "asc" | "desc";
}

/** A view's saved config (design §1.3). */
export interface ViewConfig {
  filter?: PropertyFilterGroup;
  sorts?: ViewSort[];
  /** The properties shown, in order; the title is always shown first. */
  visible?: string[];
  widths?: Record<string, number>;
  /** Board: a select or status property. */
  groupBy?: string;
  hideEmptyGroups?: boolean;
  /** Calendar: a date property. */
  dateProperty?: string;
  wrap?: boolean;
  /** KA-5, timeline: the date property bars start at. */
  startPropertyId?: string;
  /** KA-5, timeline: where bars end; null reads the start property's own end. */
  endPropertyId?: string | null;
  zoom?: "week" | "month" | "quarter" | "year";
  /** KA-5, timeline: the table of titles on the left. */
  showTable?: boolean;
  /** KA-5, gallery: what tops a card. */
  cardPreview?: "cover" | "content" | "none";
  cardSize?: "small" | "medium" | "large";
  fitImage?: boolean;
  /** KA-6, chart: its kind. */
  chartType?: "bar" | "line" | "donut" | "number";
  /** KA-6, chart: what bars, points and slices are; none for a single number. */
  groupByPropertyId?: string | null;
  /** KA-6, chart: for a date group. */
  dateUnit?: "day" | "week" | "month" | "year";
  /** KA-6, chart: count rows, or sum/average/min/max a number property. */
  aggregate?: { fn: AggregateFunction; propertyId?: string | null };
  orientation?: "vertical" | "horizontal";
  sortGroups?: "value" | "label";
  /** KA-7, form: what the form says, asks and answers. */
  form?: FormConfig;
}

/** KA-7: a form view's config (design §1.4). */
export interface FormConfig {
  title: string;
  description: string;
  questions: FormQuestion[];
  /** Who may submit: workspace members, or anyone with the link. */
  access: "members" | "public";
  /** Past this ISO time the form takes no answers. */
  closedAt: string | null;
  /** The line shown after a submission. */
  confirmation: string;
}

export interface FormQuestion {
  /** The property it fills, `prop_…`. */
  propertyId: string;
  label: string;
  help: string;
  required: boolean;
}

/** KA-7: types a form can ask. Rollups, formulas, created and edited fields are never asked; files need a public upload. */
export const FORM_TYPES: ReadonlySet<PropertyType> = new Set([
  "text",
  "number",
  "select",
  "multi_select",
  "status",
  "date",
  "person",
  "checkbox",
  "url",
  "email",
  "phone",
  "relation",
]);
/** Of those, what a public form may not ask (it would name members or rows to strangers). */
export const MEMBERS_ONLY_FORM_TYPES: ReadonlySet<PropertyType> = new Set(["person", "relation"]);

/** `PUT …/views/{view}/form-link` */
export interface FormLinkResponse {
  slug: string;
  /** The app's path for it, `/f/<slug>`. */
  url: string;
}

/** `GET /v1/public/forms/{slug}`: the form, never its rows. */
export interface PublicForm {
  title: string;
  description: string;
  questions: Array<{
    /** The question's id: its property's public id. */
    id: string;
    label: string;
    help: string;
    required: boolean;
    type: PropertyType;
    /** select, multi_select, status: the choices. */
    options?: Array<{ id: string; name: string }>;
  }>;
  confirmation: string;
}

/** `POST /v1/public/forms/{slug}/submissions` (and the members' route): answers by question id. */
export interface FormSubmission {
  answers: Record<string, PropertyValue>;
}

export interface PublicView {
  /** `view_<32 hex>`. */
  id: string;
  databaseId: string;
  name: string;
  type: ViewType;
  config: ViewConfig;
  position: string;
}

export interface PublicRow {
  /** The row's page id, `pg_…`. */
  id: string;
  title: string;
  icon: string | null;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  position: string;
  /** `prop_…` → its value; computed types are filled in; absent means empty. A relation's value is the linked rows the caller can read, up to 25. */
  values: Record<string, PropertyValue>;
  /** KA-2: per relation property, how many links the row has and how many of those shown are hidden from the caller. */
  relations?: Record<string, RelationSummary>;
  /** KU-7: per URL property that points at a pull request the workspace's GitHub App can see, what it is like. */
  github?: Record<string, PublicGithubLink>;
  /** KA-3: per rollup or formula property, why its value is empty (a formula error code). */
  errors?: Record<string, string>;
  /** KA-3: rollup and formula properties whose value is waiting to be recomputed. */
  stale?: string[];
  /** KA-5, with `previews`: the row page's cover (as pages store it) and its body's first image. */
  cover?: string | null;
  preview?: { url: string } | null;
}

export interface RelationSummary {
  /** Every link of the row, trashed targets included. */
  total: number;
  /** Of the first 25, the ones the caller cannot read (left out of the value). */
  hidden: number;
}

/** KA-2: a linked row as cells and the relations route show it. */
export interface RelatedRow {
  id: string;
  title: string;
  icon: string | null;
}

/** `GET …/pages/{row}/relations/{prop}` */
export interface RelationRowsResponse {
  rows: RelatedRow[];
  /** Linked rows on this page that the caller cannot read. */
  hidden: number;
  nextCursor: string | null;
}

/** `PUT …/pages/{row}/relations/{prop}` replaces; `POST` adds and removes. */
export interface ReplaceRelationRequest {
  targetRowIds: string[];
}
export interface ChangeRelationRequest {
  add?: string[];
  remove?: string[];
}

export interface PublicDatabase {
  /** The database page's id, `pg_…`. */
  id: string;
  title: string;
  icon: string | null;
  inline: boolean;
  properties: PublicProperty[];
  views: PublicView[];
  /** KU-4: what happens by itself when a row is added or changed. */
  automations?: AutomationSummary[];
}

/** `POST …/databases/{id}/query` (design §1.2). */
export interface QueryDatabaseRequest {
  viewId?: string;
  filter?: PropertyFilterGroup;
  sorts?: ViewSort[];
  cursor?: string;
  /** 1–100, default 100. */
  limit?: number;
  /** Also answer the number of matching rows. */
  count?: boolean;
  /** KA-5: each row's cover and first image, for a gallery. */
  previews?: boolean;
}

export interface QueryDatabaseResponse {
  rows: PublicRow[];
  nextCursor: string | null;
  total?: number;
  /** KA-2: titles of the linked rows in the rows' relation values. */
  related?: Record<string, RelatedRow>;
}

/** `POST …/databases/{id}/aggregate` (KA-4 for agents, KA-6 for charts and footers). */
export interface AggregateRequest {
  /** A view's filter, or an explicit one. */
  viewId?: string;
  filter?: PropertyFilterGroup;
  /** Group by a property (`prop_…`, or title, created_time, last_edited_time, created_by); none for one total. */
  groupByPropertyId?: string | null;
  /** For a date group: the bucket. Default month. */
  dateUnit?: "day" | "week" | "month" | "year";
  aggregate: { fn: AggregateFunction; propertyId?: string | null };
  /** 1–50, default 50. */
  limitGroups?: number;
}

export const AGGREGATE_FUNCTIONS = ["count", "sum", "average", "min", "max"] as const;
export type AggregateFunction = (typeof AGGREGATE_FUNCTIONS)[number];

export interface AggregateGroup {
  /** The group's value as filters name it (an option id, a row id, a date bucket, text), or null for rows with none. */
  key: string | null;
  label: string;
  /** The aggregate over the group's rows (null when nothing to aggregate). */
  value: number | null;
  /** Rows in the group. */
  count: number;
}

export interface AggregateResponse {
  groups: AggregateGroup[];
  /** The aggregate over every matching row. */
  total: number | null;
  rowCount: number;
  /** More groups exist than were returned. */
  truncated: boolean;
}

/** One of the caller's open tasks, for Home (`GET …/my-tasks`, KD-11). */
export interface MyTask {
  /** The row's page id, `pg_…`. */
  id: string;
  title: string;
  icon: string | null;
  databaseId: string;
  databaseTitle: string;
  /** The row's value of its database's first date property. */
  due: DateValue | null;
  /** The row's status option, when its database has a status property and the row a value. */
  status: { name: string; color: OptionColor; group: StatusGroup } | null;
}

export interface MyTasksResponse {
  tasks: MyTask[];
}

/** Errors this resource adds to the baseline's. */
export const DATABASE_ERROR_CODES = {
  /** 422 — a value that is not of its property's type, or names an unknown option. `details.property`. */
  PROPERTY_TYPE_MISMATCH: "property_type_mismatch",
  /** 422 — a filter or sort the query cannot run. `details.path` points into it. */
  INVALID_FILTER: "invalid_filter",
  /** 422 — KA-2: a linked row that is not a row of the relation's other database. `details.ids`. */
  RELATION_TARGET_MISMATCH: "relation_target_mismatch",
  /** 422 — KA-3: a formula that does not parse or check. `details.at` is the character offset. */
  FORMULA_INVALID: "formula_invalid",
  /** 410 — KA-7: the form's link was revoked, or the form is closed. */
  FORM_CLOSED: "form_closed",
} as const;
