-- 560_meetings_chat
-- The chat over a workspace (keeper-chat KH-1): a member's conversations and
-- their messages.
-- Bounded context: meetings
--
-- A conversation belongs to one member of one workspace and nobody else reads
-- it. The run in progress lives in the conversation's Durable Object
-- (meetings-worker, src/chat/conversation.ts); what is kept is here. A
-- message's parts are JSON: text, what was looked at, and the sources.
--
-- Conventions kept from the baseline: UUID TEXT primary keys (exposed as
-- chat_<32hex> and msg_<32hex>), ISO-8601 TEXT timestamps, public subject ids
-- (usr_...) for members, every statement re-runnable, no triggers, no
-- cross-context foreign keys.

CREATE TABLE IF NOT EXISTS kh_conversations (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  scope      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- table kh_conversations: Every query must scope by org_id and the member's own user_id.
-- column kh_conversations.title: The first question, cut, until the member names it.
-- column kh_conversations.scope: What it asks over, as JSON: everything, one page or one teamspace.

-- A member's conversations, the latest first
CREATE INDEX IF NOT EXISTS kh_conversations_member_idx
  ON kh_conversations (org_id, user_id, updated_at, id);

CREATE TABLE IF NOT EXISTS kh_messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES kh_conversations (id) ON DELETE CASCADE,
  org_id          TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  role            TEXT NOT NULL,
  parts           TEXT NOT NULL,
  status          TEXT NOT NULL,
  error           TEXT,
  tokens          INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL
);

-- table kh_messages: Every query must scope by org_id, and reach a message through its member's conversation.
-- column kh_messages.role: user or assistant.
-- column kh_messages.status: running, done, stopped or failed. A question is always done.
-- column kh_messages.error: Why an answer failed, a code and never text.
-- column kh_messages.tokens: Input and output tokens the answer used, as metered.

-- A conversation in order, and one message per place in it
CREATE UNIQUE INDEX IF NOT EXISTS kh_messages_conversation_idx
  ON kh_messages (conversation_id, seq);

-- Answers still running, for the sweeper
CREATE INDEX IF NOT EXISTS kh_messages_running_idx
  ON kh_messages (created_at) WHERE status = 'running';
