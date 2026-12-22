CREATE TABLE voice_core.sessions (
	id uuid PRIMARY KEY,
	tenant_id text NOT NULL,
	user_id text NOT NULL,
	call_id uuid,
	profile text NOT NULL,
	channel text NOT NULL,
	status text NOT NULL,
	participant_name text NOT NULL DEFAULT '',
	locale text NOT NULL,
	follow_language boolean NOT NULL DEFAULT false,
	greeting text NOT NULL,
	system_prompt text NOT NULL,
	prompt_id text NOT NULL DEFAULT '',
	provider text NOT NULL,
	model text NOT NULL,
	voice text NOT NULL,
	transcribe_model text NOT NULL DEFAULT '',
	backend_model text NOT NULL DEFAULT '',
	backend_effort text NOT NULL DEFAULT '',
	speed double precision NOT NULL,
	temperature double precision NOT NULL,
	vad_silence_ms integer NOT NULL,
	vad_prefix_padding_ms integer NOT NULL,
	room text NOT NULL,
	identity text NOT NULL,
	knowledge_ids jsonb,
	outcomes jsonb,
	metadata jsonb,
	recording_wanted boolean NOT NULL DEFAULT false,
	duration_limit_seconds integer NOT NULL,
	hard_limit_seconds integer NOT NULL,
	closing text NOT NULL,
	soft_min_seconds integer NOT NULL DEFAULT 0,
	soft_max_seconds integer NOT NULL DEFAULT 0,
	started_at timestamptz,
	ended_at timestamptz,
	end_reason text NOT NULL DEFAULT '',
	outcome text NOT NULL DEFAULT '',
	agent_ready_at timestamptz,
	paused_at timestamptz,
	paused_total_ms bigint NOT NULL DEFAULT 0,
	away_since timestamptz,
	away_total_ms bigint NOT NULL DEFAULT 0,
	resume_count integer NOT NULL DEFAULT 0,
	last_resumed_at timestamptz,
	egress_id text NOT NULL DEFAULT '',
	recording_status text NOT NULL DEFAULT 'none',
	recording_key text NOT NULL DEFAULT '',
	recording_mime text NOT NULL DEFAULT '',
	recording_duration_ms bigint NOT NULL DEFAULT 0,
	recording_bytes bigint NOT NULL DEFAULT 0,
	recording_error text NOT NULL DEFAULT '',
	created_at timestamptz NOT NULL,
	updated_at timestamptz NOT NULL
);
CREATE INDEX sessions_live ON voice_core.sessions (tenant_id, user_id) WHERE status IN ('pending', 'active', 'paused');
CREATE INDEX sessions_by_tenant ON voice_core.sessions (tenant_id, created_at DESC, id);
CREATE INDEX sessions_minutes ON voice_core.sessions (tenant_id, started_at);
CREATE INDEX sessions_egress ON voice_core.sessions (egress_id) WHERE egress_id <> '';
CREATE INDEX sessions_recording_open ON voice_core.sessions (ended_at) WHERE recording_status IN ('recording', 'processing');

CREATE TABLE voice_core.turns (
	session_id uuid NOT NULL REFERENCES voice_core.sessions (id) ON DELETE CASCADE,
	turn_index integer NOT NULL,
	speaker text NOT NULL,
	text text NOT NULL,
	offset_ms integer NOT NULL,
	is_resume_reaction boolean NOT NULL DEFAULT false,
	created_at timestamptz NOT NULL,
	PRIMARY KEY (session_id, turn_index)
);

CREATE TABLE voice_core.usage (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	tenant_id text NOT NULL,
	user_id text NOT NULL,
	session_id uuid REFERENCES voice_core.sessions (id) ON DELETE SET NULL,
	role text NOT NULL,
	provider text NOT NULL,
	model text NOT NULL,
	input_text_tokens bigint NOT NULL DEFAULT 0,
	input_audio_tokens bigint NOT NULL DEFAULT 0,
	cached_input_text_tokens bigint NOT NULL DEFAULT 0,
	cached_input_audio_tokens bigint NOT NULL DEFAULT 0,
	output_text_tokens bigint NOT NULL DEFAULT 0,
	output_audio_tokens bigint NOT NULL DEFAULT 0,
	billed_seconds numeric(12, 3) NOT NULL DEFAULT 0,
	web_search_calls bigint NOT NULL DEFAULT 0,
	-- NULL: the price book had no price for this usage. It is not free.
	cost_usd numeric(14, 6),
	occurred_at timestamptz NOT NULL
);
CREATE INDEX usage_by_tenant ON voice_core.usage (tenant_id, occurred_at);
CREATE INDEX usage_by_session ON voice_core.usage (session_id);

