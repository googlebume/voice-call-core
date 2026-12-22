package engine

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/internal/testdb"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/pricing"
	"github.com/googlebume/voice-call-core/server/secretbox"
	"github.com/googlebume/voice-call-core/server/session"
)

var testConfig = livekit.Config{
	URL: "ws://livekit.test", APIKey: "key", APISecret: "secret-secret-secret-secret-secret", AgentName: "voice-agent",
	TokenTTL: 30 * time.Minute, RoomEmptyTimeout: time.Minute, RoomDepartureTimeout: time.Minute, RoomMaxParticipants: 3,
}

// world is LiveKit, the clock and the host, all in memory.
type world struct {
	mu         sync.Mutex
	at         time.Time
	dispatched []string
	onDispatch func(room string) error
	dialed     []livekit.SIPCallInput
	onDial     func(livekit.SIPCallInput) error
	trunkErr   error
	probeErr   error
	deleted    []string
	lines      []livekit.InboundLineInput
	lineErr    error
	unlined    []livekit.InboundLineIDs
	goneRooms  map[string]bool
	noAgent    map[string]bool
	egress     livekit.RecordingResult
	stopped    []string
	events     []Event
	sinkErr    error
	refuse     map[Action]error
}

func (w *world) now() time.Time { w.mu.Lock(); defer w.mu.Unlock(); return w.at }
func (w *world) advance(d time.Duration) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.at = w.at.Add(d)
}

func (w *world) Dispatch(_ context.Context, in livekit.DispatchInput) error {
	w.mu.Lock()
	w.dispatched = append(w.dispatched, in.Room)
	fn := w.onDispatch
	w.mu.Unlock()
	if fn != nil {
		return fn(in.Room)
	}
	return nil
}

func (w *world) ExistingRooms(_ context.Context, names []string) (map[string]bool, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	found := map[string]bool{}
	for _, name := range names {
		found[name] = !w.goneRooms[name]
	}
	return found, nil
}

func (w *world) DeleteRoom(_ context.Context, name string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.deleted = append(w.deleted, name)
	return nil
}

func (w *world) RoomHasAgent(_ context.Context, name string) (bool, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return !w.noAgent[name], nil
}

func (w *world) EnsureOutboundTrunk(context.Context, livekit.OutboundTrunkInput) (string, error) {
	return "ST_1", w.trunkErr
}
func (w *world) EnsureInboundLine(_ context.Context, in livekit.InboundLineInput) (livekit.InboundLineIDs, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.lines = append(w.lines, in)
	return livekit.InboundLineIDs{TrunkID: "ST_in", RuleID: "SDR_in"}, w.lineErr
}
func (w *world) DeleteInboundLine(_ context.Context, ids livekit.InboundLineIDs) error {
	w.unlined = append(w.unlined, ids)
	return nil
}
func (w *world) ProbeSIP(context.Context, string) error { return w.probeErr }
func (w *world) CreateParticipant(_ context.Context, in livekit.SIPCallInput) error {
	w.mu.Lock()
	w.dialed = append(w.dialed, in)
	fn := w.onDial
	w.mu.Unlock()
	if fn != nil {
		return fn(in)
	}
	return nil
}

func (w *world) StartRoomAudioRecording(_ context.Context, in livekit.StartRecordingInput) (livekit.RecordingHandle, error) {
	return livekit.RecordingHandle{EgressID: "EG_1", Key: in.Key}, nil
}
func (w *world) StopRecording(_ context.Context, id string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.stopped = append(w.stopped, id)
	return nil
}
func (w *world) GetRecording(context.Context, string) (livekit.RecordingResult, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.egress, nil
}

func (w *world) Deliver(_ context.Context, event Event) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.sinkErr != nil {
		return w.sinkErr
	}
	w.events = append(w.events, event)
	return nil
}

func (w *world) kinds() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	kinds := []string{}
	for _, event := range w.events {
		kinds = append(kinds, event.Type)
	}
	slices.Sort(kinds)
	return kinds
}

type testPolicy struct {
	StoredPolicy
	w *world
}

func (p testPolicy) Authorize(_ context.Context, action Action, _ Subject) error {
	return p.w.refuse[action]
}

type knowledgeFunc func(KnowledgeQuery) ([]string, error)

func (f knowledgeFunc) Search(_ context.Context, q KnowledgeQuery) ([]string, error) { return f(q) }

