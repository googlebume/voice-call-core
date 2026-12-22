package engine

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
	"github.com/googlebume/voice-call-core/server/telephony"
)

// phones is an engine with a ready trunk and an agent that joins at once.
func phones(t *testing.T, lines int, change func(*Options)) (*Engine, *world) {
	t.Helper()
	e, w := start(t, change)
	w.onDispatch = func(room string) error {
		id, _ := livekit.SessionIDFromRoomName(room)
		return e.RecordAgentEvent(context.Background(), id, AgentEvent{Kind: "agent_ready"})
	}
	trunk := must[*telephony.Trunk](t)(e.SaveTrunk(context.Background(), "default", telephony.Settings{
		Address: "sip.example.com", Username: "u", CallerNumber: "+380440000000", MaxLines: lines, PricePerMinuteUSD: 0.06,
	}, "password"))
	check(t, trunk.Ready(), "trunk %+v", trunk)
	return e, w
}

func plan(t *testing.T, e *Engine, change func(*CallRequest), users ...string) []uuid.UUID {
	t.Helper()
	request := CallRequest{Session: ask("")}
	request.Session.SystemPrompt = "Call {{NAME}}."
	for i, user := range users {
		request.Callees = append(request.Callees, Callee{UserID: user, Phone: "+38050111220" + string(rune('0'+i)), Name: user, Variables: map[string]string{"NAME": user}})
	}
	if change != nil {
		change(&request)
	}
	ids := []uuid.UUID{}
	for _, item := range must[[]*call.Call](t)(e.CreateCalls(context.Background(), request)) {
		ids = append(ids, item.ID)
	}
	return ids
}

func tick(t *testing.T, e *Engine) {
	t.Helper()
	e.tickCalls(context.Background())
	settle(t, e)
}

func loadCall(t *testing.T, e *Engine, id uuid.UUID) (*call.Call, []call.Dial) {
	t.Helper()
	row, dials, err := e.Call(context.Background(), "", id)
	if err != nil {
		t.Fatal(err)
	}
	return row, dials
}

func TestCallFromDialToReport(t *testing.T) {
	ctx := context.Background()
	e, w := phones(t, 1, nil)
	ids := plan(t, e, nil, "ann", "bob")
	tick(t, e)
	row, dials := loadCall(t, e, ids[0])
	check(t, row.Status == call.StatusInCall && len(dials) == 1 && dials[0].Result == call.DialAnswered, "call %+v %+v", row, dials)
	check(t, len(w.dialed) == 1 && w.dialed[0].CallTo == "+380501112200" && w.dialed[0].TrunkID == "ST_1", "dialed %+v", w.dialed)
	second, _ := loadCall(t, e, ids[1])
	check(t, second.Status == call.StatusScheduled, "one line took two calls")

	id := *row.SessionID
	report(t, e, id, AgentEvent{Kind: "started"})
	check(t, load(t, e, id).SystemPrompt == "Call ann.", "prompt %q", load(t, e, id).SystemPrompt)
	w.advance(2 * time.Minute)
	report(t, e, id, AgentEvent{Kind: "user_left"}) // the callee hung up
	settle(t, e)
	row, dials = loadCall(t, e, ids[0])
	check(t, row.Status == call.StatusCompleted && row.TalkSeconds == 120 && dials[0].EndedAt != nil, "after the hangup %+v", row)
	check(t, slices.Contains(w.deleted, load(t, e, id).Room), "the room was left open")
	got := must[Report](t)(e.Report(ctx, "", id))
	check(t, got.CostUSD > 0.119 && got.CostUSD < 0.121, "line cost %v", got.CostUSD)

	tick(t, e)
	second, _ = loadCall(t, e, ids[1])
	check(t, second.Status == call.StatusInCall, "the freed line was not used")
	w.advance(10 * time.Second)
	e.deliverEvents(ctx)
	check(t, slices.Equal(w.kinds(), []string{"call.answered", "call.answered", "call.finished", "session.ended", "session.started"}), "events %v", w.kinds())
}