CREATE TABLE voice_core.queue (
	id uuid PRIMARY KEY,
	tenant_id text NOT NULL,
	user_id text NOT NULL,
	request jsonb NOT NULL,
	created_at timestamptz NOT NULL,
	last_seen_at timestamptz NOT NULL,
	UNIQUE (tenant_id, user_id)
);
CREATE INDEX queue_order ON voice_core.queue (tenant_id, created_at, id);

CREATE TABLE voice_core.tenant_limits (
	tenant_id text PRIMARY KEY,
	max_concurrent integer,
	tenant_minutes integer,
	user_minutes integer,
	period_start timestamptz,
	period_end timestamptz,
	updated_at timestamptz NOT NULL
);

CREATE TABLE voice_core.prompts (
	tenant_id text NOT NULL DEFAULT '',
	id text NOT NULL,
	text text NOT NULL,
	defaults jsonb,
	version integer NOT NULL DEFAULT 1,
	updated_at timestamptz NOT NULL,
	PRIMARY KEY (tenant_id, id)
);

CREATE TABLE voice_core.trunks (
	id text PRIMARY KEY,
	provider text NOT NULL DEFAULT '',
	address text NOT NULL,
	port integer NOT NULL,
	transport text NOT NULL,
	auth_username text NOT NULL,
	password_sealed bytea,
	caller_number text NOT NULL,
	from_user text NOT NULL DEFAULT '',
	number_format text NOT NULL,
	max_lines integer NOT NULL,
	ringing_seconds integer NOT NULL,
	price_per_minute_usd numeric(10, 4) NOT NULL DEFAULT 0,
	paused boolean NOT NULL DEFAULT false,
	livekit_trunk_id text NOT NULL DEFAULT '',
	status text NOT NULL DEFAULT 'not_configured',
	error text NOT NULL DEFAULT '',
	created_at timestamptz NOT NULL,
	updated_at timestamptz NOT NULL
);

CREATE TABLE voice_core.calls (
	id uuid PRIMARY KEY,
	tenant_id text NOT NULL,
	user_id text NOT NULL,
	trunk_id text NOT NULL REFERENCES voice_core.trunks (id),
	kind text NOT NULL,
	phone text NOT NULL,
	schedule_kind text NOT NULL,
	"window" jsonb,
	scheduled_at timestamptz NOT NULL,
	request jsonb NOT NULL,
	duration_limit_seconds integer NOT NULL,
	next_attempt_at timestamptz,
	max_attempts integer NOT NULL,
	retry_minutes integer NOT NULL,
	attempts_made integer NOT NULL DEFAULT 0,
	status text NOT NULL,
	failure_reason text NOT NULL DEFAULT '',
	session_id uuid,
	answered_at timestamptz,
	ended_at timestamptz,
	talk_seconds integer NOT NULL DEFAULT 0,
	created_at timestamptz NOT NULL,
	updated_at timestamptz NOT NULL
);
CREATE INDEX calls_due ON voice_core.calls (trunk_id, next_attempt_at) WHERE status = 'scheduled';
CREATE INDEX calls_live ON voice_core.calls (trunk_id) WHERE status IN ('dialing', 'in_call');
CREATE INDEX calls_by_tenant ON voice_core.calls (tenant_id, created_at DESC, id);

CREATE TABLE voice_core.dials (
	id uuid PRIMARY KEY,
	call_id uuid NOT NULL REFERENCES voice_core.calls (id) ON DELETE CASCADE,
	attempt_no integer NOT NULL,
	session_id uuid,
	result text NOT NULL,
	sip_status integer,
	detail text NOT NULL DEFAULT '',
	started_at timestamptz NOT NULL,
	answered_at timestamptz,
	ended_at timestamptz,
	UNIQUE (call_id, attempt_no)
);

CREATE TABLE voice_core.outbox (
	id uuid PRIMARY KEY,
	type text NOT NULL,
	tenant_id text NOT NULL,
	session_id uuid,
	call_id uuid,
	occurred_at timestamptz NOT NULL,
	attempts integer NOT NULL DEFAULT 0,
	next_attempt_at timestamptz NOT NULL,
	last_error text NOT NULL DEFAULT ''
);
CREATE INDEX outbox_due ON voice_core.outbox (next_attempt_at);
