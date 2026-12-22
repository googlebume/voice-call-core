// Package call is a phone call. An outbound one knows when to dial and how many times: it may take
// several dials, and the answered one gets a voice session. An inbound one starts ringing.
package call

import (
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/googlebume/voice-call-core/server/fault"
)

type (
	Status        string
	FailureReason string
	Kind          string
	Direction     string
)

const (
	StatusScheduled Status = "scheduled"
	StatusDialing   Status = "dialing"
	// StatusRinging: somebody is calling us and the agent is about to answer.
	StatusRinging   Status = "ringing"
	StatusInCall    Status = "in_call"
	StatusCompleted Status = "completed"
	// StatusNoAnswer: nobody picked up; for an inbound call, the caller left before the agent did.
	StatusNoAnswer Status = "no_answer"
	StatusFailed   Status = "failed"
	StatusCanceled Status = "canceled"

	Outbound Direction = "outbound"
	Inbound  Direction = "inbound"

	KindConversation Kind = "conversation"
	// KindLineCheck proves the trunk works: the agent says one phrase and hangs up.
	KindLineCheck Kind = "line_check"

	FailureInvalidNumber        FailureReason = "invalid_number"
	FailureNotAllowed           FailureReason = "not_allowed"
	FailureMinutesExhausted     FailureReason = "minutes_exhausted"
	FailureTelephonyUnavailable FailureReason = "telephony_unavailable"
	FailureRequestInvalid       FailureReason = "request_invalid"
	FailureExpired              FailureReason = "expired"
	FailureInternalError        FailureReason = "internal_error"
	// Why an inbound call was not answered, besides not_allowed, minutes_exhausted and
	// request_invalid.
	FailureLinePaused    FailureReason = "line_paused"
	FailureLinesBusy     FailureReason = "lines_busy"
	FailureOutsideHours  FailureReason = "outside_hours"
	FailureCallerBlocked FailureReason = "caller_blocked"

	MaxAttemptsMax        = 10
	MaxAttemptsDefault    = 2
	RetryMinutesMax       = 24 * 60
	RetryMinutesDefault   = 15
	WindowDaysMax         = 31
	WindowMinutesMin      = 15
	ExactDaysAheadMax     = 60
	ExactPastTolerance    = time.Minute
	WindowLead            = time.Minute
	ExpireAfter           = 24 * time.Hour
	RequeueDelay          = 5 * time.Minute
	PlatformRetryDelay    = time.Minute
	LineCheckLimitSeconds = 60
	StaleDialMargin       = 90 * time.Second
	ReasonRequired        = "required"
	ReasonInvalid         = "invalid"
	ReasonOutOfRange      = "out_of_range"
	ReasonPast            = "past"
	ReasonTooShort        = "too_short"
	ReasonWindowPast      = "window_past"
)

// FieldError names the field of the request that is wrong and why.
type FieldError struct{ Field, Reason string }

func (e *FieldError) Error() string { return e.Field + ": " + e.Reason }
func (e *FieldError) Unwrap() error { return fault.ErrValidation }

func (s Status) IsFinal() bool {
	return s == StatusCompleted || s == StatusNoAnswer || s == StatusFailed || s == StatusCanceled
}

type Call struct {
	ID        uuid.UUID `gorm:"primaryKey"`
	Direction Direction
	TenantID  string
	UserID    string
	// TrunkID is set for an outbound call; LineID and SIPCallID for an inbound one.
	TrunkID   *string
	LineID    *string
	SIPCallID *string `gorm:"column:sip_call_id"`
	Kind      Kind
	// Phone is the person's number; empty when an inbound caller hides it.
	Phone string
	// CalledNumber and LinePriceUSD (per minute) belong to an inbound call.
	CalledNumber string
	LinePriceUSD float64
	ScheduleKind ScheduleKind
	Window       *Window `gorm:"serializer:json"`
	ScheduledAt  time.Time
	// Request is the session the call will hold, as the host sent it. The prompt is loaded when
	// dialing starts, not when the call is planned.
	Request              []byte `gorm:"type:jsonb"`
	DurationLimitSeconds int
	NextAttemptAt        *time.Time
	MaxAttempts          int
	RetryMinutes         int
	AttemptsMade         int
	Status               Status
	FailureReason        FailureReason
	SessionID            *uuid.UUID
	AnsweredAt           *time.Time
	EndedAt              *time.Time
	TalkSeconds          int
	CreatedAt            time.Time
	UpdatedAt            time.Time
}

func (Call) TableName() string { return "voice_core.calls" }

type Params struct {
	TenantID, UserID, TrunkID, Phone string
	Kind                             Kind
	Schedule                         Schedule
	ScheduledAt                      time.Time
	Request                          []byte
	DurationLimitSeconds             int
	MaxAttempts, RetryMinutes        int
	Now                              time.Time
}

