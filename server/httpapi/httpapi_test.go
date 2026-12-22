package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/engine"
	"github.com/googlebume/voice-call-core/server/internal/testdb"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/secretbox"
)

const (
	allKey    = "all-tenants-key-all-tenants-key-0001"
	acmeKey   = "acme-only-key-acme-only-key-acme-0002"
	internal  = "internal-token-internal-token-000003"
	clientKey = "client-secret-client-secret-00000004"
)

type quietRooms struct{}

func (quietRooms) ExistingRooms(context.Context, []string) (map[string]bool, error) {
	return map[string]bool{}, nil
}
func (quietRooms) DeleteRoom(context.Context, string) error           { return nil }
func (quietRooms) RoomHasAgent(context.Context, string) (bool, error) { return true, nil }

type quietSIP struct{ livekit.NoopSIPClient }

func (quietSIP) EnsureOutboundTrunk(context.Context, livekit.OutboundTrunkInput) (string, error) {
	return "ST_1", nil
}

func (quietSIP) EnsureInboundLine(context.Context, livekit.InboundLineInput) (livekit.InboundLineIDs, error) {
	return livekit.InboundLineIDs{TrunkID: "ST_2", RuleID: "SDR_2"}, nil
}
func (quietSIP) DeleteInboundLine(context.Context, livekit.InboundLineIDs) error { return nil }