func TestDialResults(t *testing.T) {
	cases := map[string]struct {
		err      error
		status   call.Status
		failure  call.FailureReason
		attempts int
		trunk    telephony.TrunkStatus
	}{
		"busy retries":       {&livekit.SIPCallError{StatusCode: 486}, call.StatusScheduled, "", 1, telephony.TrunkReady},
		"no answer retries":  {&livekit.SIPCallError{RingingTimeout: true}, call.StatusScheduled, "", 1, telephony.TrunkReady},
		"wrong number":       {&livekit.SIPCallError{StatusCode: 404}, call.StatusFailed, call.FailureInvalidNumber, 1, telephony.TrunkReady},
		"password refused":   {&livekit.SIPCallError{StatusCode: 401}, call.StatusScheduled, "", 0, telephony.TrunkError},
		"LiveKit SIP is off": {&livekit.SIPCallError{PlatformUnavailable: true}, call.StatusScheduled, "", 0, telephony.TrunkError},
	}
	for name, want := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			e, w := phones(t, 1, nil)
			w.onDial = func(livekit.SIPCallInput) error { return want.err }
			id := plan(t, e, nil, "ann")[0]
			tick(t, e)
			row, dials := loadCall(t, e, id)
			check(t, row.Status == want.status && row.FailureReason == want.failure && row.AttemptsMade == want.attempts, "call %+v", row)
			check(t, load(t, e, *dials[0].SessionID).IsTerminal(), "the session of a failed dial is alive")
			trunk := must[*telephony.Trunk](t)(e.store.Trunk(context.Background(), "default"))
			check(t, trunk.Status == want.trunk, "trunk %s", trunk.Status)
		})
	}
}

func TestAttemptsRunOut(t *testing.T) {
	ctx := context.Background()
	e, w := phones(t, 1, nil)
	w.onDial = func(livekit.SIPCallInput) error { return &livekit.SIPCallError{StatusCode: 486} }
	id := plan(t, e, nil, "ann")[0]
	tick(t, e)
	tick(t, e)
	check(t, len(w.dialed) == 1, "redialed at once")
	w.advance(16 * time.Minute)
	tick(t, e)
	row, dials := loadCall(t, e, id)
	check(t, row.Status == call.StatusNoAnswer && len(dials) == 2, "call %+v", row)
	e.deliverEvents(ctx)
	check(t, slices.Equal(w.kinds(), []string{"call.finished"}), "events %v", w.kinds())
}

func TestTrunkRecoversOnlyFromAnOutage(t *testing.T) {
	e, w := phones(t, 1, nil)
	w.onDial = func(livekit.SIPCallInput) error { return &livekit.SIPCallError{PlatformUnavailable: true} }
	id := plan(t, e, nil, "ann")[0]
	tick(t, e)
	w.onDial = nil
	w.advance(2 * time.Minute)
	tick(t, e) // the trunk is back
	tick(t, e)
	row, _ := loadCall(t, e, id)
	check(t, row.Status == call.StatusInCall, "call %+v", row)

	e2, w2 := phones(t, 1, nil)
	w2.onDial = func(livekit.SIPCallInput) error { return &livekit.SIPCallError{StatusCode: 403} }
	plan(t, e2, nil, "ann")
	tick(t, e2)
	w2.advance(time.Hour)
	tick(t, e2)
	tick(t, e2)
	check(t, len(w2.dialed) == 1, "dialed again after a refused password: %d", len(w2.dialed))
}

func TestAgentAbsentMeansNoRinging(t *testing.T) {
	e, w := phones(t, 1, func(o *Options) { o.Settings.AgentWait = time.Second })
	w.onDispatch = nil
	id := plan(t, e, nil, "ann")[0]
	tick(t, e)
	row, dials := loadCall(t, e, id)
	check(t, len(w.dialed) == 0 && dials[0].Result == call.DialAgentUnavailable && row.Status == call.StatusScheduled, "%+v %+v", row, dials)
}

func TestLiveCallWithoutItsAgent(t *testing.T) {
	e, w := phones(t, 1, nil)
	id := plan(t, e, nil, "ann")[0]
	tick(t, e)
	row, _ := loadCall(t, e, id)
	live := load(t, e, *row.SessionID)
	report(t, e, live.ID, AgentEvent{Kind: "started"})
	w.mu.Lock()
	w.noAgent[live.Room] = true
	w.mu.Unlock()
	w.advance(time.Second)
	tick(t, e)
	check(t, !load(t, e, live.ID).IsTerminal(), "no grace time")
	w.advance(21 * time.Second)
	tick(t, e)
	row, _ = loadCall(t, e, id)
	check(t, load(t, e, live.ID).EndReason == session.EndError && row.Status == call.StatusCompleted, "call %+v", row)
}

func TestInterruptedDial(t *testing.T) {
	ctx := context.Background()
	e, w := phones(t, 1, nil)
	id := plan(t, e, nil, "ann")[0]
	claimed := must[[]postgres.Claimed](t)(e.store.ClaimDue(ctx, "default", w.now()))
	check(t, len(claimed) == 1, "not claimed")
	w.advance(10 * time.Minute) // the process died here
	tick(t, e)
	row, dials := loadCall(t, e, id)
	check(t, row.Status == call.StatusScheduled && dials[0].Result == call.DialInternalError, "%+v %+v", row, dials)
}