func New(p Params) (*Call, error) {
	if p.MaxAttempts == 0 {
		p.MaxAttempts = MaxAttemptsDefault
	}
	if p.RetryMinutes == 0 {
		p.RetryMinutes = RetryMinutesDefault
	}
	if p.Kind == "" {
		p.Kind = KindConversation
	}
	if p.Kind == KindLineCheck {
		p.MaxAttempts = 1
	}
	if p.MaxAttempts < 1 || p.MaxAttempts > MaxAttemptsMax {
		return nil, &FieldError{Field: "max_attempts", Reason: ReasonOutOfRange}
	}
	if p.RetryMinutes < 1 || p.RetryMinutes > RetryMinutesMax {
		return nil, &FieldError{Field: "retry_minutes", Reason: ReasonOutOfRange}
	}
	now, at := p.Now.UTC(), p.ScheduledAt.UTC()
	// Ordered ids: calls planned together for one moment are dialed in the order they were given.
	id, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	return &Call{
		ID: id, Direction: Outbound, TenantID: p.TenantID, UserID: p.UserID, TrunkID: &p.TrunkID, Kind: p.Kind, Phone: p.Phone,
		ScheduleKind: p.Schedule.Kind, Window: p.Schedule.Window, ScheduledAt: at, NextAttemptAt: &at,
		Request: p.Request, DurationLimitSeconds: p.DurationLimitSeconds,
		MaxAttempts: p.MaxAttempts, RetryMinutes: p.RetryMinutes,
		Status: StatusScheduled, CreatedAt: now, UpdatedAt: now,
	}, nil
}

type InboundParams struct {
	TenantID, UserID, LineID, SIPCallID string
	Caller, CalledNumber                string
	LinePriceUSD                        float64
	Request                             []byte
	DurationLimitSeconds                int
	Now                                 time.Time
}

// NewInbound is a call that is ringing right now.
func NewInbound(p InboundParams) (*Call, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	now := p.Now.UTC()
	return &Call{
		ID: id, Direction: Inbound, TenantID: p.TenantID, UserID: p.UserID, LineID: &p.LineID, SIPCallID: &p.SIPCallID,
		Kind: KindConversation, Phone: p.Caller, CalledNumber: p.CalledNumber, LinePriceUSD: p.LinePriceUSD,
		ScheduleKind: ScheduleNow, ScheduledAt: now, Request: p.Request, DurationLimitSeconds: p.DurationLimitSeconds,
		MaxAttempts: 1, AttemptsMade: 1, Status: StatusRinging, CreatedAt: now, UpdatedAt: now,
	}, nil
}

func (c *Call) RetryInterval() time.Duration { return time.Duration(c.RetryMinutes) * time.Minute }

func (c *Call) CanRetry() bool { return c.AttemptsMade < c.MaxAttempts }

func (c *Call) BeginDial() error {
	if err := c.require(StatusScheduled); err != nil {
		return err
	}
	c.Status = StatusDialing
	c.AttemptsMade++
	c.NextAttemptAt = nil
	return nil
}

func (c *Call) Answer(sessionID uuid.UUID, at time.Time) error {
	if err := c.require(StatusDialing, StatusRinging); err != nil {
		return err
	}
	at = at.UTC()
	c.Status, c.SessionID, c.AnsweredAt = StatusInCall, &sessionID, &at
	return nil
}

// Retry plans the next attempt; this one stays counted.
func (c *Call) Retry(next time.Time) error {
	if err := c.require(StatusDialing); err != nil {
		return err
	}
	next = next.UTC()
	c.Status, c.NextAttemptAt, c.SessionID = StatusScheduled, &next, nil
	return nil
}

// Requeue plans the dial again without counting it: the fault was ours, not the callee's.
func (c *Call) Requeue(next time.Time) error {
	if err := c.Retry(next); err != nil {
		return err
	}
	c.AttemptsMade = max(c.AttemptsMade-1, 0)
	return nil
}

func (c *Call) GiveUp(at time.Time) error {
	if err := c.require(StatusDialing, StatusRinging); err != nil {
		return err
	}
	c.finish(StatusNoAnswer, at)
	return nil
}

func (c *Call) Fail(reason FailureReason, at time.Time) error {
	if c.Status.IsFinal() {
		return c.illegal(StatusFailed)
	}
	c.FailureReason = reason
	c.finish(StatusFailed, at)
	return nil
}

func (c *Call) Complete(talkSeconds int, at time.Time) error {
	if err := c.require(StatusInCall); err != nil {
		return err
	}
	c.TalkSeconds = max(talkSeconds, 0)
	c.finish(StatusCompleted, at)
	return nil
}

func (c *Call) Cancel(at time.Time) error {
	if err := c.require(StatusScheduled); err != nil {
		return err
	}
	c.finish(StatusCanceled, at)
	return nil
}

func (c *Call) Reschedule(schedule Schedule, at time.Time) error {
	if err := c.require(StatusScheduled); err != nil {
		return err
	}
	at = at.UTC()
	c.ScheduleKind, c.Window, c.ScheduledAt, c.NextAttemptAt = schedule.Kind, schedule.Window, at, &at
	return nil
}

func (c *Call) finish(status Status, at time.Time) {
	at = at.UTC()
	c.Status, c.EndedAt, c.NextAttemptAt = status, &at, nil
}

func (c *Call) require(from ...Status) error {
	if !slices.Contains(from, c.Status) {
		return fmt.Errorf("%w: the call is %s, not %s", fault.ErrConflict, c.Status, from[0])
	}
	return nil
}

func (c *Call) illegal(to Status) error {
	return fmt.Errorf("%w: the call is already %s, it cannot become %s", fault.ErrConflict, c.Status, to)
}
