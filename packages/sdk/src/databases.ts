import type {
  AutomationInput,
  AutomationResponse,
  AutomationRunResponse,
  ListAutomationRunsResponse,
  ListAutomationsResponse,
} from "@saas/contracts/automations";
import type {
  FormLinkResponse,
  FormSubmission,
  PublicForm,
  AggregateRequest,
  AggregateResponse,
  CheckFormulaResponse,
  CreateRelationConfig,
  MyTasksResponse,
  PropertyConfig,
  PropertyType,
  PropertyValue,
  PublicDatabase,
  PublicProperty,
  PublicView,
  QueryDatabaseRequest,
  QueryDatabaseResponse,
  RelationRowsResponse,
  ViewConfig,
  ViewType,
} from "@saas/contracts/databases";
import type { PublicPage } from "@saas/contracts/pages";
import type { RequestOptions, Transport } from "./transport.js";

/**
 * Databases resource client (`client.databases`, keeper-databases KD-4). A
 * database is a page of kind `database`; its rows are pages of kind `row`
 * under it. Every call goes through the edge to pages-worker; 404 means the
 * database is not there or not the caller's to see.
 */
export class DatabasesClient {
  constructor(private readonly transport: Transport) {}

  /** POST /v1/organizations/:orgId/pages with `kind: "database"`: the page, a Status property and a Table view. */
  create(
    orgId: string,
    body: { title?: string; parentId?: string | null; inline?: boolean; afterId?: string } = {},
    opts: RequestOptions = {},
  ): Promise<{ page: PublicPage }> {
    return this.transport.request<{ page: PublicPage }>(
      { method: "POST", path: `${orgPath(orgId)}/pages`, body: { ...body, kind: "database" } },
      opts,
    );
  }

  /** GET …/databases/:id — the database with its properties and views. */
  get(orgId: string, databaseId: string, opts: RequestOptions = {}): Promise<{ database: PublicDatabase }> {
    return this.transport.request<{ database: PublicDatabase }>({ method: "GET", path: dbPath(orgId, databaseId) }, opts);
  }

  listProperties(orgId: string, databaseId: string, opts: RequestOptions = {}): Promise<{ properties: PublicProperty[] }> {
    return this.transport.request<{ properties: PublicProperty[] }>({ method: "GET", path: `${dbPath(orgId, databaseId)}/properties` }, opts);
  }

  createProperty(
    orgId: string,
    databaseId: string,
    body: { name: string; type: PropertyType; config?: PropertyConfig | CreateRelationConfig; afterId?: string },
    opts: RequestOptions = {},
  ): Promise<{ property: PublicProperty; reverseProperty?: PublicProperty | null }> {
    return this.transport.request<{ property: PublicProperty; reverseProperty?: PublicProperty | null }>(
      { method: "POST", path: `${dbPath(orgId, databaseId)}/properties`, body },
      opts,
    );
  }

  /** The type cannot change; changing options rewrites the values that name them. */
  updateProperty(
    orgId: string,
    databaseId: string,
    propertyId: string,
    body: { name?: string; config?: PropertyConfig; position?: string },
    opts: RequestOptions = {},
  ): Promise<{ property: PublicProperty }> {
    return this.transport.request<{ property: PublicProperty }>(
      { method: "PATCH", path: `${dbPath(orgId, databaseId)}/properties/${encodeURIComponent(propertyId)}`, body },
      opts,
    );
  }

  /** Deletes the property and its values. */
  deleteProperty(orgId: string, databaseId: string, propertyId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request<{ id: string; deleted: true }>(
      { method: "DELETE", path: `${dbPath(orgId, databaseId)}/properties/${encodeURIComponent(propertyId)}` },
      opts,
    );
  }

  listViews(orgId: string, databaseId: string, opts: RequestOptions = {}): Promise<{ views: PublicView[] }> {
    return this.transport.request<{ views: PublicView[] }>({ method: "GET", path: `${dbPath(orgId, databaseId)}/views` }, opts);
  }

  createView(
    orgId: string,
    databaseId: string,
    body: { name: string; type: ViewType; config?: ViewConfig },
    opts: RequestOptions = {},
  ): Promise<{ view: PublicView }> {
    return this.transport.request<{ view: PublicView }>({ method: "POST", path: `${dbPath(orgId, databaseId)}/views`, body }, opts);
  }

  updateView(
    orgId: string,
    databaseId: string,
    viewId: string,
    body: { name?: string; config?: ViewConfig; position?: string },
    opts: RequestOptions = {},
  ): Promise<{ view: PublicView }> {
    return this.transport.request<{ view: PublicView }>(
      { method: "PATCH", path: `${dbPath(orgId, databaseId)}/views/${encodeURIComponent(viewId)}`, body },
      opts,
    );
  }

