package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
	"github.com/googlebume/voice-call-core/server/telephony"
)

func office(change func(*InboundLineRequest)) InboundLineRequest {
	request := InboundLineRequest{
		InboundSettings: telephony.InboundSettings{Numbers: []string{"+380440000001"}, AllowedAddresses: []string{"203.0.113.7"}, MaxLines: 2, PricePerMinuteUSD: 0.03, CountryCode: "380"},
		Session:         SessionRequest{TenantID: "acme", SystemPrompt: "Answer {{CALLER_NUMBER}} at {{CALLED_NUMBER}}.", DurationLimitSeconds: 600},
	}
	if change != nil {
		change(&request)
	}
	return request
}

func receive(t *testing.T, changeOptions func(*Options), changeLine func(*InboundLineRequest)) (*Engine, *world) {
	t.Helper()
	e, w := start(t, changeOptions)
	line := must[*telephony.InboundLine](t)(e.SaveInboundLine(context.Background(), "office", office(changeLine)))
	check(t, line.Status == telephony.TrunkReady && line.LiveKitTrunkID == "ST_in", "line %+v", line)
	return e, w
}

func ring(t *testing.T, e *Engine, from string, n int) (*session.Session, call.FailureReason) {
	t.Helper()
	row, reason, err := e.AcceptInbound(context.Background(), InboundArrival{
		LineID: "office", Room: fmt.Sprintf("call-inbound_%d", n), Identity: "sip_1", From: from, To: "380440000001", SIPCallID: fmt.Sprintf("SCL_%d", n),
	})
	if err != nil {
		t.Fatal(err)
	}
	return row, reason
}

func inboundCalls(t *testing.T, e *Engine) []call.Call {
	t.Helper()
	return must[[]call.Call](t)(e.store.Calls(context.Background(), postgres.CallFilter{TenantID: "acme", Direction: call.Inbound, Limit: 50}))
}

func TestInboundFromRingToReport(t *testing.T) {
	ctx := context.Background()
	e, w := receive(t, nil, nil)
	row, reason := ring(t, e, "0501112233", 1)
	check(t, row != nil, "refused: %s", reason)
	check(t, row.UserID == "phone:+380501112233" && row.SystemPrompt == "Answer +380501112233 at +380440000001." && row.Room == "call-inbound_1" && row.Identity == "sip_1", "session %+v", row)
	same, _ := ring(t, e, "0501112233", 1)
	check(t, same != nil && same.ID == row.ID && len(inboundCalls(t, e)) == 1, "the same call was taken twice")
	config := must[AgentConfig](t)(e.AgentConfig(ctx, row.ID))
	check(t, config.Direction == call.Inbound, "direction %q", config.Direction)
	item := inboundCalls(t, e)[0]
	check(t, item.Status == call.StatusRinging && item.Phone == "+380501112233", "call %+v", item)

	w.advance(3 * time.Second)
	report(t, e, row.ID, AgentEvent{Kind: "started"})
	report(t, e, row.ID, AgentEvent{Kind: "started"})
	item = inboundCalls(t, e)[0]
	check(t, item.Status == call.StatusInCall && item.AnsweredAt.Equal(w.now()), "call %+v", item)
	w.advance(2 * time.Minute)
	report(t, e, row.ID, AgentEvent{Kind: "user_left"})
	settle(t, e)
	item = inboundCalls(t, e)[0]
	check(t, item.Status == call.StatusCompleted && item.TalkSeconds == 120, "call %+v", item)
	check(t, slices.Contains(w.deleted, "call-inbound_1"), "the room was left open")
	got := must[Report](t)(e.Report(ctx, "", row.ID))
	check(t, got.CostUSD > 0.059 && got.CostUSD < 0.061, "line cost %v", got.CostUSD)
	used := must[postgres.Seconds](t)(e.store.SecondsUsed(ctx, "acme", "", w.now().Add(-time.Hour), w.now(), w.now()))
	check(t, used.Tenant == 120, "minutes %+v", used)
	w.advance(10 * time.Second)
	e.deliverEvents(ctx)
	check(t, slices.Equal(w.kinds(), []string{"call.answered", "call.finished", "session.ended", "session.started"}), "events %v", w.kinds())
	// The history and its price outlive the line.
	if err := e.DeleteInboundLine(ctx, "office"); err != nil {
		t.Fatal(err)
	}
	check(t, len(w.unlined) == 1 && w.unlined[0].RuleID == "SDR_in", "LiveKit still has the line")
	check(t, must[Report](t)(e.Report(ctx, "", row.ID)).CostUSD > 0.059, "the price is lost")
}

