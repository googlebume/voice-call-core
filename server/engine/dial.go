package engine

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"runtime/debug"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
	"github.com/googlebume/voice-call-core/server/telephony"
)

const (
	sipMargin       = 15 * time.Second // for LiveKit to answer after the ringing is over
	callMargin      = time.Minute      // LiveKit hangs up this long after the limit, if all else fails
	dialPreparation = time.Minute
	cleanupTimeout  = 30 * time.Second
	readyPoll       = 500 * time.Millisecond
	dialDetailMax   = 500
)

type dialing struct {
	call  call.Call
	dial  call.Dial
	trunk telephony.Trunk
	log   *slog.Logger
}

func (e *Engine) dialBudget(trunk telephony.Trunk) time.Duration {
	return dialPreparation + e.set.AgentWait + trunk.Settings.RingingTimeout() + sipMargin
}

func (e *Engine) startDial(ctx context.Context, claimed postgres.Claimed, trunk telephony.Trunk) {
	d := dialing{call: claimed.Call, dial: claimed.Dial, trunk: trunk, log: e.log.With(
		"call_id", claimed.Call.ID, "attempt", claimed.Dial.AttemptNo, "to", telephony.MaskNumber(claimed.Call.Phone))}
	e.background(ctx, "dial", e.dialBudget(trunk)+cleanupTimeout, func(ctx context.Context) {
		defer func() {
			if value := recover(); value != nil {
				d.log.Error("dial panicked", "panic", value, "stack", string(debug.Stack()))
				e.dialFailed(ctx, d, nil, call.DialInternalError, nil, "internal error")
			}
		}()
		dialCtx, cancel := context.WithTimeout(ctx, e.dialBudget(trunk))
		defer cancel()
		e.dial(dialCtx, d)
	})
}

// dial makes the phone ring only when everything else is ready: the callee must not pick up and
// hear nothing. So the agent joins the room first.
func (e *Engine) dial(ctx context.Context, d dialing) {
	row, ok := e.prepareDial(ctx, d)
	if !ok {
		return
	}
	d.log = d.log.With("session_id", row.ID)
	d.dial.SessionID = &row.ID
	if err := e.store.UpdateDial(ctx, d.dial); err != nil {
		d.log.Warn("dial not linked to its session", "error", err)
	}
	if err := e.dispatch(ctx, row); err != nil {
		e.dialFailed(ctx, d, row, call.DialAgentUnavailable, nil, "the agent was not dispatched")
		d.log.Warn("agent not dispatched", "error", err)
		return
	}
	if err := e.waitAgent(ctx, row.ID); err != nil {
		e.dialFailed(ctx, d, row, call.DialAgentUnavailable, nil, "the agent did not get ready")
		d.log.Warn("agent not ready", "error", err)
		return
	}
	settings := d.trunk.Settings
	sipCtx, cancel := context.WithTimeout(ctx, settings.RingingTimeout()+sipMargin)
	defer cancel()
	name := row.ParticipantName
	if strings.TrimSpace(name) == "" {
		name = "Callee"
	}
	err := e.lk.SIP.CreateParticipant(sipCtx, livekit.SIPCallInput{
		TrunkID: d.trunk.LiveKitTrunkID, CallTo: settings.Dialed(d.call.Phone), FromNumber: settings.CallerID(),
		Room: row.Room, ParticipantIdentity: row.Identity, ParticipantName: name,
		RingingTimeout: settings.RingingTimeout(), MaxCallDuration: time.Duration(row.HardLimitSeconds)*time.Second + callMargin,
	})
	if err != nil {
		result, status := call.ResultOf(err)
		e.dialFailed(ctx, d, row, result, status, hideNumber(err.Error(), d.call.Phone))
		return
	}
	e.answered(ctx, d, row)
}

