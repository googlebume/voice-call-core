package engine

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/pricing"
	"github.com/googlebume/voice-call-core/server/session"
)

const (
	historyMax     = 40
	resumeLinesMax = 5
	// Token counts sent as the person hangs up arrive after the end and still cost money.
	lateUsage = 10 * time.Minute

	knowledgeTopK        = 4
	knowledgeTopKMax     = 8
	knowledgeQueryMax    = 200
	knowledgeFragmentMax = 340
	knowledgeTimeout     = 4 * time.Second
)

type HistoryTurn struct {
	Speaker session.Speaker `json:"speaker"`
	Text    string          `json:"text"`
}

// AgentConfig is all an agent needs to hold the talk. The job is a fresh process every time, so
// after a return it also gets what was said, the next turn number and the time that is left.
type AgentConfig struct {
	Session *session.Session
	Window  session.Window
	// Direction tells who called whom; empty for a browser session.
	Direction      call.Direction
	Knowledge      bool
	KnowledgeCalls int
	Remaining      time.Duration
	Elapsed        time.Duration
	AbsenceGrace   time.Duration
	TurnIndexBase  int
	History        []HistoryTurn
	ResumeLines    []string
}

func (e *Engine) AgentConfig(ctx context.Context, id uuid.UUID) (AgentConfig, error) {
	row, err := e.store.Session(ctx, id)
	if err != nil {
		return AgentConfig{}, err
	}
	if row.IsTerminal() {
		return AgentConfig{}, fmt.Errorf("%w: the session is over", fault.ErrNotFound)
	}
	turns, err := e.store.Turns(ctx, id)
	if err != nil {
		return AgentConfig{}, err
	}
	now := e.now()
	elapsed := row.Elapsed(now)
	config := AgentConfig{
		Session: row, Window: row.Closing.Window(row.DurationLimitSeconds).ShiftedBy(int(elapsed.Seconds())),
		Knowledge: e.knowledge != nil && len(row.KnowledgeIDs) > 0, KnowledgeCalls: e.set.KnowledgeMaxCalls,
		Remaining: row.Remaining(now), Elapsed: elapsed, AbsenceGrace: e.set.AbsenceGrace,
		History: []HistoryTurn{}, ResumeLines: []string{},
	}
	if row.CallID != nil {
		item, err := e.store.Call(ctx, *row.CallID)
		if err != nil {
			return AgentConfig{}, err
		}
		config.Direction = item.Direction
	}
	for _, turn := range turns {
		config.TurnIndexBase = max(config.TurnIndexBase, turn.TurnIndex+1)
		config.History = append(config.History, HistoryTurn{Speaker: turn.Speaker, Text: turn.Text})
		if turn.IsResumeReaction {
			config.ResumeLines = append(config.ResumeLines, turn.Text)
		}
	}
	config.History = config.History[max(len(config.History)-historyMax, 0):]
	config.ResumeLines = config.ResumeLines[max(len(config.ResumeLines)-resumeLinesMax, 0):]
	return config, nil
}

// AgentEvent is a report of the agent worker. Which fields matter depends on Kind.
type AgentEvent struct {
	Kind       string
	OccurredAt time.Time
	Turn       *session.Turn
	EndReason  session.EndReason
	Outcome    string
	Usage      *pricing.Usage
}

func (e *Engine) RecordAgentEvent(ctx context.Context, id uuid.UUID, event AgentEvent) error {
	now := e.now()
	at := event.OccurredAt.UTC()
	if event.OccurredAt.IsZero() || at.After(now) {
		at = now
	}
	switch event.Kind {
	case "agent_ready":
		return e.change(ctx, id, func(row *session.Session) ([]postgres.Event, error) {
			row.MarkAgentReady(at)
			return nil, nil
		})
	case "started":
		return e.started(ctx, id, at)
	case "turn":
		if event.Turn == nil {
			return fmt.Errorf("%w: turn is required", fault.ErrValidation)
		}
		event.Turn.SessionID, event.Turn.CreatedAt = id, at
		turn, err := session.NewTurn(*event.Turn)
		if err != nil {
			return err
		}
		if _, err := e.store.Session(ctx, id); err != nil {
			return err
		}
		return e.store.AppendTurn(ctx, turn)
	case "usage":
		return e.recordUsage(ctx, id, event.Usage, at)
	case "user_left":
		return e.userLeft(ctx, id, at)
	case "user_returned":
		return e.change(ctx, id, func(row *session.Session) ([]postgres.Event, error) { return nil, row.MarkReturned(at) })
	case "ended":
		_, err := e.end(ctx, id, event.EndReason, event.Outcome, at, false)
		return err
	}
	return fmt.Errorf("%w: unknown event %q", fault.ErrValidation, event.Kind)
}