func TestInboundRefusals(t *testing.T) {
	zero := 0
	night := &telephony.Hours{Timezone: "UTC", Periods: []telephony.Period{{Days: []string{"mon"}, From: "00:00", To: "01:00"}}}
	cases := map[string]struct {
		line   func(*InboundLineRequest)
		world  func(*Engine, *world)
		reason call.FailureReason
	}{
		"paused":  {line: func(r *InboundLineRequest) { r.Paused = true }, reason: call.FailureLinePaused},
		"blocked": {line: func(r *InboundLineRequest) { r.BlockedCallers = []string{"+38050*"} }, reason: call.FailureCallerBlocked},
		"closed":  {line: func(r *InboundLineRequest) { r.Hours = night }, reason: call.FailureOutsideHours},
		"policy":  {world: func(_ *Engine, w *world) { w.refuse[ActionAnswer] = fault.ErrForbidden }, reason: call.FailureNotAllowed},
		"outage":  {world: func(_ *Engine, w *world) { w.refuse[ActionAnswer] = errors.New("down") }, reason: call.FailureInternalError},
		"minutes": {world: func(e *Engine, _ *world) {
			_ = e.store.SaveTenantLimits(context.Background(), postgres.Limits{TenantID: "acme", TenantMinutes: &zero})
		}, reason: call.FailureMinutesExhausted},
		"all busy": {line: func(r *InboundLineRequest) { r.MaxLines = 1 }, world: func(e *Engine, _ *world) { ring(t, e, "+380990000000", 7) }, reason: call.FailureLinesBusy},
	}
	for name, item := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			e, w := receive(t, nil, item.line)
			if item.world != nil {
				item.world(e, w)
			}
			for range 2 { // the agent may repeat its question
				row, reason := ring(t, e, "+380501112233", 1)
				check(t, row == nil && reason == item.reason, "%v %q", row, reason)
			}
			last := inboundCalls(t, e)[0]
			check(t, last.Status == call.StatusFailed && last.FailureReason == item.reason && last.SessionID == nil, "call %+v", last)
			e.deliverEvents(context.Background())
			check(t, slices.Equal(w.kinds(), []string{"call.finished"}), "events %v", w.kinds())
		})
	}
}

func TestAfterHoursHaveTheirOwnSession(t *testing.T) {
	e, _ := receive(t, nil, func(r *InboundLineRequest) {
		r.Hours = &telephony.Hours{Timezone: "UTC", Periods: []telephony.Period{{Days: []string{"mon"}, From: "00:00", To: "01:00"}}}
		r.AfterHoursSession = &SessionRequest{SystemPrompt: "We are closed.", UserID: "night"}
	})
	row, reason := ring(t, e, "", 1)
	check(t, row != nil && row.SystemPrompt == "We are closed." && row.UserID == "night" && row.TenantID == "acme", "%+v %s", row, reason)
}

func TestLastInboundLineUnderRace(t *testing.T) {
	e, _ := receive(t, nil, nil)
	var group sync.WaitGroup
	var mu sync.Mutex
	taken := 0
	for n := range 8 {
		group.Go(func() {
			row, _, err := e.AcceptInbound(context.Background(), InboundArrival{LineID: "office", Room: fmt.Sprint("r", n), Identity: "i", SIPCallID: fmt.Sprint("c", n)})
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				t.Error(err)
			} else if row != nil {
				taken++
			}
		})
	}
	group.Wait()
	check(t, taken == 2 && len(inboundCalls(t, e)) == 8, "%d calls on two lines", taken)
}

func TestCallerLeavesBeforeTheAnswer(t *testing.T) {
	e, w := receive(t, nil, nil)
	row, _ := ring(t, e, "+380501112233", 1)
	report(t, e, row.ID, AgentEvent{Kind: "ended", EndReason: session.EndUserHangup})
	settle(t, e)
	check(t, inboundCalls(t, e)[0].Status == call.StatusNoAnswer, "call %+v", inboundCalls(t, e)[0])

	lost, _ := ring(t, e, "+380501112233", 2) // this agent dies without a word
	w.advance(ringingMax + time.Second)
	tick(t, e)
	item := inboundCalls(t, e)[0]
	check(t, item.Status == call.StatusFailed && item.FailureReason == call.FailureInternalError && load(t, e, lost.ID).IsTerminal(), "call %+v", item)
	e.deliverEvents(context.Background())
	check(t, slices.Equal(w.kinds(), []string{"call.finished", "call.finished"}), "events %v", w.kinds())
}

