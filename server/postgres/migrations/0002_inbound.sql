CREATE TABLE voice_core.inbound_lines (
	id text PRIMARY KEY,
	provider text NOT NULL DEFAULT '',
	numbers jsonb,
	allowed_addresses jsonb,
	allow_any_address boolean NOT NULL DEFAULT false,
	auth_username text NOT NULL DEFAULT '',
	password_sealed bytea,
	encryption text NOT NULL,
	country_code text NOT NULL DEFAULT '',
	max_lines integer NOT NULL,
	ringing_seconds integer NOT NULL,
	price_per_minute_usd numeric(10, 4) NOT NULL DEFAULT 0,
	allowed_callers jsonb,
	blocked_callers jsonb,
	reject_anonymous boolean NOT NULL DEFAULT false,
	hours jsonb,
	paused boolean NOT NULL DEFAULT false,
	session jsonb NOT NULL,
	after_hours_session jsonb,
	livekit_trunk_id text NOT NULL DEFAULT '',
	livekit_rule_id text NOT NULL DEFAULT '',
	status text NOT NULL,
	error text NOT NULL DEFAULT '',
	created_at timestamptz NOT NULL,
	updated_at timestamptz NOT NULL
);

-- line_id has no foreign key: the history of calls outlives the line. The price is copied for the
-- same reason.
ALTER TABLE voice_core.calls
	ALTER COLUMN trunk_id DROP NOT NULL,
	ADD COLUMN direction text NOT NULL DEFAULT 'outbound',
	ADD COLUMN line_id text,
	ADD COLUMN called_number text NOT NULL DEFAULT '',
	ADD COLUMN sip_call_id text,
	ADD COLUMN line_price_usd numeric(10, 4) NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX calls_by_sip_id ON voice_core.calls (sip_call_id) WHERE sip_call_id IS NOT NULL;
CREATE INDEX calls_live_inbound ON voice_core.calls (line_id) WHERE status IN ('ringing', 'in_call');
CREATE INDEX sessions_live_room ON voice_core.sessions (room) WHERE status IN ('pending', 'active', 'paused');
