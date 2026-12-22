// Databases (keeper-databases KD-1, design §1–§2): a database is a page of
// kind `database`; its rows are pages of kind `row` under it. These are the
// wire types the routes, the SDK, the app and the MCP tools share.

/** The fifteen property types (design §1.1). The row's title is not one of them. */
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
] as const;

export type PropertyType = (typeof PROPERTY_TYPES)[number];

/** Types whose value is computed from the row page, never written. */
export const COMPUTED_PROPERTY_TYPES: ReadonlySet<PropertyType> = new Set(["created_time", "created_by", "last_edited_time"]);

export const VIEW_TYPES = ["table", "board", "list", "calendar"] as const;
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

/** A property's `config`, by type; every field optional. */
export interface PropertyConfig {
  /** select, multi_select, status. */
  options?: SelectOption[];
  /** number: how to show it. */
  numberFormat?: "number" | "percent" | "currency";
  /** date: how to show it. */
  dateFormat?: "relative" | "short" | "long" | "iso";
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
  /** `prop_…` → its value; computed types are filled in; absent means empty. */
  values: Record<string, PropertyValue>;
}

export interface PublicDatabase {
  /** The database page's id, `pg_…`. */
  id: string;
  title: string;
  icon: string | null;
  inline: boolean;
  properties: PublicProperty[];
  views: PublicView[];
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
}

export interface QueryDatabaseResponse {
  rows: PublicRow[];
  nextCursor: string | null;
  total?: number;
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
} as const;