func start(t *testing.T, change func(*Options)) (*Engine, *world) {
	t.Helper()
	db := testdb.New(t)
	w := &world{at: time.Date(2026, 5, 10, 9, 0, 0, 0, time.UTC), goneRooms: map[string]bool{}, noAgent: map[string]bool{}, refuse: map[Action]error{}}
	db.Now = w.now
	tokens, err := livekit.NewIssuer(testConfig)
	if err != nil {
		t.Fatal(err)
	}
	key := secretbox.Key{1, 2, 3}
	options := Options{
		Store:    db,
		LiveKit:  LiveKit{Tokens: tokens, Agents: w, Rooms: w, SIP: w, Egress: w},
		Settings: Settings{SecretKey: &key, AgentWait: 5 * time.Second, Recording: livekit.S3Target{Bucket: "records"}},
		Policy:   testPolicy{StoredPolicy{Store: db, Now: w.now}, w}, Sink: w,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), Now: w.now,
	}
	if change != nil {
		change(&options)
	}
	e, err := New(options)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { settle(t, e) })
	return e, w
}

func settle(t *testing.T, e *Engine) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := e.Wait(ctx); err != nil {
		t.Fatal("background work did not finish: ", err)
	}
}

func must[T any](t *testing.T) func(T, error) T {
	return func(value T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
}

func check(t *testing.T, ok bool, format string, args ...any) {
	t.Helper()
	if !ok {
		t.Fatalf(format, args...)
	}
}

func ask(user string) SessionRequest {
	return SessionRequest{TenantID: "acme", UserID: user, SystemPrompt: "Help the person.", DurationLimitSeconds: 600}
}

func begin(t *testing.T, e *Engine, request SessionRequest) *session.Session {
	t.Helper()
	started := must[Started](t)(e.CreateSession(context.Background(), request))
	check(t, started.Session != nil, "queued instead of started")
	report(t, e, started.Session.ID, AgentEvent{Kind: "agent_ready"})
	report(t, e, started.Session.ID, AgentEvent{Kind: "started"})
	return started.Session
}

func report(t *testing.T, e *Engine, id uuid.UUID, event AgentEvent) {
	t.Helper()
	if err := e.RecordAgentEvent(context.Background(), id, event); err != nil {
		t.Fatalf("%s: %v", event.Kind, err)
	}
}

func load(t *testing.T, e *Engine, id uuid.UUID) *session.Session {
	t.Helper()
	return must[*session.Session](t)(e.Session(context.Background(), "", id))
}

func turn(index int, speaker session.Speaker, text string) *session.Turn {
	return &session.Turn{TurnIndex: index, Speaker: speaker, Text: text, OffsetMs: index * 1000}
}

func TestMigrateTwice(t *testing.T) {
	db := testdb.New(t)
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestSessionFromStartToReport(t *testing.T) {
	ctx := context.Background()
	e, w := start(t, nil)
	row := begin(t, e, ask("u1"))
	report(t, e, row.ID, AgentEvent{Kind: "turn", Turn: turn(0, session.SpeakerAgent, "Hello")})
	report(t, e, row.ID, AgentEvent{Kind: "turn", Turn: turn(1, session.SpeakerUser, "Hi")})
	report(t, e, row.ID, AgentEvent{Kind: "turn", Turn: turn(1, session.SpeakerUser, "Hi")}) // the worker repeats after a lost answer
	w.advance(90 * time.Second)
	usage := &pricing.Usage{Role: "voice", Provider: "openai", Model: "gpt-realtime-2.1", InputAudioTokens: 1000, OutputAudioTokens: 1000}
	report(t, e, row.ID, AgentEvent{Kind: "usage", Usage: usage})
	report(t, e, row.ID, AgentEvent{Kind: "ended", EndReason: session.EndAgentHangup, Outcome: "solved"})
	// The person's own hangup comes second and changes nothing.
	must[*session.Session](t)(e.End(ctx, "acme", row.ID))
	w.advance(2 * time.Second)
	report(t, e, row.ID, AgentEvent{Kind: "usage", Usage: &pricing.Usage{Role: "voice", Provider: "nobody", Model: "secret", InputTextTokens: 5}})
	settle(t, e)

	got := must[Report](t)(e.Report(ctx, "acme", row.ID))
	check(t, got.Session.Status == session.StatusEnded && got.Session.EndReason == session.EndAgentHangup && got.Session.Outcome == "solved", "ended as %+v", got.Session)
	check(t, len(got.Turns) == 2, "turns: %v", got.Turns)
	check(t, len(got.Usage) == 2 && got.CostUSD > 0 && got.Unpriced, "usage %+v cost %v unpriced %v", got.Usage, got.CostUSD, got.Unpriced)
	check(t, got.Session.Elapsed(w.now()) == 90*time.Second, "talked %v", got.Session.Elapsed(w.now()))

	e.deliverEvents(ctx)
	check(t, slices.Equal(w.kinds(), []string{"session.started"}), "the end was told too early: %v", w.kinds())
	w.advance(10 * time.Second)
	e.deliverEvents(ctx)
	e.deliverEvents(ctx)
	check(t, slices.Equal(w.kinds(), []string{"session.ended", "session.started"}), "events: %v", w.kinds())

	_, err := e.Report(ctx, "other", row.ID)
	check(t, errors.Is(err, fault.ErrNotFound), "another tenant got %v", err)
	_, _, err = e.Token(ctx, "acme", row.ID)
	check(t, fault.CodeOf(err) == "session_ended", "token after the end: %v", err)
	_, err = e.AgentConfig(ctx, row.ID)
	check(t, errors.Is(err, fault.ErrNotFound), "config after the end: %v", err)
}

func TestSinkOutageIsRetried(t *testing.T) {
	ctx := context.Background()
	e, w := start(t, nil)
	w.sinkErr = errors.New("host is down")
	begin(t, e, ask("u1"))
	e.deliverEvents(ctx)
	w.sinkErr = nil
	e.deliverEvents(ctx)
	check(t, len(w.kinds()) == 0, "retried at once")
	w.advance(11 * time.Second)
	e.deliverEvents(ctx)
	check(t, len(w.kinds()) == 1, "events: %v", w.kinds())
}

func TestLeaveAndReturn(t *testing.T) {
	ctx := context.Background()
	e, w := start(t, func(o *Options) { o.Settings.MaxResumes = 1 })
	row := begin(t, e, ask("u1"))
	report(t, e, row.ID, AgentEvent{Kind: "turn", Turn: turn(0, session.SpeakerAgent, "Hello")})
	w.advance(time.Minute)
	report(t, e, row.ID, AgentEvent{Kind: "user_left"})
	check(t, load(t, e, row.ID).IsAbandoned(), "not marked away")

	w.advance(30 * time.Second)
	w.onDispatch = func(string) error { return errors.New("LiveKit is down") }
	_, _, err := e.Token(ctx, "acme", row.ID)
	check(t, errors.Is(err, fault.ErrUnavailable), "failed dispatch gave %v", err)
	check(t, load(t, e, row.ID).IsAbandoned() && load(t, e, row.ID).ResumeCount == 0, "a failed return was counted")

	w.onDispatch = nil
	back, token, err := e.Token(ctx, "acme", row.ID)
	check(t, err == nil && token.Token != "" && back.ResumeCount == 1, "return: %v", err)
	report(t, e, row.ID, AgentEvent{Kind: "user_returned"})
	config := must[AgentConfig](t)(e.AgentConfig(ctx, row.ID))
	check(t, config.TurnIndexBase == 1 && len(config.History) == 1 && config.Session.AwayTotalMs == 30_000 && config.Session.ResumeCount == 1,
		"config %+v", config)
	check(t, len(w.dispatched) == 2, "dispatches: %v", w.dispatched)

	// A reload within the grace time is not a return: the agent is still there.
	must2(t, e, row.ID)
	check(t, len(w.dispatched) == 2, "a second agent was called")

	report(t, e, row.ID, AgentEvent{Kind: "user_left"})
	_, _, err = e.Token(ctx, "acme", row.ID)
	check(t, fault.CodeOf(err) == "resume_limit", "second return: %v", err)
}

func must2(t *testing.T, e *Engine, id uuid.UUID) {
	t.Helper()
	if _, _, err := e.Token(context.Background(), "", id); err != nil {
		t.Fatal(err)
	}
}

func TestPauseStopsTheClock(t *testing.T) {
	ctx := context.Background()
	e, w := start(t, nil)
	row := begin(t, e, ask("u1"))
	w.advance(time.Minute)
	must[*session.Session](t)(e.SetPaused(ctx, "acme", row.ID, true))
	w.advance(20 * time.Minute)
	e.closeOverdue(ctx)
	check(t, !load(t, e, row.ID).IsTerminal(), "closed during a pause")
	resumed := must[*session.Session](t)(e.SetPaused(ctx, "acme", row.ID, false))
	timing := e.Timing(resumed)
	check(t, timing.ElapsedSeconds == 60 && timing.RemainingSeconds == 540, "timing %+v", timing)
	w.advance(9*time.Minute + time.Second)
	e.closeOverdue(ctx)
	ended := load(t, e, row.ID)
	check(t, ended.EndReason == session.EndTimeout && ended.Outcome == session.OutcomeTimeout, "ended %+v", ended)
}

func TestLostPauseAndOrphan(t *testing.T) {
	ctx := context.Background()
	e, w := start(t, nil)
	row := begin(t, e, ask("u1"))
	orphan := must[Started](t)(e.CreateSession(ctx, ask("u2"))).Session
	must[*session.Session](t)(e.SetPaused(ctx, "", row.ID, true))
	w.advance(31 * time.Minute)
	e.markLostPauses(ctx)
	check(t, !load(t, e, row.ID).IsAbandoned(), "the room exists, the pause is real")
	w.goneRooms[row.Room] = true
	e.markLostPauses(ctx)
	check(t, load(t, e, row.ID).IsAbandoned(), "lost pause kept")
	e.closeOverdue(ctx)
	check(t, load(t, e, orphan.ID).Status == session.StatusFailed, "orphan is %s", load(t, e, orphan.ID).Status)
}

func TestInterviewEndsWhenThePersonLeaves(t *testing.T) {
	e, _ := start(t, nil)
	request := ask("u1")
	request.Profile = session.ProfileInterview
	row := begin(t, e, request)
	check(t, row.Closing == session.ClosingExact, "closing %s", row.Closing)
	report(t, e, row.ID, AgentEvent{Kind: "user_left"})
	check(t, load(t, e, row.ID).EndReason == session.EndUserHangup, "still alive")
}

func TestQueue(t *testing.T) {
	ctx := context.Background()
	e, w := start(t, func(o *Options) { o.Settings.MaxConcurrent, o.Settings.MaxWaiting = 1, 2 })
	first := begin(t, e, ask("u1"))
	_, err := e.CreateSession(ctx, ask("u1"))
	var active *postgres.ActiveSessionError
	check(t, errors.As(err, &active) && active.SessionID == first.ID, "second session of a user: %v", err)

	second := must[Started](t)(e.CreateSession(ctx, ask("u2")))
	w.advance(time.Second)
	third := must[Started](t)(e.CreateSession(ctx, ask("u3")))
	check(t, second.Position == 1 && third.Position == 2, "positions %d %d", second.Position, third.Position)
	again := must[Started](t)(e.CreateSession(ctx, ask("u3")))
	check(t, again.Ticket.ID == third.Ticket.ID, "asking again made a new ticket")
	_, err = e.CreateSession(ctx, ask("u4"))
	check(t, fault.CodeOf(err) == "queue_full", "full queue: %v", err)

	other := ask("u9")
	other.TenantID = "globex"
	check(t, must[Started](t)(e.CreateSession(ctx, other)).Session != nil, "tenants share seats")

	must[*session.Session](t)(e.End(ctx, "", first.ID))
	check(t, must[Started](t)(e.PollTicket(ctx, third.Ticket.ID)).Session == nil, "jumped the queue")
	_, err = e.CreateSession(ctx, ask("u5"))
	check(t, fault.CodeOf(err) == "queue_full", "a newcomer passed those who wait: %v", err)
	check(t, must[Started](t)(e.PollTicket(ctx, second.Ticket.ID)).Session != nil, "the first in line got no seat")
	_, err = e.PollTicket(ctx, second.Ticket.ID)
	check(t, errors.Is(err, fault.ErrNotFound), "used ticket: %v", err)
}

func TestSeatsUnderRace(t *testing.T) {
	ctx := context.Background()
	e, _ := start(t, func(o *Options) { o.Settings.MaxConcurrent = 3 })
	var group sync.WaitGroup
	var mu sync.Mutex
	sessions, queued := 0, 0
	for i := range 12 {
		group.Go(func() {
			started, err := e.CreateSession(ctx, ask("u"+string(rune('a'+i))))
			mu.Lock()
			defer mu.Unlock()
			switch {
			case err != nil:
				t.Error(err)
			case started.Session != nil:
				sessions++
			default:
				queued++
			}
		})
	}
	group.Wait()
	check(t, sessions == 3 && queued == 9, "%d sessions, %d queued", sessions, queued)
}

func TestMinutes(t *testing.T) {
	ctx := context.Background()
	e, w := start(t, nil)
	limit := func(tenant, user *int) {
		if err := e.store.SaveTenantLimits(ctx, postgres.Limits{TenantID: "acme", TenantMinutes: tenant, UserMinutes: user}); err != nil {
			t.Fatal(err)
		}
	}
	two, one := 2, 1
	limit(&two, &one)
	row := begin(t, e, ask("u1"))
	w.advance(time.Minute)
	must[*session.Session](t)(e.End(ctx, "", row.ID))
	_, err := e.CreateSession(ctx, ask("u1"))
	check(t, fault.CodeOf(err) == "user_minutes_exhausted", "user limit: %v", err)
	row = begin(t, e, ask("u2"))
	w.advance(time.Minute)
	must[*session.Session](t)(e.End(ctx, "", row.ID))
	_, err = e.CreateSession(ctx, ask("u3"))
	check(t, fault.CodeOf(err) == "tenant_minutes_exhausted", "tenant limit: %v", err)
	w.advance(31 * 24 * time.Hour)
	check(t, must[Started](t)(e.CreateSession(ctx, ask("u1"))).Session != nil, "a new month gave no minutes")
}

func TestRecording(t *testing.T) {
	ctx := context.Background()
	e, w := start(t, func(o *Options) { o.Settings.RecordByDefault = true })
	w.refuse[ActionRecord] = fault.ErrForbidden
	silent := begin(t, e, ask("u1"))
	settle(t, e)
	check(t, load(t, e, silent.ID).RecordingStatus == session.RecordingNone, "recorded without consent")

	delete(w.refuse, ActionRecord)
	row := begin(t, e, ask("u2"))
	settle(t, e)
	live := load(t, e, row.ID)
	check(t, live.RecordingStatus == session.RecordingActive, "status %s", live.RecordingStatus)
	w.mu.Lock()
	w.egress = livekit.RecordingResult{EgressID: "EG_1", Status: livekit.RecordingStatusComplete, Key: live.RecordingKey, DurationMs: 5000, Bytes: 99}
	w.mu.Unlock()
	must[*session.Session](t)(e.End(ctx, "", row.ID))
	settle(t, e)
	done := load(t, e, row.ID)
	check(t, done.RecordingStatus == session.RecordingReady && done.RecordingBytes == 99 && len(w.stopped) == 1, "recording %+v", done)
	e.deliverEvents(ctx)
	check(t, slices.Contains(w.kinds(), "recording.ready"), "events %v", w.kinds())
}

func TestKnowledge(t *testing.T) {
	ctx := context.Background()
	var fail error
	e, _ := start(t, func(o *Options) {
		o.Knowledge = knowledgeFunc(func(q KnowledgeQuery) ([]string, error) {
			if q.TenantID != "acme" || len(q.KnowledgeIDs) != 1 {
				t.Errorf("query %+v", q)
			}
			return []string{" open  9 to 18 ", ""}, fail
		})
	})
	request := ask("u1")
	request.KnowledgeIDs = []string{"kb"}
	row := begin(t, e, request)
	fragments, status, err := e.LookupKnowledge(ctx, row.ID, "hours", 0)
	check(t, err == nil && status == "ok" && slices.Equal(fragments, []string{"- open 9 to 18"}), "%v %s %v", fragments, status, err)
	fail = errors.New("down")
	_, status, err = e.LookupKnowledge(ctx, row.ID, "hours", 0)
	check(t, err == nil && status == "unavailable", "%s %v", status, err)
}

func TestStoredPrompt(t *testing.T) {
	ctx := context.Background()
	e, _ := start(t, nil)
	for _, row := range []postgres.Prompt{
		{ID: "greeter", Text: "Shared {{NAME}}"}, {TenantID: "acme", ID: "greeter", Text: "Acme {{NAME}} {{TONE}}", Defaults: map[string]string{"TONE": "kind"}},
	} {
		must[*postgres.Prompt](t)(e.store.SavePrompt(ctx, row))
	}
	request := ask("u1")
	request.SystemPrompt, request.PromptID = "", "greeter"
	_, err := e.CreateSession(ctx, request)
	check(t, errors.Is(err, fault.ErrValidation), "a prompt with a hole: %v", err)
	request.Variables = map[string]string{"NAME": "Ira"}
	row := begin(t, e, request)
	check(t, row.SystemPrompt == "Acme Ira kind", "prompt %q", row.SystemPrompt)
	request.TenantID = "globex"
	check(t, begin(t, e, request).SystemPrompt == "Shared Ira", "shared prompt not found")
}
