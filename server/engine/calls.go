package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
	"github.com/googlebume/voice-call-core/server/telephony"
)

const (
	calleesMax = 200
	sweepBatch = 100
	// A call that still lives this long after its limit has lost its timers.
	hardCapMargin = 2 * time.Minute
	roomGoneAfter = 90 * time.Second

	lineCheckPrompt = "This is a check of the phone line. Say that the line works and say goodbye."
)

// CallRequest plans calls: one session description for everybody, plus who to call.
type CallRequest struct {
	// Session gives the defaults; user_id is ignored here. The prompt is loaded when dialing.
	Session      SessionRequest `json:"session"`
	TrunkID      string         `json:"trunk_id,omitempty"`
	Callees      []Callee       `json:"callees"`
	Schedule     call.Schedule  `json:"schedule,omitzero"`
	MaxAttempts  int            `json:"max_attempts,omitempty"`
	RetryMinutes int            `json:"retry_minutes,omitempty"`
}

type Callee struct {
	UserID string `json:"user_id"`
	Phone  string `json:"phone"`
	Name   string `json:"name,omitempty"`
	// Variables and Metadata are added to those of the session.
	Variables map[string]string `json:"variables,omitempty"`
	Metadata  map[string]string `json:"metadata,omitempty"`
}

// CreateCalls plans all the calls or none of them.
func (e *Engine) CreateCalls(ctx context.Context, request CallRequest) ([]*call.Call, error) {
	if len(request.Callees) == 0 || len(request.Callees) > calleesMax {
		return nil, fmt.Errorf("%w: give 1 to %d callees", fault.ErrValidation, calleesMax)
	}
	if request.Schedule.Kind == "" {
		request.Schedule.Kind = call.ScheduleNow
	}
	trunk, err := e.trunkFor(ctx, request.TrunkID)
	if err != nil {
		return nil, err
	}
	now := e.now()
	calls := make([]*call.Call, 0, len(request.Callees))
	seen := map[string]bool{}
	random := rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	for i, callee := range request.Callees {
		wrong := func(err error) error { return fmt.Errorf("callee %d: %w", i+1, err) }
		if seen[callee.UserID] {
			return nil, wrong(fmt.Errorf("%w: user_id %q is repeated", fault.ErrValidation, callee.UserID))
		}
		seen[callee.UserID] = true
		if err := telephony.CheckPhone(callee.Phone, e.set.AllowedNumbers); err != nil {
			return nil, wrong(err)
		}
		one := request.Session
		one.UserID = callee.UserID
		if callee.Name != "" {
			one.ParticipantName = callee.Name
		}
		one.Variables = merged(request.Session.Variables, callee.Variables)
		one.Metadata = merged(request.Session.Metadata, callee.Metadata)
		if err := validateOwner(one); err != nil {
			return nil, wrong(err)
		}
		// A dry run: a mistake in the request is better found now than when the phone should ring.
		probe := uuid.New()
		row, err := e.build(ctx, one, session.ChannelPhone, &probe)
		if err != nil {
			return nil, wrong(err)
		}
		at, err := call.ResolveSchedule(request.Schedule, now, random)
		if err != nil {
			return nil, err
		}
		raw, err := json.Marshal(one)
		if err != nil {
			return nil, fmt.Errorf("encode request: %w", err)
		}
		planned, err := call.New(call.Params{
			TenantID: one.TenantID, UserID: one.UserID, TrunkID: trunk.ID, Phone: callee.Phone, Schedule: request.Schedule,
			ScheduledAt: at, Request: raw, DurationLimitSeconds: row.DurationLimitSeconds,
			MaxAttempts: request.MaxAttempts, RetryMinutes: request.RetryMinutes, Now: now,
		})
		if err != nil {
			return nil, err
		}
		calls = append(calls, planned)
	}
	if err := e.store.CreateCalls(ctx, calls); err != nil {
		return nil, fmt.Errorf("save calls: %w", err)
	}
	e.log.Info("calls planned", "tenant_id", request.Session.TenantID, "trunk_id", trunk.ID, "count", len(calls), "schedule", request.Schedule.Kind)
	e.Kick()
	return calls, nil
}