  /** The last view of a database cannot be deleted (409). */
  deleteView(orgId: string, databaseId: string, viewId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request<{ id: string; deleted: true }>(
      { method: "DELETE", path: `${dbPath(orgId, databaseId)}/views/${encodeURIComponent(viewId)}` },
      opts,
    );
  }

  /** POST …/databases/:id/rows — a row page, with values keyed by property id. */
  createRow(
    orgId: string,
    databaseId: string,
    body: { title?: string; values?: Record<string, PropertyValue>; afterId?: string } = {},
    opts: RequestOptions = {},
  ): Promise<{ page: PublicPage; values: Record<string, PropertyValue> }> {
    return this.transport.request<{ page: PublicPage; values: Record<string, PropertyValue> }>(
      { method: "POST", path: `${dbPath(orgId, databaseId)}/rows`, body },
      opts,
    );
  }

  /** PATCH …/pages/:rowId/values — `null` clears a value; a wrong one is 422 `property_type_mismatch`. */
  updateValues(
    orgId: string,
    rowId: string,
    values: Record<string, PropertyValue>,
    opts: RequestOptions = {},
  ): Promise<{ id: string; values: Record<string, PropertyValue> }> {
    return this.transport.request<{ id: string; values: Record<string, PropertyValue> }>(
      { method: "PATCH", path: `${orgPath(orgId)}/pages/${encodeURIComponent(rowId)}/values`, body: values },
      opts,
    );
  }

  /** POST …/databases/:id/query — a view's rows, or an explicit filter and sorts; page with `nextCursor`. */
  query(orgId: string, databaseId: string, body: QueryDatabaseRequest = {}, opts: RequestOptions = {}): Promise<QueryDatabaseResponse> {
    return this.transport.request<QueryDatabaseResponse>({ method: "POST", path: `${dbPath(orgId, databaseId)}/query`, body }, opts);
  }

  /** GET …/pages/:rowId/relations/:propertyId — a page of the linked rows the caller can read, and how many are hidden (KA-2). */
  relations(orgId: string, rowId: string, propertyId: string, query: { cursor?: string } = {}, opts: RequestOptions = {}): Promise<RelationRowsResponse> {
    const qs = query.cursor ? `?cursor=${encodeURIComponent(query.cursor)}` : "";
    return this.transport.request<RelationRowsResponse>({ method: "GET", path: `${relPath(orgId, rowId, propertyId)}${qs}` }, opts);
  }

  /** PUT …/relations/:propertyId — replaces the links the caller can read; rows they cannot read stay linked. */
  replaceRelations(orgId: string, rowId: string, propertyId: string, targetRowIds: string[], opts: RequestOptions = {}): Promise<RelationRowsResponse> {
    return this.transport.request<RelationRowsResponse>({ method: "PUT", path: relPath(orgId, rowId, propertyId), body: { targetRowIds } }, opts);
  }

  /** POST …/relations/:propertyId — adds and removes links; a row of another database is 422 `relation_target_mismatch`. */
  changeRelations(
    orgId: string,
    rowId: string,
    propertyId: string,
    body: { add?: string[]; remove?: string[] },
    opts: RequestOptions = {},
  ): Promise<RelationRowsResponse> {
    return this.transport.request<RelationRowsResponse>({ method: "POST", path: relPath(orgId, rowId, propertyId), body }, opts);
  }

  /** PUT …/views/:viewId/form-link — the form's public link, made once (KA-7). */
  formLink(orgId: string, databaseId: string, viewId: string, opts: RequestOptions = {}): Promise<FormLinkResponse> {
    return this.transport.request<FormLinkResponse>({ method: "PUT", path: `${dbPath(orgId, databaseId)}/views/${encodeURIComponent(viewId)}/form-link` }, opts);
  }

  /** DELETE …/views/:viewId/form-link — revokes it: the link answers 410 from then on. */
  revokeFormLink(orgId: string, databaseId: string, viewId: string, opts: RequestOptions = {}): Promise<{ revoked: boolean }> {
    return this.transport.request<{ revoked: boolean }>({ method: "DELETE", path: `${dbPath(orgId, databaseId)}/views/${encodeURIComponent(viewId)}/form-link` }, opts);
  }

  /** POST …/views/:viewId/submissions — a member answers a form; the row is theirs. */
  submitForm(orgId: string, databaseId: string, viewId: string, body: FormSubmission, opts: RequestOptions = {}): Promise<{ submitted: true; id: string }> {
    return this.transport.request<{ submitted: true; id: string }>(
      { method: "POST", path: `${dbPath(orgId, databaseId)}/views/${encodeURIComponent(viewId)}/submissions`, body },
      opts,
    );
  }

