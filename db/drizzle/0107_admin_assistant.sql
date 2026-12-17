-- 0107: the admin console's Claude assistant (17 Dec 2026).
--
-- assistant_sessions   one chat per row, owned by the staff member who opened it. Only the owner
--                      posts into it; a super_admin can read every session, nobody else can.
-- assistant_messages   the conversation exactly as it went to and came back from the Claude API
--                      (content blocks verbatim, thinking and tool calls included), append-only,
--                      with the tokens and the dollar cost of every reply — the monthly cap sums these.
-- assistant_files      documents the assistant made (PDF / design as HTML, spreadsheets as rows).
--
-- There is no delete anywhere: the assistant has no write tools, and the chats are the audit trail.
-- The assistant's read-only database role cannot see these tables (assistant.db-role.ts).
-- Idempotent: safe to run on every boot (bootstrap.ts).

CREATE TABLE IF NOT EXISTS assistant_sessions (
  id          serial PRIMARY KEY,
  user_id     integer NOT NULL,
  title       text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'idle',     -- idle | running | error
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_sessions_user_idx ON assistant_sessions (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS assistant_messages (
  id                  bigserial PRIMARY KEY,
  session_id          integer NOT NULL REFERENCES assistant_sessions(id),
  seq                 integer NOT NULL,
  role                text NOT NULL,              -- user | assistant
  content             jsonb NOT NULL,
  model               text,
  stop_reason         text,
  input_tokens        integer NOT NULL DEFAULT 0,
  output_tokens       integer NOT NULL DEFAULT 0,
  cache_read_tokens   integer NOT NULL DEFAULT 0,
  cache_write_tokens  integer NOT NULL DEFAULT 0,
  cost_usd            numeric(12,6) NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, seq)
);
CREATE INDEX IF NOT EXISTS assistant_messages_created_idx ON assistant_messages (created_at);

CREATE TABLE IF NOT EXISTS assistant_files (
  id          serial PRIMARY KEY,
  session_id  integer NOT NULL REFERENCES assistant_sessions(id),
  user_id     integer NOT NULL,
  kind        text NOT NULL,                      -- pdf | design | sheet
  title       text NOT NULL,
  body        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_files_session_idx ON assistant_files (session_id);

-- Attachments the staff member sent with a message (images, PDFs, text, Excel converted to CSV).
-- Stored here, expanded into the request each time the chat is sent to Claude (deterministically,
-- so the prompt cache still hits). session_id is set when the upload is first sent in a message.
CREATE TABLE IF NOT EXISTS assistant_uploads (
  id          serial PRIMARY KEY,
  user_id     integer NOT NULL,
  session_id  integer REFERENCES assistant_sessions(id),
  name        text NOT NULL,
  media_type  text NOT NULL,                       -- what Claude receives: image/*, application/pdf, text/plain
  kind        text NOT NULL,                       -- image | pdf | text
  size_bytes  integer NOT NULL,
  data        bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_uploads_session_idx ON assistant_uploads (session_id);
