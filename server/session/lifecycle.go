package session

import (
	"fmt"
	"slices"
	"time"

	"github.com/googlebume/voice-call-core/server/fault"
)

func (s *Session) IsTerminal() bool { return s.Status == StatusEnded || s.Status == StatusFailed }

// IsAbandoned: the person is not in the room, but the session is alive and waits for them.
func (s *Session) IsAbandoned() bool { return s.AwaySince != nil && !s.IsTerminal() }

func (s *Session) IsPaused() bool { return s.PausedAt != nil && !s.IsTerminal() }

func (s *Session) IsPhone() bool { return s.Channel != ChannelBrowser }

// Billable: a line check is not a conversation, its time and tokens are not counted.
func (s *Session) Billable() bool { return s.Channel != ChannelLineCheck }

func (s *Session) hardLimit() time.Duration { return time.Duration(s.HardLimitSeconds) * time.Second }

// Deadline is when the session ends by itself; nil until the talk starts.
func (s *Session) Deadline(now time.Time) *time.Time {
	if s.StartedAt == nil {
		return nil
	}
	deadline := s.StartedAt.UTC().Add(s.hardLimit() + s.pausedTotal() + s.openPause(now))
	return &deadline
}

// Remaining is never negative: zero means the time is over.
func (s *Session) Remaining(now time.Time) time.Duration {
	deadline := s.Deadline(now)
	if deadline == nil {
		return s.hardLimit()
	}
	return max(deadline.Sub(now), 0)
}

func (s *Session) IsExpired(now time.Time) bool {
	deadline := s.Deadline(now)
	return deadline != nil && now.After(*deadline)
}

// Elapsed is the time of the talk without pauses. It is also what the minutes are counted by.
func (s *Session) Elapsed(now time.Time) time.Duration {
	if s.StartedAt == nil {
		return 0
	}
	end := now
	if s.EndedAt != nil {
		end = *s.EndedAt
	}
	return max(end.Sub(*s.StartedAt)-s.pausedTotal()-s.openPause(end), 0)
}

func (s *Session) MarkStarted(at time.Time) error {
	if err := s.requireLive("start"); err != nil {
		return err
	}
	at = at.UTC()
	if s.StartedAt == nil {
		s.StartedAt = &at
	}
	if s.PausedAt == nil && s.AwaySince == nil {
		s.Status = StatusActive
	}
	return nil
}

func (s *Session) MarkAgentReady(at time.Time) {
	if s.AgentReadyAt == nil {
		at = at.UTC()
		s.AgentReadyAt = &at
	}
}

func (s *Session) Pause(at time.Time) error {
	if err := s.requireLive("pause"); err != nil {
		return err
	}
	if s.StartedAt == nil {
		return fmt.Errorf("%w: the session has not started yet", fault.ErrConflict)
	}
	if s.PausedAt == nil {
		at = at.UTC()
		s.PausedAt = &at
		s.Status = StatusPaused
	}
	return nil
}

func (s *Session) Unpause(at time.Time) error {
	if err := s.requireLive("resume"); err != nil {
		return err
	}
	s.closePause(at)
	s.activateIfPresent()
	return nil
}

// MarkAway: the person left and did not come back in time. An open pause is closed here, or
// "paused and closed the tab" would stop the clock forever.
func (s *Session) MarkAway(at time.Time) error {
	if err := s.requireLive("mark away"); err != nil {
		return err
	}
	s.closePause(at)
	if s.AwaySince == nil {
		at = at.UTC()
		s.AwaySince = &at
		s.Status = StatusPaused
	}
	return nil
}

// MarkReturned comes from two places, the token request and the agent's event, so the second one
// must change nothing.
func (s *Session) MarkReturned(at time.Time) error {
	if err := s.requireLive("mark returned"); err != nil {
		return err
	}
	if s.AwaySince != nil {
		at = at.UTC()
		s.AwayTotalMs += max(at.Sub(*s.AwaySince).Milliseconds(), 0)
		s.AwaySince = nil
		s.ResumeCount++
		s.LastResumedAt = &at
	}
	s.activateIfPresent()
	return nil
}

// End reports whether this call ended the session. A later call may only add an outcome that is
// still missing: the person's hangup and the agent's "ended" race each other.
func (s *Session) End(reason EndReason, outcome string, at time.Time) (bool, error) {
	if !slices.Contains([]EndReason{EndUserHangup, EndAgentHangup, EndTimeout, EndError}, reason) {
		return false, fmt.Errorf("%w: end_reason %q is unknown", fault.ErrValidation, reason)
	}
	if outcome != "" && !outcomeID.MatchString(outcome) {
		return false, fmt.Errorf("%w: outcome %q is invalid", fault.ErrValidation, outcome)
	}
	if s.IsTerminal() {
		if s.Status == StatusEnded && s.Outcome == "" {
			s.Outcome = outcome
		}
		return false, nil
	}
	at = at.UTC()
	s.closePause(at)
	s.Status = StatusEnded
	if reason == EndError {
		s.Status = StatusFailed
	}
	s.EndedAt = &at
	s.EndReason = reason
	s.Outcome = outcome
	return true, nil
}

func (s *Session) activateIfPresent() {
	if s.PausedAt == nil && s.AwaySince == nil && s.StartedAt != nil {
		s.Status = StatusActive
	}
}

func (s *Session) pausedTotal() time.Duration {
	return time.Duration(s.PausedTotalMs) * time.Millisecond
}

func (s *Session) openPause(now time.Time) time.Duration {
	if s.PausedAt == nil {
		return 0
	}
	return max(now.Sub(*s.PausedAt), 0)
}

func (s *Session) closePause(at time.Time) {
	s.PausedTotalMs += s.openPause(at).Milliseconds()
	s.PausedAt = nil
}

func (s *Session) requireLive(action string) error {
	if s.IsTerminal() {
		return fmt.Errorf("%w: cannot %s a session that is %s", fault.ErrConflict, action, s.Status)
	}
	return nil
}