  /** GET /v1/public/forms/:slug — a public form, with no session. */
  publicForm(slug: string, opts: RequestOptions = {}): Promise<PublicForm> {
    return this.transport.request<PublicForm>({ method: "GET", path: `/v1/public/forms/${encodeURIComponent(slug)}` }, opts);
  }

  /** POST /v1/public/forms/:slug/submissions — answers a public form; nothing about the row comes back. */
  submitPublicForm(slug: string, body: FormSubmission, opts: RequestOptions = {}): Promise<{ submitted: true }> {
    return this.transport.request<{ submitted: true }>({ method: "POST", path: `/v1/public/forms/${encodeURIComponent(slug)}/submissions`, body }, opts);
  }

  /** POST …/databases/:id/aggregate — rows grouped by a property and counted or summed on the server (KA-4). */
  aggregate(orgId: string, databaseId: string, body: AggregateRequest, opts: RequestOptions = {}): Promise<AggregateResponse> {
    return this.transport.request<AggregateResponse>({ method: "POST", path: `${dbPath(orgId, databaseId)}/aggregate`, body }, opts);
  }

  /** GET …/databases/:id/automations — with edit on the database (KU-4). */
  listAutomations(orgId: string, databaseId: string, opts: RequestOptions = {}): Promise<ListAutomationsResponse> {
    return this.transport.request<ListAutomationsResponse>({ method: "GET", path: `${dbPath(orgId, databaseId)}/automations` }, opts);
  }

  /** It runs with the caller's access. */
  createAutomation(orgId: string, databaseId: string, body: AutomationInput, opts: RequestOptions = {}): Promise<AutomationResponse> {
    return this.transport.request<AutomationResponse>({ method: "POST", path: `${dbPath(orgId, databaseId)}/automations`, body }, opts);
  }

  /** Changing what it does, or turning it on, makes it run with the caller's access from then on. */
  updateAutomation(orgId: string, databaseId: string, automationId: string, body: Partial<AutomationInput>, opts: RequestOptions = {}): Promise<AutomationResponse> {
    return this.transport.request<AutomationResponse>({ method: "PATCH", path: automationPath(orgId, databaseId, automationId), body }, opts);
  }

  deleteAutomation(orgId: string, databaseId: string, automationId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request<{ id: string; deleted: true }>({ method: "DELETE", path: automationPath(orgId, databaseId, automationId) }, opts);
  }

  /** The runs of the last 30 days, newest first. */
  listAutomationRuns(orgId: string, databaseId: string, automationId: string, page: { cursor?: string; limit?: number } = {}, opts: RequestOptions = {}): Promise<ListAutomationRunsResponse> {
    const query = new URLSearchParams();
    if (page.cursor) query.set("cursor", page.cursor);
    if (page.limit !== undefined) query.set("limit", String(page.limit));
    const search = query.size > 0 ? `?${query.toString()}` : "";
    return this.transport.request<ListAutomationRunsResponse>({ method: "GET", path: `${automationPath(orgId, databaseId, automationId)}/runs${search}` }, opts);
  }

  /** A failed or skipped run, tried again from the action it stopped at. */
  retryAutomationRun(orgId: string, databaseId: string, automationId: string, runId: string, opts: RequestOptions = {}): Promise<AutomationRunResponse> {
    return this.transport.request<AutomationRunResponse>(
      { method: "POST", path: `${automationPath(orgId, databaseId, automationId)}/runs/${encodeURIComponent(runId)}/retry` },
      opts,
    );
  }

  /** POST …/formulas/check — what a formula gives on this database, without saving it (KA-3). */
  checkFormula(orgId: string, databaseId: string, source: string, opts: RequestOptions = {}): Promise<CheckFormulaResponse> {
    return this.transport.request<CheckFormulaResponse>({ method: "POST", path: `${orgPath(orgId)}/formulas/check`, body: { databaseId, source } }, opts);
  }

  /** GET …/my-tasks — rows naming the caller in a person property that are not done (KD-11). */
  myTasks(orgId: string, opts: RequestOptions = {}): Promise<MyTasksResponse> {
    return this.transport.request<MyTasksResponse>({ method: "GET", path: `${orgPath(orgId)}/my-tasks` }, opts);
  }
}

function orgPath(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}

function relPath(orgId: string, rowId: string, propertyId: string): string {
  return `${orgPath(orgId)}/pages/${encodeURIComponent(rowId)}/relations/${encodeURIComponent(propertyId)}`;
}

function automationPath(orgId: string, databaseId: string, automationId: string): string {
  return `${dbPath(orgId, databaseId)}/automations/${encodeURIComponent(automationId)}`;
}

function dbPath(orgId: string, databaseId: string): string {
  return `${orgPath(orgId)}/databases/${encodeURIComponent(databaseId)}`;
}
