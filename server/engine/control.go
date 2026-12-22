package engine

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/prompt"
	"github.com/googlebume/voice-call-core/server/session"
)

const (
	EventSessionStarted  = "session.started"
	EventSessionEnded    = "session.ended"
	EventRecordingReady  = "recording.ready"
	EventRecordingFailed = "recording.failed"
	EventCallAnswered    = "call.answered"
	EventCallFinished    = "call.finished"

	// The agent sends its last turn and token counts right around the end. The report waits for them.
	endedReportDelay = 5 * time.Second
	afterEndTimeout  = time.Minute
)

func promptText(text string) prompt.Template { return prompt.Template{Text: text} }

// Session returns a session of the tenant; an empty tenant means any.
func (e *Engine) Session(ctx context.Context, tenantID string, id uuid.UUID) (*session.Session, error) {
	return e.ofTenant(ctx, tenantID, id)
}

// Timing is the server's clock of a session. A browser must show this one: its own counter starts
// from zero after a reload.
type Timing struct {
	ExpiresAt        *time.Time `json:"expires_at"`
	ElapsedSeconds   int        `json:"elapsed_seconds"`
	RemainingSeconds int        `json:"remaining_seconds"`
	Paused           bool       `json:"paused"`
	Abandoned        bool       `json:"abandoned"`
	ResumeCount      int        `json:"resume_count"`
	ResumesLeft      int        `json:"resumes_left"`
}

func (e *Engine) Timing(row *session.Session) Timing {
	now := e.now()
	return Timing{
		ExpiresAt: row.Deadline(now), ElapsedSeconds: int(row.Elapsed(now).Seconds()), RemainingSeconds: int(row.Remaining(now).Seconds()),
		Paused: row.IsPaused(), Abandoned: row.IsAbandoned(),
		ResumeCount: row.ResumeCount, ResumesLeft: max(e.set.MaxResumes-row.ResumeCount, 0),
	}
}

// Token lets the person into the room, for the first time or after they dropped off. A person who
// was away finds the room without an agent, so on a return the agent is called back here.
func (e *Engine) Token(ctx context.Context, tenantID string, id uuid.UUID) (*session.Session, *livekit.IssuedToken, error) {
	row, err := e.ofTenant(ctx, tenantID, id)
	if err != nil {
		return nil, nil, err
	}
	if row.Channel != session.ChannelBrowser {
		return nil, nil, fmt.Errorf("%w: a phone session has no browser token", fault.ErrConflict)
	}
	if !row.IsTerminal() && row.IsExpired(e.now()) {
		if row, err = e.end(ctx, id, session.EndTimeout, session.OutcomeTimeout, e.now(), true); err != nil {
			return nil, nil, err
		}
	}
	returning := false
	row, err = e.store.UpdateSession(ctx, id, func(row *session.Session) ([]postgres.Event, error) {
		if row.IsTerminal() {
			return nil, sessionEnded()
		}
		returning = row.IsAbandoned()
		if !returning {
			return nil, nil
		}
		if row.ResumeCount >= e.set.MaxResumes {
			return nil, fault.NewLimit("resume_limit", "this session cannot be resumed any more")
		}
		return nil, row.MarkReturned(e.now())
	})
	if err != nil {
		return nil, nil, err
	}
	if returning {
		if err := e.dispatch(ctx, row); err != nil {
			// Without this the next try would see a present person and call no agent.
			_, undoErr := e.store.UpdateSession(context.WithoutCancel(ctx), id, func(row *session.Session) ([]postgres.Event, error) {
				row.ResumeCount = max(row.ResumeCount-1, 0)
				return nil, row.MarkAway(e.now())
			})
			if undoErr != nil {
				e.log.Error("return not undone after a failed dispatch", "session_id", id, "error", undoErr)
			}
			return nil, nil, unavailable("call the agent back", err)
		}
		e.log.Info("session resumed", "session_id", id, "resume_count", row.ResumeCount)
	}
	token, err := e.issue(row, returning)
	return row, token, err
}

func (e *Engine) dispatch(ctx context.Context, row *session.Session) error {
	return e.lk.Agents.Dispatch(ctx, livekit.DispatchInput{
		Room: row.Room, SessionID: row.ID.String(), Model: row.Voice.Model, Voice: row.Voice.Voice,
	})
}