func TestLinesUnderRace(t *testing.T) {
	ctx := context.Background()
	e, w := phones(t, 2, nil)
	plan(t, e, nil, "a", "b", "c", "d", "e")
	var group sync.WaitGroup
	var mu sync.Mutex
	total := 0
	for range 6 {
		group.Go(func() {
			claimed, err := e.store.ClaimDue(ctx, "default", w.now())
			if err != nil {
				t.Error(err)
			}
			mu.Lock()
			defer mu.Unlock()
			total += len(claimed)
		})
	}
	group.Wait()
	check(t, total == 2, "%d calls on two lines", total)
}

func TestLastMinutesGoToOneCall(t *testing.T) {
	ctx := context.Background()
	e, _ := phones(t, 2, nil)
	minutes := 5
	if err := e.store.SaveTenantLimits(ctx, postgres.Limits{TenantID: "acme", TenantMinutes: &minutes}); err != nil {
		t.Fatal(err)
	}
	ids := plan(t, e, nil, "ann", "bob")
	tick(t, e)
	statuses := []string{}
	for _, id := range ids {
		row, _ := loadCall(t, e, id)
		statuses = append(statuses, string(row.Status))
	}
	slices.Sort(statuses)
	check(t, slices.Equal(statuses, []string{"in_call", "scheduled"}), "statuses %v", statuses)
}

func TestConsentIsAskedBeforeEveryDial(t *testing.T) {
	e, w := phones(t, 1, nil)
	id := plan(t, e, nil, "ann")[0]
	w.refuse[ActionDial] = fault.ErrForbidden
	tick(t, e)
	row, _ := loadCall(t, e, id)
	check(t, row.Status == call.StatusFailed && row.FailureReason == call.FailureNotAllowed && len(w.dialed) == 0, "call %+v", row)
	w.refuse[ActionDial] = errors.New("consent service is down")
	id = plan(t, e, nil, "bob")[0]
	tick(t, e)
	row, _ = loadCall(t, e, id)
	check(t, row.Status == call.StatusScheduled && row.AttemptsMade == 0, "an outage used up an attempt: %+v", row)
}

func TestCancelRescheduleExpire(t *testing.T) {
	ctx := context.Background()
	e, w := phones(t, 1, nil)
	later := w.now().Add(2 * time.Hour)
	exact := func(r *CallRequest) { r.Schedule = call.Schedule{Kind: call.ScheduleExact, ScheduledAt: &later} }
	ids := plan(t, e, exact, "ann", "bob")
	tick(t, e)
	check(t, len(w.dialed) == 0, "dialed too early")
	row := must[*call.Call](t)(e.CancelCall(ctx, "acme", ids[0]))
	check(t, row.Status == call.StatusCanceled, "status %s", row.Status)
	_, err := e.CancelCall(ctx, "acme", ids[0])
	check(t, errors.Is(err, fault.ErrConflict), "cancelled twice: %v", err)
	_, err = e.CancelCall(ctx, "globex", ids[1])
	check(t, errors.Is(err, fault.ErrNotFound), "another tenant: %v", err)
	must[*call.Call](t)(e.RescheduleCall(ctx, "acme", ids[1], call.Schedule{Kind: call.ScheduleNow}))
	tick(t, e)
	check(t, len(w.dialed) == 1, "the moved call was not dialed")

	id := plan(t, e, exact, "eve")[0]
	w.advance(27 * time.Hour)
	tick(t, e)
	row, _ = loadCall(t, e, id)
	check(t, row.FailureReason == call.FailureExpired, "a day-old call: %+v", row)
}

func TestLineCheck(t *testing.T) {
	ctx := context.Background()
	e, w := phones(t, 1, nil)
	planned := must[*call.Call](t)(e.CheckLine(ctx, "ops", "", "+380501112233", session.Voice{}, "uk"))
	tick(t, e)
	row, _ := loadCall(t, e, planned.ID)
	check(t, row.Status == call.StatusInCall, "call %+v", row)
	report(t, e, *row.SessionID, AgentEvent{Kind: "started"})
	w.advance(5 * time.Second)
	report(t, e, *row.SessionID, AgentEvent{Kind: "ended", EndReason: session.EndAgentHangup})
	used := must[postgres.Seconds](t)(e.store.SecondsUsed(ctx, "ops", "", w.now().Add(-time.Hour), w.now(), w.now()))
	check(t, used.Tenant == 0, "a line check cost %d seconds", used.Tenant)
}

func TestAllOrNothing(t *testing.T) {
	e, _ := phones(t, 1, nil)
	request := CallRequest{Session: ask(""), Callees: []Callee{{UserID: "a", Phone: "+380501112233"}, {UserID: "b", Phone: "0501112233"}}}
	_, err := e.CreateCalls(context.Background(), request)
	check(t, errors.Is(err, fault.ErrValidation), "bad phone: %v", err)
	rows := must[[]call.Call](t)(e.store.Calls(context.Background(), postgres.CallFilter{TenantID: "acme", Limit: 10}))
	check(t, len(rows) == 0, "%d calls were saved", len(rows))
}