// CheckLine rings a phone once, says a phrase and hangs up. It costs the tenant no minutes and
// works on a paused trunk too.
func (e *Engine) CheckLine(ctx context.Context, tenantID, trunkID, phone string, voice session.Voice, locale string) (*call.Call, error) {
	if err := telephony.CheckPhone(phone, e.set.AllowedNumbers); err != nil {
		return nil, err
	}
	trunk, err := e.trunkFor(ctx, trunkID)
	if err != nil {
		return nil, err
	}
	if !trunk.Ready() {
		return nil, fault.NewLimit("trunk_not_ready", "the trunk is not ready: "+trunk.Error)
	}
	request := SessionRequest{
		TenantID: tenantID, UserID: "line-check", SystemPrompt: lineCheckPrompt, Voice: voice, Locale: locale,
		DurationLimitSeconds: call.LineCheckLimitSeconds,
	}
	if err := validateOwner(request); err != nil {
		return nil, err
	}
	probe := uuid.New()
	if _, err := e.build(ctx, request, session.ChannelLineCheck, &probe); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	planned, err := call.New(call.Params{
		TenantID: tenantID, UserID: request.UserID, TrunkID: trunk.ID, Phone: phone, Kind: call.KindLineCheck,
		Schedule: call.Schedule{Kind: call.ScheduleNow}, ScheduledAt: e.now(), Request: raw,
		DurationLimitSeconds: call.LineCheckLimitSeconds, Now: e.now(),
	})
	if err != nil {
		return nil, err
	}
	if err := e.store.CreateCalls(ctx, []*call.Call{planned}); err != nil {
		return nil, err
	}
	e.Kick()
	return planned, nil
}

func (e *Engine) trunkFor(ctx context.Context, id string) (*telephony.Trunk, error) {
	if id == "" {
		id = telephony.DefaultTrunk
	}
	trunk, err := e.store.Trunk(ctx, id)
	if errors.Is(err, fault.ErrNotFound) {
		return nil, fault.NewLimit("trunk_not_configured", fmt.Sprintf("there is no SIP trunk %q", id))
	}
	return trunk, err
}

func (e *Engine) Call(ctx context.Context, tenantID string, id uuid.UUID) (*call.Call, []call.Dial, error) {
	row, err := e.store.Call(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	if tenantID != "" && row.TenantID != tenantID {
		return nil, nil, fault.ErrNotFound
	}
	dials, err := e.store.Dials(ctx, id)
	return row, dials, err
}

// CancelCall cancels a call that is not ringing yet. To hang up a live one, end its session.
func (e *Engine) CancelCall(ctx context.Context, tenantID string, id uuid.UUID) (*call.Call, error) {
	if _, _, err := e.Call(ctx, tenantID, id); err != nil {
		return nil, err
	}
	return e.store.UpdateCall(ctx, id, func(row *call.Call) ([]postgres.Event, error) { return nil, row.Cancel(e.now()) })
}

func (e *Engine) RescheduleCall(ctx context.Context, tenantID string, id uuid.UUID, schedule call.Schedule) (*call.Call, error) {
	if _, _, err := e.Call(ctx, tenantID, id); err != nil {
		return nil, err
	}
	at, err := call.ResolveSchedule(schedule, e.now(), rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())))
	if err != nil {
		return nil, err
	}
	row, err := e.store.UpdateCall(ctx, id, func(row *call.Call) ([]postgres.Event, error) { return nil, row.Reschedule(schedule, at) })
	if err == nil {
		e.Kick()
	}
	return row, err
}

// Kick makes the call loop look for work now instead of on its next tick.
func (e *Engine) Kick() {
	select {
	case e.kick <- struct{}{}:
	default:
	}
}

func (e *Engine) lineCost(ctx context.Context, callID uuid.UUID, talk time.Duration) (float64, error) {
	row, err := e.store.Call(ctx, callID)
	if err != nil {
		return 0, err
	}
	if row.TrunkID == nil {
		return talk.Minutes() * row.LinePriceUSD, nil
	}
	trunk, err := e.store.Trunk(ctx, *row.TrunkID)
	if err != nil {
		return 0, err
	}
	return talk.Minutes() * trunk.Settings.PricePerMinuteUSD, nil
}

