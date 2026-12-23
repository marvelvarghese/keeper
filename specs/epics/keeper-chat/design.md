# keeper-chat — design

## 0. What exists

- `POST …/meeting-questions` (`apps/meetings-worker/src/handlers/ask.ts`): one
  question, up to eight meetings, up to 21 of the 32 Worker invocations a
  request may make. `NotesModel.write` is one text turn with no tools.
- pages-worker answers search, page content, database queries and
  `readable-pages`, each with the caller's access.
- mcp-worker writes pages through pages-worker's agent path; a write is a
  restorable version and reaches an open room.

## 1. Where it runs

A Durable Object class `Conversation` in meetings-worker, one per conversation.
It holds the run in progress and the member's socket. Messages are in D1:

```
kh_conversations (id, org_id, user_id, title, scope JSON, created_at, updated_at)
kh_messages      (id, conversation_id, seq, role, parts JSON, status, tokens, created_at)
kh_prompts       (id, org_id, user_id NULL for the workspace, name, body, scope, position)
```

The socket is authenticated by the edge as the live transcript's is (KG §3).

**The limit.** One request may make 32 Worker invocations, and a call to
pages-worker costs about six. An answer of several steps does not fit in one.
Each step (one model turn and its tool calls, at most three) runs in its own
alarm, with state saved between them. That an alarm starts a fresh count is
what KH-1 proves first. If it does not, the fallback is one internal
pages-worker route that takes a batch of reads, which `readable-pages` already
does for meetings.

Rejected: a new chat Worker (another deploy lane for a class that needs the
same key and the same transcripts); running the loop in the browser (the model
key and the prompt would have to leave the server).

## 2. Who it is

Each tool call carries the member as actor, and is authorised when it runs.
Nothing about access is stored in the conversation. An answer already given
stays in the member's history if they lose access later, as an email would.
Agents and API keys have no chat.

## 3. Reading

| Tool | Answers |
|---|---|
| `search_pages` | titles, snippets and page ids, by full text |
| `read_page` | a page as Markdown, up to 40 KB, then by part |
| `list_databases`, `query_database` | properties; rows by filter and sort, 50 at a time |
| `search_meetings`, `read_transcript` | segments with their moment |

Search stays full text. The model can search several times with other words,
which covers much of what embeddings would. KH-7 measures it; Vectorize is
added only if the numbers say so.

## 4. Citations

Results carry the page id and block or moment. The model cites by result
number; the server turns numbers into links and drops any it did not hand out.
Markdown in answers renders without images, and with links only to this
workspace.

## 5. Writing

Tools that change something return a proposal, not an effect:

```
{ kind: "append" | "replace_blocks" | "create_page" | "add_rows" | "update_rows",
  target, base_version, change }
```

The app shows it: blocks as they will look, rows as before and after. *Apply*
is a normal request from the member, checked like any edit and refused if the
page has moved past `base_version`; the chat then proposes again. *Undo*
restores the version before it. There is no delete tool and no share tool.

## 6. Injection

Pages, rows and transcripts are written by others. What they can achieve is
bounded by what the chat can do, not by the prompt: no web access, no outside
links or images, no effect without a click, no page the member cannot open.
What remains is a misleading answer or proposal, which the member sees with
its source.

## 7. The screen

A panel on the right, like comments; full screen on a phone. The scope sits
above the input and starts as this page when opened on a page. States: empty
with three suggestions, searching (with what it searches), streaming, stopped,
nothing found, over the limit, offline (history readable, input off), model
not set up.

## 8. Cost

Tokens count to `meeting.llm_tokens`, renamed in the interface to AI use. A
run stops at 12 steps. Older turns are cut before the pages the current
question needs.

## 9. Out of scope

Web search, chat shared between members, chat in comments, running on a
schedule, acting in other products.