func serve(t *testing.T, change func(*engine.Options, *Options)) *httptest.Server {
	t.Helper()
	tokens, err := livekit.NewIssuer(livekit.Config{
		URL: "ws://livekit.test", APIKey: "key", APISecret: "secret-secret-secret-secret-secret", AgentName: "voice-agent",
		TokenTTL: 30 * time.Minute, RoomEmptyTimeout: time.Minute, RoomDepartureTimeout: time.Minute, RoomMaxParticipants: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	key := secretbox.Key{1}
	core := engine.Options{
		Store:    testdb.New(t),
		LiveKit:  engine.LiveKit{Tokens: tokens, Agents: livekit.NewNoopAgentDispatcher(), Rooms: quietRooms{}, SIP: quietSIP{}},
		Settings: engine.Settings{SecretKey: &key}, Logger: quiet,
	}
	keys, err := ParseAPIKeys(allKey + "=*, " + acmeKey + "=acme")
	if err != nil {
		t.Fatal(err)
	}
	options := Options{Auth: keys, ClientSecret: clientKey, InternalToken: internal, Origins: []string{"https://app.example"}, Logger: quiet}
	if change != nil {
		change(&core, &options)
	}
	if options.Engine, err = engine.New(core); err != nil {
		t.Fatal(err)
	}
	api, err := New(options)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(api.Handler())
	t.Cleanup(func() {
		server.Close()
		api.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = options.Engine.Wait(ctx)
	})
	return server
}

// send returns the status and the answer. The key goes as a bearer, "internal" as the worker's header.
func send(t *testing.T, server *httptest.Server, key, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	switch value := body.(type) {
	case nil:
	case string:
		reader = strings.NewReader(value)
	default:
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	request, err := http.NewRequest(method, server.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	if key == internal {
		request.Header.Set("X-Internal-Token", key)
	} else {
		request.Header.Set("Authorization", "Bearer "+key)
	}
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	answer := map[string]any{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &answer); err != nil {
			t.Fatalf("%s %s: %v: %s", method, path, err, raw)
		}
	}
	return response.StatusCode, answer
}

func want(t *testing.T, status int, code string, gotStatus int, answer map[string]any) {
	t.Helper()
	got := ""
	if problem, ok := answer["error"].(map[string]any); ok {
		got, _ = problem["code"].(string)
	}
	if gotStatus != status || got != code {
		t.Fatalf("want %d %q, got %d: %v", status, code, gotStatus, answer)
	}
}

func dig(t *testing.T, value any, path ...string) any {
	t.Helper()
	for _, key := range path {
		next, ok := value.(map[string]any)
		if !ok {
			t.Fatalf("no %v in %v", path, value)
		}
		value = next[key]
	}
	return value
}

func newSession(user string) map[string]any {
	return map[string]any{"user_id": user, "system_prompt": "Help.", "metadata": map[string]string{"crm": "7"}}
}

func TestSessionOverHTTP(t *testing.T) {
	server := serve(t, nil)
	status, made := send(t, server, acmeKey, "POST", "/v1/sessions", newSession("u1"))
	want(t, 201, "", status, made)
	id := dig(t, made, "session", "id").(string)
	client := made["client_token"].(string)
	if dig(t, made, "connection", "token") == "" || dig(t, made, "connection", "url") != "ws://livekit.test" {
		t.Fatalf("connection %v", made)
	}

	status, config := send(t, server, internal, "GET", "/internal/v1/sessions/"+id+"/agent-config", nil)
	want(t, 200, "", status, config)
	for _, field := range []string{
		"session_id", "profile", "channel", "locale", "follow_spoken_language", "system_prompt", "realtime_model", "voice_provider", "transcribe_model",
		"realtime_voice", "temperature", "speed", "vad_silence_ms", "vad_prefix_padding_ms", "duration_limit_seconds", "greeting_mode", "kb_lookup_enabled",
		"kb_lookup_max_calls", "soft_min_seconds", "soft_max_seconds", "wrap_up_after_seconds", "overtime_after_seconds", "end_by_seconds", "live_backend_model",
		"live_backend_reasoning_effort", "is_resume", "resume_count", "away_seconds", "turn_index_base", "transcript_offset_base_ms", "remaining_seconds",
		"absence_grace_seconds", "history", "previous_resume_lines", "outcomes", "metadata",
	} {
		if value, ok := config[field]; !ok || value == nil {
			t.Errorf("agent-config has no %s", field)
		}
	}
	if config["system_prompt"] != "Help." || dig(t, config, "metadata", "crm") != "7" {
		t.Fatalf("config %v", config)
	}

	events := "/internal/v1/sessions/" + id + "/events"
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, body := range []string{
		`{"event":"agent_ready","occurred_at":"` + now + `"}`,
		`{"event":"started","occurred_at":"` + now + `","from_a_newer_worker":1}`,
		`{"event":"turn","occurred_at":"` + now + `","turn":{"turn_index":0,"speaker":"agent","text":"Hello","offset_ms":10}}`,
		`{"event":"usage","occurred_at":"` + now + `","usage":{"role":"voice","provider":"gemini","model":"gemini-3.8-live","input_text_tokens":10,"input_audio_tokens":100,"cached_input_text_tokens":0,"cached_input_audio_tokens":0,"output_text_tokens":0,"output_audio_tokens":100}}`,
	} {
		status, answer := send(t, server, internal, "POST", events, body)
		want(t, 200, "", status, answer)
	}
	status, answer := send(t, server, internal, "POST", events, `{"event":"usage","occurred_at":"`+now+`","usage":{"role":"voice","provider":"gemini","model":"m"}}`)
	want(t, 422, "validation_failed", status, answer)

	status, answer = send(t, server, client, "POST", "/v1/client/sessions/"+id+"/pause", `{"paused":true}`)
	want(t, 200, "", status, answer)
	if answer["status"] != "paused" || dig(t, answer, "timing", "paused") != true {
		t.Fatalf("pause %v", answer)
	}
	status, answer = send(t, server, client, "POST", "/v1/client/sessions/"+id+"/pause", `{}`)
	want(t, 422, "validation_failed", status, answer)
	status, answer = send(t, server, client, "POST", "/v1/client/sessions/"+id+"/token", nil)
	want(t, 200, "", status, answer)
	status, answer = send(t, server, client, "POST", "/v1/client/sessions/"+id+"/end", nil)
	want(t, 200, "", status, answer)
	status, answer = send(t, server, client, "POST", "/v1/client/sessions/"+id+"/token", nil)
	want(t, 410, "session_ended", status, answer)

	status, answer = send(t, server, acmeKey, "GET", "/v1/sessions/"+id, nil)
	want(t, 200, "", status, answer)
	if len(answer["transcript"].([]any)) != 1 || answer["cost_usd"].(float64) <= 0 || answer["system_prompt"] != nil {
		t.Fatalf("report %v", answer)
	}
	status, answer = send(t, server, acmeKey, "GET", "/v1/usage", nil)
	want(t, 200, "", status, answer)
	if len(answer["models"].([]any)) != 1 {
		t.Fatalf("usage %v", answer)
	}
	status, answer = send(t, server, internal, "GET", "/internal/v1/sessions/"+id+"/agent-config", nil)
	want(t, 404, "not_found", status, answer)
}

func TestWhoMayDoWhat(t *testing.T) {
	server := serve(t, nil)
	_, made := send(t, server, acmeKey, "POST", "/v1/sessions", newSession("u1"))
	id, client := dig(t, made, "session", "id").(string), made["client_token"].(string)
	other := newSession("u2")
	other["tenant_id"] = "globex"
	_, foreign := send(t, server, allKey, "POST", "/v1/sessions", other)
	foreignID := dig(t, foreign, "session", "id").(string)

	expired := clientTokens{secret: []byte(clientKey)}.issue(kindSession, uuid.MustParse(id), time.Now().Add(-time.Second))
	ticket := clientTokens{secret: []byte(clientKey)}.issue(kindTicket, uuid.MustParse(id), time.Now().Add(time.Hour))
	cases := []struct {
		name, key, method, path string
		body                    any
		status                  int
		code                    string
	}{
		{"no key", "", "GET", "/v1/sessions", nil, 401, "unauthorized"},
		{"client token on the host API", client, "GET", "/v1/sessions/" + id, nil, 401, "unauthorized"},
		{"foreign session", acmeKey, "GET", "/v1/sessions/" + foreignID, nil, 404, "not_found"},
		{"ending a foreign session", acmeKey, "POST", "/v1/sessions/" + foreignID + "/end", nil, 404, "not_found"},
		{"foreign tenant", acmeKey, "POST", "/v1/sessions", other, 403, "forbidden"},
		{"all tenants need a name", allKey, "GET", "/v1/sessions", nil, 422, "validation_failed"},
		{"raising own limits", acmeKey, "PUT", "/v1/tenants/acme/limits", `{"tenant_minutes":9}`, 403, "forbidden"},
		{"trunks", acmeKey, "GET", "/v1/trunks", nil, 403, "forbidden"},
		{"token of another session", client, "GET", "/v1/client/sessions/" + foreignID, nil, 401, "unauthorized"},
		{"expired token", expired, "GET", "/v1/client/sessions/" + id, nil, 401, "unauthorized"},
		{"queue token for a session", ticket, "GET", "/v1/client/sessions/" + id, nil, 401, "unauthorized"},
		{"changed token", client + "x", "GET", "/v1/client/sessions/" + id, nil, 401, "unauthorized"},
		{"API key on the client API", allKey, "GET", "/v1/client/sessions/" + id, nil, 401, "unauthorized"},
		{"worker API with an API key", allKey, "GET", "/internal/v1/sessions/" + id + "/agent-config", nil, 401, "unauthorized"},
		{"a typo in a limit", allKey, "PUT", "/v1/tenants/acme/limits", `{"tenant_minute":9}`, 422, "validation_failed"},
		{"second session of a user", acmeKey, "POST", "/v1/sessions", newSession("u1"), 409, "active_session_exists"},
		{"bad id", acmeKey, "GET", "/v1/sessions/1", nil, 404, "not_found"},
		{"no prompt", acmeKey, "POST", "/v1/sessions", `{"user_id":"x"}`, 422, "validation_failed"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			status, answer := send(t, server, c.key, c.method, c.path, c.body)
			want(t, c.status, c.code, status, answer)
		})
	}
}

func TestQueueOverHTTP(t *testing.T) {
	server := serve(t, func(core *engine.Options, _ *Options) { core.Settings.MaxConcurrent = 1 })
	_, first := send(t, server, acmeKey, "POST", "/v1/sessions", newSession("u1"))
	status, waiting := send(t, server, acmeKey, "POST", "/v1/sessions", newSession("u2"))
	want(t, 202, "", status, waiting)
	ticket, token := dig(t, waiting, "queue", "id").(string), waiting["client_token"].(string)
	status, answer := send(t, server, token, "GET", "/v1/client/queue/"+ticket, nil)
	want(t, 202, "", status, answer)
	id := dig(t, first, "session", "id").(string)
	send(t, server, acmeKey, "POST", "/v1/sessions/"+id+"/end", nil)
	status, answer = send(t, server, token, "GET", "/v1/client/queue/"+ticket, nil)
	want(t, 201, "", status, answer)
	status, answer = send(t, server, answer["client_token"].(string), "GET", "/v1/client/sessions/"+dig(t, answer, "session", "id").(string), nil)
	want(t, 200, "", status, answer)
}

func TestRateLimits(t *testing.T) {
	server := serve(t, func(_ *engine.Options, o *Options) { o.Rates.SessionsPerUser = 2 })
	for range 2 {
		send(t, server, acmeKey, "POST", "/v1/sessions", newSession("u1"))
	}
	status, answer := send(t, server, acmeKey, "POST", "/v1/sessions", newSession("u1"))
	want(t, 429, "rate_limited", status, answer)
	status, answer = send(t, server, acmeKey, "POST", "/v1/sessions", newSession("u2"))
	want(t, 201, "", status, answer)
}

func TestTrunkPromptLimitsAndCalls(t *testing.T) {
	server := serve(t, nil)
	status, answer := send(t, server, allKey, "PUT", "/v1/trunks/main", `{"address":"","username":"u","caller_number":"1"}`)
	want(t, 422, "validation_failed", status, answer)
	if dig(t, answer, "error", "fields", "address") != "required" {
		t.Fatalf("fields %v", answer)
	}
	status, answer = send(t, server, allKey, "PUT", "/v1/trunks/main", `{"address":"sip.example.com","username":"u","caller_number":"+380440000000","password":"hunter2-hunter2"}`)
	want(t, 200, "", status, answer)
	if raw, _ := json.Marshal(answer); strings.Contains(string(raw), "hunter2") || answer["has_password"] != true || answer["status"] != "ready" {
		t.Fatalf("trunk %s", raw)
	}
	status, answer = send(t, server, acmeKey, "PUT", "/v1/prompts/hello", `{"text":"Hello {{NAME}}"}`)
	want(t, 200, "", status, answer)
	status, answer = send(t, server, allKey, "GET", "/v1/prompts/hello", nil)
	want(t, 404, "not_found", status, answer)
	status, answer = send(t, server, allKey, "PUT", "/v1/tenants/acme/limits", `{"max_concurrent":3,"tenant_minutes":10}`)
	want(t, 200, "", status, answer)
	status, answer = send(t, server, acmeKey, "GET", "/v1/tenants/acme/limits", nil)
	if status != 200 || answer["tenant_minutes"] != 10.0 {
		t.Fatalf("limits %v", answer)
	}

	calls := map[string]any{
		"trunk_id": "main", "session": map[string]any{"prompt_id": "hello"},
		"callees":  []any{map[string]any{"user_id": "u1", "phone": "+380501112233", "variables": map[string]string{"NAME": "Ira"}}},
		"schedule": map[string]any{"kind": "exact", "scheduled_at": time.Now().Add(time.Hour).UTC()},
	}
	status, answer = send(t, server, acmeKey, "POST", "/v1/calls", calls)
	want(t, 201, "", status, answer)
	id := answer["calls"].([]any)[0].(map[string]any)["id"].(string)
	status, answer = send(t, server, acmeKey, "POST", "/v1/calls/"+id+"/reschedule", `{"kind":"window","window":{"date_from":"2001-01-01","date_to":"2001-01-02","time_from":"09:00","time_to":"18:00","timezone":"Europe/Kyiv"}}`)
	want(t, 422, "validation_failed", status, answer)
	status, answer = send(t, server, acmeKey, "GET", "/v1/calls/"+id, nil)
	want(t, 200, "", status, answer)
	status, answer = send(t, server, acmeKey, "POST", "/v1/calls/"+id+"/cancel", nil)
	want(t, 200, "", status, answer)
	calls["trunk_id"] = "nope"
	status, answer = send(t, server, acmeKey, "POST", "/v1/calls", calls)
	want(t, 409, "trunk_not_configured", status, answer)
	// The history of calls needs its trunk.
	status, answer = send(t, server, allKey, "DELETE", "/v1/trunks/main", nil)
	want(t, 409, "conflict", status, answer)
}

func TestInboundOverHTTP(t *testing.T) {
	server := serve(t, nil)
	line := map[string]any{
		"numbers": []string{"+380440000001"}, "username": "pbx", "password": "hunter2-hunter2",
		"session": map[string]any{"tenant_id": "acme", "system_prompt": "Answer {{CALLER_NUMBER}}."},
	}
	status, answer := send(t, server, acmeKey, "PUT", "/v1/inbound-lines/office", line)
	want(t, 403, "forbidden", status, answer)
	status, answer = send(t, server, allKey, "PUT", "/v1/inbound-lines/office", `{"numbers":["+380440000001"],"session":{"tenant_id":"acme","system_prompt":"x"}}`)
	want(t, 422, "validation_failed", status, answer)
	status, answer = send(t, server, allKey, "PUT", "/v1/inbound-lines/office", line)
	raw, _ := json.Marshal(answer)
	if status != 200 || answer["status"] != "ready" || answer["has_password"] != true || strings.Contains(string(raw), "hunter2") {
		t.Fatalf("line %d %s", status, raw)
	}

	arrival := map[string]any{"line_id": "office", "room": "call-inbound_1", "participant_identity": "sip_1", "from": "380501112233", "to": "+380440000001", "sip_call_id": "SCL_1"}
	status, answer = send(t, server, allKey, "POST", "/internal/v1/inbound-calls", arrival)
	want(t, 401, "unauthorized", status, answer)
	status, answer = send(t, server, internal, "POST", "/internal/v1/inbound-calls", arrival)
	if status != 200 || answer["accepted"] != true {
		t.Fatalf("arrival %d %v", status, answer)
	}
	status, answer = send(t, server, internal, "GET", "/internal/v1/sessions/"+answer["session_id"].(string)+"/agent-config", nil)
	if status != 200 || answer["call_direction"] != "inbound" || answer["system_prompt"] != "Answer +380501112233." {
		t.Fatalf("config %d %v", status, answer)
	}
	status, answer = send(t, server, acmeKey, "GET", "/v1/calls?direction=inbound", nil)
	if calls := answer["calls"].([]any); status != 200 || len(calls) != 1 || calls[0].(map[string]any)["line_id"] != "office" {
		t.Fatalf("calls %d %v", status, answer)
	}
	status, answer = send(t, server, allKey, "DELETE", "/v1/inbound-lines/office", nil)
	want(t, 409, "conflict", status, answer)
	arrival["line_id"] = "nope"
	status, answer = send(t, server, internal, "POST", "/internal/v1/inbound-calls", arrival)
	want(t, 404, "not_found", status, answer)
}

func TestPages(t *testing.T) {
	server := serve(t, nil)
	for _, user := range []string{"a", "b", "c"} {
		send(t, server, acmeKey, "POST", "/v1/sessions", newSession(user))
	}
	seen, after := []any{}, ""
	for range 5 {
		status, answer := send(t, server, acmeKey, "GET", "/v1/sessions?limit=2&after="+after, nil)
		want(t, 200, "", status, answer)
		for _, row := range answer["sessions"].([]any) {
			seen = append(seen, row.(map[string]any)["user_id"])
		}
		next, ok := answer["next"].(string)
		if !ok {
			break
		}
		after = next
	}
	if len(seen) != 3 || seen[0] != "c" || seen[2] != "a" {
		t.Fatalf("pages gave %v", seen)
	}
	status, answer := send(t, server, acmeKey, "GET", "/v1/sessions?after=zzz", nil)
	want(t, 422, "validation_failed", status, answer)
}

func TestCORS(t *testing.T) {
	server := serve(t, nil)
	for origin, allowed := range map[string]string{"https://app.example": "https://app.example", "https://evil.example": ""} {
		request, _ := http.NewRequest("OPTIONS", server.URL+"/v1/client/sessions/x/token", nil)
		request.Header.Set("Origin", origin)
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if got := response.Header.Get("Access-Control-Allow-Origin"); got != allowed || response.StatusCode != 204 {
			t.Errorf("%s: %q %d", origin, got, response.StatusCode)
		}
	}
}

func TestUnknownErrorsStayInside(t *testing.T) {
	server := serve(t, func(_ *engine.Options, o *Options) {
		o.Auth = AuthenticatorFunc(func(*http.Request) (Principal, error) { return Principal{Name: "x"}, errors.New("db password is 123") })
	})
	status, answer := send(t, server, "x", "GET", "/v1/voices", nil)
	want(t, 401, "unauthorized", status, answer)
	if raw, _ := json.Marshal(answer); strings.Contains(string(raw), "123") {
		t.Fatal("the cause leaked")
	}
}

func TestAPIKeysNeedLength(t *testing.T) {
	for _, raw := range []string{"", "short=*", allKey, allKey + "="} {
		if _, err := ParseAPIKeys(raw); err == nil {
			t.Errorf("%q was accepted", raw)
		}
	}
}