// prepareDial checks again everything that may have changed since the call was planned, and saves
// the session. It handles its own failures.
func (e *Engine) prepareDial(ctx context.Context, d dialing) (*session.Session, bool) {
	reject := func(reason call.FailureReason, err error) (*session.Session, bool) {
		d.log.Info("call refused before the dial", "reason", reason, "error", err)
		e.closeDial(ctx, d, call.DialInternalError, nil, string(reason))
		e.finishCall(ctx, d.call.ID, func(row *call.Call) error { return row.Fail(reason, e.now()) })
		return nil, false
	}
	putOff := func(detail string, err error) (*session.Session, bool) {
		d.log.Info("dial put off", "detail", detail, "error", err)
		e.closeDial(ctx, d, call.DialInternalError, nil, detail)
		e.finishCall(ctx, d.call.ID, func(row *call.Call) error { return row.Requeue(e.now().Add(call.RequeueDelay)) })
		return nil, false
	}
	if err := telephony.CheckPhone(d.call.Phone, e.set.AllowedNumbers); err != nil {
		return reject(call.FailureInvalidNumber, err)
	}
	var request SessionRequest
	if err := json.Unmarshal(d.call.Request, &request); err != nil {
		return reject(call.FailureRequestInvalid, err)
	}
	channel := session.ChannelLineCheck
	if d.call.Kind == call.KindConversation {
		channel = session.ChannelPhone
		subject := Subject{TenantID: d.call.TenantID, UserID: d.call.UserID, Phone: d.call.Phone, Metadata: request.Metadata}
		if err := e.policy.Authorize(ctx, ActionDial, subject); err != nil {
			if isRefusal(err) {
				return reject(call.FailureNotAllowed, err)
			}
			return putOff("the policy is unavailable", err)
		}
		limits, err := e.policy.Limits(ctx, d.call.TenantID, d.call.UserID)
		if err != nil {
			return putOff("the limits are unavailable", err)
		}
		if err := e.checkMinutes(ctx, limits, d.call.TenantID, d.call.UserID, 0); err != nil {
			if isRefusal(err) {
				return reject(call.FailureMinutesExhausted, err)
			}
			return putOff("the minutes are unavailable", err)
		}
		reserved, err := e.store.ReservedSeconds(ctx, d.call.TenantID, d.dial, e.now())
		if err == nil {
			err = e.checkMinutes(ctx, limits, d.call.TenantID, d.call.UserID, reserved)
		}
		if err != nil {
			return putOff("other live calls may use up the minutes", err)
		}
		active, err := e.store.LiveSessionOf(ctx, d.call.TenantID, d.call.UserID)
		if err != nil {
			return putOff("the callee's sessions are unavailable", err)
		}
		if active != nil && !e.set.AllowParallelSessions {
			e.dialFailed(ctx, d, nil, call.DialBusy, nil, "the callee is in another session")
			return nil, false
		}
	}
	row, err := e.build(ctx, request, channel, &d.call.ID)
	if err != nil {
		if isRefusal(err) {
			return reject(call.FailureRequestInvalid, err)
		}
		return putOff("the prompt is unavailable", err)
	}
	if err := e.store.CreateSession(ctx, row); err != nil {
		return putOff("the session was not saved", err)
	}
	return row, true
}

func (e *Engine) waitAgent(ctx context.Context, id uuid.UUID) error {
	ctx, cancel := context.WithTimeout(ctx, e.set.AgentWait)
	defer cancel()
	for {
		row, err := e.store.Session(ctx, id)
		if err != nil {
			return err
		}
		if row.IsTerminal() {
			return errors.New("the session ended before the agent was ready")
		}
		if row.AgentReadyAt != nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(readyPoll):
		}
	}
}

func (e *Engine) answered(ctx context.Context, d dialing, row *session.Session) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cleanupTimeout)
	defer cancel()
	now := e.now()
	d.dial.Result, d.dial.AnsweredAt = call.DialAnswered, &now
	if err := e.store.UpdateDial(ctx, d.dial); err != nil {
		d.log.Warn("answered dial not saved", "error", err)
	}
	if _, err := e.store.UpdateCall(ctx, d.call.ID, func(item *call.Call) ([]postgres.Event, error) {
		if err := item.Answer(row.ID, now); err != nil {
			return nil, err
		}
		return e.event(EventCallAnswered, item.TenantID, &row.ID, &item.ID, 0), nil
	}); err != nil {
		d.log.Error("answered call not saved, hanging up", "error", err)
		_, _ = e.end(ctx, row.ID, session.EndError, "", now, true)
		return
	}
	d.log.Info("call answered")
	// The callee may have hung up already; the end then found the call still "dialing".
	if current, err := e.store.Session(ctx, row.ID); err == nil && current.IsTerminal() {
		e.completeCall(ctx, d.call.ID, current)
	}
}