// completeCall closes the call of a session that has ended.
func (e *Engine) completeCall(ctx context.Context, id uuid.UUID, row *session.Session) {
	completed := false
	_, err := e.store.UpdateCall(ctx, id, func(item *call.Call) ([]postgres.Event, error) {
		if item.SessionID == nil || *item.SessionID != row.ID {
			return nil, nil
		}
		var events []postgres.Event
		switch {
		case item.Status == call.StatusInCall:
		case item.Status != call.StatusRinging:
			return nil, nil
		case row.StartedAt == nil:
			completed = true
			if row.EndReason == session.EndError {
				err := item.Fail(call.FailureInternalError, e.now())
				return e.event(EventCallFinished, item.TenantID, nil, &item.ID, 0), err
			}
			return e.event(EventCallFinished, item.TenantID, nil, &item.ID, 0), item.GiveUp(e.now())
		default: // the answer was not written down
			if err := item.Answer(row.ID, *row.StartedAt); err != nil {
				return nil, err
			}
			events = e.event(EventCallAnswered, item.TenantID, &row.ID, &item.ID, 0)
		}
		completed = true
		if err := item.Complete(int(row.Elapsed(e.now()).Seconds()), e.now()); err != nil {
			return nil, err
		}
		return append(events, e.event(EventCallFinished, item.TenantID, item.SessionID, &item.ID, endedReportDelay)...), nil
	})
	if err != nil {
		e.log.Warn("call not completed", "call_id", id, "error", err)
		return
	}
	if completed {
		if err := e.store.CloseDials(ctx, id, "", e.now()); err != nil {
			e.log.Warn("dials not closed", "call_id", id, "error", err)
		}
		e.Kick() // a line is free
	}
}

// tickCalls is one round of the call loop: clean up, then dial what is due.
func (e *Engine) tickCalls(ctx context.Context) {
	e.recoverInboundLines(ctx)
	e.sweepRinging(ctx)
	e.sweepInCall(ctx)
	trunks, err := e.store.Trunks(ctx)
	if err != nil {
		e.log.Warn("trunks not listed", "error", err)
		return
	}
	if len(trunks) == 0 {
		return
	}
	e.sweepDialing(ctx, trunks)
	e.expireCalls(ctx)
	for _, trunk := range trunks {
		if !trunk.Ready() {
			e.recoverTrunk(ctx, trunk)
			continue
		}
		claimed, err := e.store.ClaimDue(ctx, trunk.ID, e.now())
		if err != nil {
			e.log.Warn("due calls not claimed", "trunk_id", trunk.ID, "error", err)
			continue
		}
		for _, item := range claimed {
			e.startDial(ctx, item, trunk)
		}
	}
}

// sweepDialing picks up dials whose process died halfway.
func (e *Engine) sweepDialing(ctx context.Context, trunks []telephony.Trunk) {
	longest := time.Duration(0)
	for _, trunk := range trunks {
		longest = max(longest, e.dialBudget(trunk))
	}
	stale, err := e.store.CallsIn(ctx, call.StatusDialing, e.now().Add(-longest-call.StaleDialMargin), sweepBatch)
	if err != nil {
		e.log.Warn("stale dials not listed", "error", err)
		return
	}
	for _, item := range stale {
		e.log.Warn("stale dial swept", "call_id", item.ID)
		if err := e.store.CloseDials(ctx, item.ID, "the dial was interrupted", e.now()); err != nil {
			e.log.Warn("dials not closed", "call_id", item.ID, "error", err)
			continue
		}
		e.afterFailedDial(ctx, item.ID, call.DialLineError)
	}
}