// change applies a report to a live session. A report that comes after the end is out of date,
// not wrong, so it is dropped quietly.
func (e *Engine) change(ctx context.Context, id uuid.UUID, fn func(*session.Session) ([]postgres.Event, error)) error {
	_, err := e.store.UpdateSession(ctx, id, func(row *session.Session) ([]postgres.Event, error) {
		if row.IsTerminal() {
			return nil, nil
		}
		return fn(row)
	})
	return err
}

func (e *Engine) started(ctx context.Context, id uuid.UUID, at time.Time) error {
	first := false
	row, err := e.store.UpdateSession(ctx, id, func(row *session.Session) ([]postgres.Event, error) {
		first = row.StartedAt == nil
		if err := row.MarkStarted(at); err != nil || !first {
			return nil, err
		}
		return e.event(EventSessionStarted, row.TenantID, &row.ID, row.CallID, 0), nil
	})
	if err != nil {
		return err
	}
	if row.CallID != nil {
		if err := e.answerInbound(ctx, row); err != nil {
			return err
		}
	}
	if first {
		e.startRecording(ctx, row)
	}
	return nil
}

func (e *Engine) userLeft(ctx context.Context, id uuid.UUID, at time.Time) error {
	row, err := e.store.Session(ctx, id)
	if err != nil {
		return err
	}
	// Nobody comes back to a phone call or to an interview.
	if row.IsPhone() || row.Profile == session.ProfileInterview {
		_, err := e.end(ctx, id, session.EndUserHangup, "", at, false)
		return err
	}
	return e.change(ctx, id, func(row *session.Session) ([]postgres.Event, error) { return nil, row.MarkAway(at) })
}

func (e *Engine) recordUsage(ctx context.Context, id uuid.UUID, usage *pricing.Usage, at time.Time) error {
	if usage == nil {
		return fmt.Errorf("%w: usage is required", fault.ErrValidation)
	}
	usage.OccurredAt = at
	normal, err := usage.Normalize(e.now())
	if err != nil {
		return err
	}
	row, err := e.store.Session(ctx, id)
	if err != nil {
		return err
	}
	if !row.Billable() || (row.EndedAt != nil && at.After(row.EndedAt.Add(lateUsage))) {
		return nil
	}
	var cost *float64
	if value, ok := e.prices.CostOf(normal); ok {
		cost = &value
	} else {
		e.log.Warn("usage without a price", "session_id", id, "provider", normal.Provider, "model", normal.Model)
	}
	return e.store.AppendUsage(ctx, row, normal, cost)
}

// KnowledgeQuery is one lookup the agent makes during a talk.
type KnowledgeQuery struct {
	TenantID     string   `json:"tenant_id"`
	SessionID    string   `json:"session_id"`
	KnowledgeIDs []string `json:"knowledge_ids"`
	Query        string   `json:"query"`
	TopK         int      `json:"top_k"`
}

// Knowledge finds text the agent may answer from, best first.
type Knowledge interface {
	Search(ctx context.Context, query KnowledgeQuery) ([]string, error)
}

// LookupKnowledge returns short fragments and a status: ok, empty or unavailable. An outage is a
// status, not an error: the agent says it does not know and the talk goes on.
func (e *Engine) LookupKnowledge(ctx context.Context, id uuid.UUID, query string, topK int) ([]string, string, error) {
	row, err := e.store.Session(ctx, id)
	if err != nil {
		return nil, "", err
	}
	if row.IsTerminal() {
		return nil, "", fault.ErrNotFound
	}
	query = truncate(strings.TrimSpace(query), knowledgeQueryMax)
	if query == "" {
		return nil, "", fmt.Errorf("%w: query is required", fault.ErrValidation)
	}
	if e.knowledge == nil || len(row.KnowledgeIDs) == 0 {
		return []string{}, "empty", nil
	}
	if topK <= 0 {
		topK = knowledgeTopK
	}
	ctx, cancel := context.WithTimeout(ctx, knowledgeTimeout)
	defer cancel()
	found, err := e.knowledge.Search(ctx, KnowledgeQuery{
		TenantID: row.TenantID, SessionID: id.String(), KnowledgeIDs: row.KnowledgeIDs, Query: query, TopK: min(topK, knowledgeTopKMax),
	})
	if err != nil {
		e.log.Warn("knowledge lookup failed", "session_id", id, "error", err)
		return []string{}, "unavailable", nil
	}
	fragments := []string{}
	for _, text := range found {
		if text = strings.Join(strings.Fields(text), " "); text != "" && len(fragments) < min(topK, knowledgeTopKMax) {
			fragments = append(fragments, "- "+truncate(text, knowledgeFragmentMax))
		}
	}
	if len(fragments) == 0 {
		return fragments, "empty", nil
	}
	return fragments, "ok", nil
}

func truncate(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit])
}