func TestLiveInboundCallWithoutItsAgent(t *testing.T) {
	e, w := receive(t, nil, nil) // no outbound trunk at all
	row, _ := ring(t, e, "+380501112233", 1)
	report(t, e, row.ID, AgentEvent{Kind: "started"})
	w.mu.Lock()
	w.noAgent[row.Room] = true
	w.mu.Unlock()
	e.AgentLeft(context.Background(), row.Room)
	w.advance(21 * time.Second)
	tick(t, e)
	check(t, inboundCalls(t, e)[0].Status == call.StatusCompleted, "call %+v", inboundCalls(t, e)[0])
}

func TestHostRoutesInboundCalls(t *testing.T) {
	var got InboundCall
	answer := `{"session": {"tenant_id": "globex", "user_id": "42", "prompt_id": "vip", "variables": {"NAME": "Ann"}}}`
	status := http.StatusOK
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	defer host.Close()
	e, _ := receive(t, func(o *Options) { o.Inbound = HTTPInbound{URL: host.URL} }, func(r *InboundLineRequest) {
		r.Session.SystemPrompt = "" // the host always gives one
	})
	must[*postgres.Prompt](t)(e.store.SavePrompt(context.Background(), postgres.Prompt{ID: "vip", Text: "Hi {{NAME}}, {{CALLER_NUMBER}}."}))
	row, reason := ring(t, e, "+380501112233", 1)
	check(t, row != nil && row.TenantID == "globex" && row.UserID == "42" && row.SystemPrompt == "Hi Ann, +380501112233.", "%+v %s", row, reason)
	check(t, got.LineID == "office" && got.From == "+380501112233" && got.Session.DurationLimitSeconds == 600, "asked %+v", got)
	answer = `{"reject": true}`
	_, reason = ring(t, e, "+380501112233", 2)
	check(t, reason == call.FailureNotAllowed, "reason %s", reason)
	status = http.StatusInternalServerError
	_, reason = ring(t, e, "+380501112233", 3)
	check(t, reason == call.FailureInternalError, "reason %s", reason)
}

func TestSavingAnInboundLine(t *testing.T) {
	ctx := context.Background()
	e, w := receive(t, nil, func(r *InboundLineRequest) { r.Username, r.Password = "pbx", "secret" })
	must[*telephony.InboundLine](t)(e.SaveInboundLine(ctx, "office", office(func(r *InboundLineRequest) { r.Username = "pbx" })))
	last := w.lines[len(w.lines)-1]
	check(t, last.AuthPassword == "secret" && last.Line.TrunkID == "ST_in", "the password was not kept: %+v", last)
	line := must[*telephony.InboundLine](t)(e.SaveInboundLine(ctx, "office", office(nil)))
	check(t, line.PasswordSealed == nil, "the password outlived its username")

	var fields InvalidFields
	_, err := e.SaveInboundLine(ctx, "second", office(func(r *InboundLineRequest) { r.Numbers = []string{"380440000001"} }))
	check(t, errors.As(err, &fields) && fields["numbers"] != "", "a number on two lines: %v", err)
	_, err = e.SaveInboundLine(ctx, "second", office(func(r *InboundLineRequest) { r.Numbers = nil; r.Session.SystemPrompt = "Hi {{NAME}}" }))
	check(t, errors.Is(err, fault.ErrValidation), "a prompt with a hole: %v", err)

	w.lineErr = errors.New("conflicting trunks")
	line = must[*telephony.InboundLine](t)(e.SaveInboundLine(ctx, "office", office(nil)))
	check(t, line.Status == telephony.TrunkError && line.Error == "conflicting trunks" && line.LiveKitTrunkID == "ST_in", "line %+v", line)
	w.lineErr = nil
	w.advance(2 * time.Minute)
	tick(t, e)
	line = must[*telephony.InboundLine](t)(e.store.InboundLine(ctx, "office"))
	check(t, line.Status == telephony.TrunkReady, "not recovered: %+v", line)
}

func TestInboundCallsHoldMinutesForDials(t *testing.T) {
	ctx := context.Background()
	e, _ := phones(t, 1, nil)
	must[*telephony.InboundLine](t)(e.SaveInboundLine(ctx, "office", office(nil)))
	minutes := 5
	if err := e.store.SaveTenantLimits(ctx, postgres.Limits{TenantID: "acme", TenantMinutes: &minutes}); err != nil {
		t.Fatal(err)
	}
	row, reason := ring(t, e, "+380501112233", 1)
	check(t, row != nil, "refused %s", reason)
	id := plan(t, e, nil, "ann")[0]
	tick(t, e)
	item, _ := loadCall(t, e, id)
	check(t, item.Status == call.StatusScheduled, "dialed on minutes a live call may use: %s", item.Status)
}