// sweepInCall ends live calls that lost their session, their room or their agent.
func (e *Engine) sweepInCall(ctx context.Context) {
	calls, err := e.store.CallsIn(ctx, call.StatusInCall, e.now(), sweepBatch)
	if err != nil {
		e.log.Warn("live calls not listed", "error", err)
		return
	}
	now := e.now()
	live := map[string]*session.Session{}
	answered := map[string]time.Time{}
	names := []string{}
	for _, item := range calls {
		row, err := e.store.Session(ctx, *item.SessionID)
		if err != nil {
			e.log.Warn("session of a live call not loaded", "call_id", item.ID, "error", err)
			continue
		}
		if row.IsTerminal() {
			e.completeCall(ctx, item.ID, row)
			continue
		}
		if now.After(item.AnsweredAt.Add(time.Duration(row.HardLimitSeconds)*time.Second + hardCapMargin)) {
			e.endLost(ctx, row, session.EndTimeout, session.OutcomeTimeout, "over its limit")
			continue
		}
		live[row.Room], answered[row.Room] = row, *item.AnsweredAt
		names = append(names, row.Room)
	}
	defer e.absence.keep(live)
	if len(names) == 0 {
		return
	}
	existing, err := e.lk.Rooms.ExistingRooms(ctx, names)
	if err != nil {
		e.log.Warn("rooms of live calls not checked", "error", err)
		return
	}
	for room, row := range live {
		if !existing[room] {
			if now.Sub(answered[room]) >= roomGoneAfter {
				e.endLost(ctx, row, session.EndUserHangup, "", "its room is gone")
			}
			continue
		}
		present, err := e.lk.Rooms.RoomHasAgent(ctx, room)
		if err != nil {
			continue
		}
		if present {
			e.absence.clear(room)
			continue
		}
		if now.Sub(e.absence.mark(room, now)) >= e.set.AgentGoneGrace {
			e.endLost(ctx, row, session.EndError, "", "its agent is gone")
		}
	}
}

func (e *Engine) endLost(ctx context.Context, row *session.Session, reason session.EndReason, outcome, cause string) {
	e.log.Warn("live call ended by the sweep", "session_id", row.ID, "cause", cause)
	if _, err := e.end(ctx, row.ID, reason, outcome, e.now(), true); err != nil {
		e.log.Warn("lost call not ended", "session_id", row.ID, "error", err)
	}
}

// AgentLeft handles LiveKit's webhook: a person on the phone must not listen to silence until the
// next tick.
func (e *Engine) AgentLeft(ctx context.Context, room string) {
	row, err := e.store.LiveSessionInRoom(ctx, room)
	if err != nil || !row.IsPhone() {
		return
	}
	e.absence.mark(room, e.now())
	time.AfterFunc(e.set.AgentGoneGrace, e.Kick)
}

func (e *Engine) expireCalls(ctx context.Context) {
	ids, err := e.store.OverdueCalls(ctx, e.now().Add(-call.ExpireAfter), e.now(), sweepBatch)
	if err != nil {
		e.log.Warn("overdue calls not listed", "error", err)
		return
	}
	for _, id := range ids {
		if _, err := e.store.UpdateCall(ctx, id, func(row *call.Call) ([]postgres.Event, error) {
			if row.Status != call.StatusScheduled {
				return nil, nil
			}
			if err := row.Fail(call.FailureExpired, e.now()); err != nil {
				return nil, err
			}
			return e.event(EventCallFinished, row.TenantID, nil, &row.ID, 0), nil
		}); err != nil {
			e.log.Warn("overdue call not expired", "call_id", id, "error", err)
		}
	}
}

// absences remembers since when a live phone room has had no agent.
type absences struct {
	mu    sync.Mutex
	since map[string]time.Time
}

func (a *absences) mark(room string, at time.Time) time.Time {
	a.mu.Lock()
	defer a.mu.Unlock()
	if since, ok := a.since[room]; ok {
		return since
	}
	a.since[room] = at
	return at
}

func (a *absences) clear(room string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.since, room)
}

func (a *absences) keep(live map[string]*session.Session) {
	a.mu.Lock()
	defer a.mu.Unlock()
	maps.DeleteFunc(a.since, func(room string, _ time.Time) bool { return live[room] == nil })
}

func merged(base, own map[string]string) map[string]string {
	result := map[string]string{}
	maps.Copy(result, base)
	maps.Copy(result, own)
	return result
}
