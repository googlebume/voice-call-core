package call

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/googlebume/voice-call-core/server/livekit"
)

type DialResult string

const (
	DialPending             DialResult = "pending"
	DialAnswered            DialResult = "answered"
	DialNoAnswer            DialResult = "no_answer"
	DialBusy                DialResult = "busy"
	DialDeclined            DialResult = "declined"
	DialInvalidNumber       DialResult = "invalid_number"
	DialAuthFailed          DialResult = "auth_failed"
	DialLineError           DialResult = "line_error"
	DialAgentUnavailable    DialResult = "agent_unavailable"
	DialInternalError       DialResult = "internal_error"
	DialPlatformUnavailable DialResult = "platform_unavailable"
)

func (r DialResult) Retryable() bool {
	return r.CountsAsNoAnswer() || r == DialAgentUnavailable || r == DialLineError
}

func (r DialResult) CountsAsNoAnswer() bool {
	return r == DialNoAnswer || r == DialBusy || r == DialDeclined
}

type Dial struct {
	ID         uuid.UUID  `gorm:"primaryKey" json:"id"`
	CallID     uuid.UUID  `json:"-"`
	AttemptNo  int        `json:"attempt_no"`
	SessionID  *uuid.UUID `json:"session_id"`
	Result     DialResult `json:"result"`
	SIPStatus  *int       `gorm:"column:sip_status" json:"sip_status"`
	Detail     string     `json:"detail"`
	StartedAt  time.Time  `json:"started_at"`
	AnsweredAt *time.Time `json:"answered_at"`
	EndedAt    *time.Time `json:"ended_at"`
}

func (Dial) TableName() string { return "voice_core.dials" }

// ResultOf maps a failed SIP call to what it means for the callee, plus the SIP status if any.
func ResultOf(err error) (DialResult, *int) {
	var sip *livekit.SIPCallError
	if !errors.As(err, &sip) {
		switch {
		case errors.Is(err, livekit.ErrSIPUnavailable):
			return DialPlatformUnavailable, nil
		case errors.Is(err, context.DeadlineExceeded):
			return DialNoAnswer, nil
		}
		return DialLineError, nil
	}
	if sip.StatusCode == 0 {
		switch {
		case sip.PlatformUnavailable:
			return DialPlatformUnavailable, nil
		case sip.RingingTimeout:
			return DialNoAnswer, nil
		}
		return DialLineError, nil
	}
	status := sip.StatusCode
	switch status {
	case 486, 600:
		return DialBusy, &status
	case 603:
		return DialDeclined, &status
	case 408, 480, 487:
		return DialNoAnswer, &status
	case 404, 484:
		return DialInvalidNumber, &status
	case 401, 403, 407:
		return DialAuthFailed, &status
	}
	return DialLineError, &status
}