func (e *Engine) SetPaused(ctx context.Context, tenantID string, id uuid.UUID, paused bool) (*session.Session, error) {
	if _, err := e.ofTenant(ctx, tenantID, id); err != nil {
		return nil, err
	}
	return e.store.UpdateSession(ctx, id, func(row *session.Session) ([]postgres.Event, error) {
		switch {
		case row.IsTerminal():
			return nil, sessionEnded()
		case paused:
			return nil, row.Pause(e.now())
		}
		return nil, row.Unpause(e.now())
	})
}

// End closes a session on the person's or the host's request. Ending twice is fine.
func (e *Engine) End(ctx context.Context, tenantID string, id uuid.UUID) (*session.Session, error) {
	if _, err := e.ofTenant(ctx, tenantID, id); err != nil {
		return nil, err
	}
	return e.end(ctx, id, session.EndUserHangup, "", e.now(), true)
}

// end is the only way a session finishes. closeRoom is false when the agent itself reports the
// end: it leaves the room on its own, after the last words have been heard.
func (e *Engine) end(ctx context.Context, id uuid.UUID, reason session.EndReason, outcome string, at time.Time, closeRoom bool) (*session.Session, error) {
	ended := false
	row, err := e.store.UpdateSession(ctx, id, func(row *session.Session) ([]postgres.Event, error) {
		var err error
		if ended, err = row.End(reason, outcome, at); err != nil || !ended {
			return nil, err
		}
		if row.CallID != nil && row.StartedAt == nil {
			return nil, nil // nobody picked up: call.finished tells about that
		}
		return e.event(EventSessionEnded, row.TenantID, &row.ID, row.CallID, endedReportDelay), nil
	})
	if err != nil {
		return nil, fmt.Errorf("end session: %w", err)
	}
	if !ended {
		return row, nil
	}
	e.log.Info("session ended", "session_id", id, "tenant_id", row.TenantID, "reason", row.EndReason, "outcome", row.Outcome,
		"talk_seconds", int(row.Elapsed(at).Seconds()))
	snapshot := *row
	e.background(ctx, "after session end", afterEndTimeout, func(ctx context.Context) {
		e.stopRecording(ctx, &snapshot)
		if snapshot.CallID != nil {
			e.completeCall(ctx, *snapshot.CallID, &snapshot)
		}
		if closeRoom || snapshot.IsPhone() {
			e.deleteRoom(ctx, snapshot.Room)
		}
	})
	return row, nil
}

func (e *Engine) deleteRoom(ctx context.Context, room string) {
	if err := e.lk.Rooms.DeleteRoom(ctx, room); err != nil && !isAny(err, livekit.ErrRoomNotFound) {
		e.log.Warn("room not deleted", "room", room, "error", err)
	}
}

func sessionEnded() error { return fault.NewLimit("session_ended", "the session is over") }

// Report is everything known about a session after it.
type Report struct {
	Session *session.Session
	Turns   []session.Turn
	Usage   []postgres.UsageLine
	// CostUSD covers the models and, for a phone call, the line. Unpriced means some of it had no
	// price and the real cost is higher.
	CostUSD  float64
	Unpriced bool
}

func (e *Engine) Report(ctx context.Context, tenantID string, id uuid.UUID) (Report, error) {
	row, err := e.ofTenant(ctx, tenantID, id)
	if err != nil {
		return Report{}, err
	}
	turns, err := e.store.Turns(ctx, id)
	if err != nil {
		return Report{}, err
	}
	report := Report{Session: row, Turns: session.Transcript(turns, row.Elapsed(e.now()))}
	if report.Usage, err = e.store.SessionUsage(ctx, id); err != nil {
		return Report{}, err
	}
	for _, line := range report.Usage {
		report.CostUSD += line.CostUSD
		report.Unpriced = report.Unpriced || line.UnpricedReports > 0
	}
	if row.CallID != nil {
		line, err := e.lineCost(ctx, *row.CallID, row.Elapsed(e.now()))
		if err != nil {
			return Report{}, err
		}
		report.CostUSD += line
	}
	return report, nil
}