func (e *Engine) dialFailed(ctx context.Context, d dialing, row *session.Session, result call.DialResult, status *int, detail string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cleanupTimeout)
	defer cancel()
	d.log.Info("dial failed", "result", result, "sip_status", status, "detail", detail)
	e.closeDial(ctx, d, result, status, detail)
	if row != nil {
		if _, err := e.end(ctx, row.ID, session.EndError, "", e.now(), true); err != nil {
			d.log.Warn("session of a failed dial not ended", "error", err)
		}
	}
	switch result {
	case call.DialAuthFailed:
		e.breakTrunk(ctx, d.trunk, "the provider refused the username or password")
	case call.DialPlatformUnavailable:
		e.breakTrunk(ctx, d.trunk, telephony.ErrorPlatformUnavailable)
	}
	e.afterFailedDial(ctx, d.call.ID, result)
}

// afterFailedDial decides what happens to the call: another attempt, another try that does not
// count, or the end.
func (e *Engine) afterFailedDial(ctx context.Context, id uuid.UUID, result call.DialResult) {
	now := e.now()
	e.finishCall(ctx, id, func(row *call.Call) error {
		switch {
		case result == call.DialInvalidNumber:
			return row.Fail(call.FailureInvalidNumber, now)
		case result == call.DialAuthFailed:
			return row.Requeue(now.Add(row.RetryInterval()))
		case result == call.DialPlatformUnavailable:
			return row.Requeue(now.Add(call.PlatformRetryDelay))
		case result.Retryable() && row.CanRetry():
			return row.Retry(now.Add(row.RetryInterval()))
		case result.CountsAsNoAnswer():
			return row.GiveUp(now)
		case result.Retryable():
			return row.Fail(call.FailureTelephonyUnavailable, now)
		}
		return row.Fail(call.FailureInternalError, now)
	})
}

func (e *Engine) finishCall(ctx context.Context, id uuid.UUID, fn func(*call.Call) error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cleanupTimeout)
	defer cancel()
	row, err := e.store.UpdateCall(ctx, id, func(row *call.Call) ([]postgres.Event, error) {
		if row.Status != call.StatusDialing {
			return nil, fault.ErrConflict
		}
		if err := fn(row); err != nil || !row.Status.IsFinal() {
			return nil, err
		}
		return e.event(EventCallFinished, row.TenantID, nil, &row.ID, 0), nil
	})
	if err != nil {
		e.log.Warn("call not updated after a dial", "call_id", id, "error", err)
		return
	}
	e.log.Info("dial handled", "call_id", id, "status", row.Status, "failure_reason", row.FailureReason, "attempts_made", row.AttemptsMade)
}

func (e *Engine) closeDial(ctx context.Context, d dialing, result call.DialResult, status *int, detail string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cleanupTimeout)
	defer cancel()
	now := e.now()
	d.dial.Result, d.dial.SIPStatus, d.dial.Detail, d.dial.EndedAt = result, status, truncate(detail, dialDetailMax), &now
	if err := e.store.UpdateDial(ctx, d.dial); err != nil {
		d.log.Warn("dial not closed", "error", err)
	}
}

func (e *Engine) breakTrunk(ctx context.Context, trunk telephony.Trunk, message string) {
	e.log.Error("trunk stopped", "trunk_id", trunk.ID, "reason", message)
	if err := e.store.SetTrunkState(ctx, trunk, telephony.TrunkError, message); err != nil {
		e.log.Warn("trunk state not saved", "trunk_id", trunk.ID, "error", err)
	}
}

func hideNumber(message, phone string) string {
	message = strings.ReplaceAll(message, phone, telephony.MaskNumber(phone))
	return strings.ReplaceAll(message, strings.TrimPrefix(phone, "+"), telephony.MaskNumber(phone))
}
