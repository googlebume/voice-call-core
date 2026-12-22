package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
)

// SessionRequest describes a session. Only the tenant, the user and a prompt are required.
type SessionRequest struct {
	TenantID        string          `json:"tenant_id"`
	UserID          string          `json:"user_id"`
	ParticipantName string          `json:"participant_name,omitempty"`
	Profile         session.Profile `json:"profile,omitempty"`

	// Either the text itself, or the id of a template and its variables. Variables are also
	// filled into system_prompt.
	SystemPrompt string            `json:"system_prompt,omitempty"`
	PromptID     string            `json:"prompt_id,omitempty"`
	Variables    map[string]string `json:"variables,omitempty"`

	Voice                session.Voice        `json:"voice,omitzero"`
	Locale               string               `json:"locale,omitempty"`
	FollowSpokenLanguage bool                 `json:"follow_spoken_language,omitempty"`
	Greeting             session.GreetingMode `json:"greeting,omitempty"`
	DurationLimitSeconds int                  `json:"duration_limit_seconds,omitempty"`
	Closing              session.Closing      `json:"closing,omitempty"`
	SoftMinSeconds       *int                 `json:"soft_min_seconds,omitempty"`
	SoftMaxSeconds       *int                 `json:"soft_max_seconds,omitempty"`
	KnowledgeIDs         []string             `json:"knowledge_ids,omitempty"`
	Outcomes             []session.Outcome    `json:"outcomes,omitempty"`
	Metadata             map[string]string    `json:"metadata,omitempty"`
	Recording            *bool                `json:"recording,omitempty"`
}

// Started is a new session with its token, or a place in the queue.
type Started struct {
	Session *session.Session
	Token   *livekit.IssuedToken

	Ticket    *postgres.Ticket
	Position  int
	PollAfter time.Duration
}

// CreateSession starts a browser session, or queues the user when all seats are taken.
func (e *Engine) CreateSession(ctx context.Context, request SessionRequest) (Started, error) {
	return e.admit(ctx, request, uuid.Nil)
}

// PollTicket keeps the place in the queue and starts the session when its turn comes.
func (e *Engine) PollTicket(ctx context.Context, id uuid.UUID) (Started, error) {
	ticket, err := e.store.Ticket(ctx, id)
	if err != nil {
		return Started{}, err
	}
	var request SessionRequest
	if err := json.Unmarshal(ticket.Request, &request); err != nil {
		return Started{}, fmt.Errorf("read queued request: %w", err)
	}
	limits, err := e.policy.Limits(ctx, ticket.TenantID, ticket.UserID)
	if err != nil {
		return Started{}, unavailable("limits", err)
	}
	position, ready, err := e.store.TouchTicket(ctx, ticket, e.seats(limits).Limit, e.now())
	if err != nil {
		return Started{}, err
	}
	if !ready {
		return Started{Ticket: ticket, Position: position, PollAfter: e.set.PollAfter}, nil
	}
	started, err := e.admit(ctx, request, id)
	if err != nil && isRefusal(err) || isActiveSession(err) {
		// The user will never get in with this request: free the place for the next one.
		if deleteErr := e.store.DeleteTicket(ctx, id); deleteErr != nil {
			e.log.Warn("refused queue ticket not deleted", "ticket_id", id, "error", deleteErr)
		}
	}
	return started, err
}

func (e *Engine) CancelTicket(ctx context.Context, id uuid.UUID) error {
	return e.store.DeleteTicket(ctx, id)
}

func (e *Engine) admit(ctx context.Context, request SessionRequest, ticketID uuid.UUID) (Started, error) {
	if err := validateOwner(request); err != nil {
		return Started{}, err
	}
	subject := Subject{TenantID: request.TenantID, UserID: request.UserID, Metadata: request.Metadata}
	if err := e.policy.Authorize(ctx, ActionTalk, subject); err != nil {
		return Started{}, orUnavailable("authorize", err)
	}
	limits, err := e.policy.Limits(ctx, request.TenantID, request.UserID)
	if err != nil {
		return Started{}, unavailable("limits", err)
	}
	if err := e.checkMinutes(ctx, limits, request.TenantID, request.UserID, 0); err != nil {
		return Started{}, err
	}
	row, err := e.build(ctx, request, session.ChannelBrowser, nil)
	if err != nil {
		return Started{}, err
	}
	raw, err := json.Marshal(request)
	if err != nil {
		return Started{}, fmt.Errorf("encode request: %w", err)
	}
	// Signed before the session is saved: a seat must not be held by a session nobody can enter.
	token, err := e.issue(row, false)
	if err != nil {
		return Started{}, err
	}
	admission, err := e.store.Admit(ctx, row, raw, ticketID, e.seats(limits), e.now())
	if err != nil {
		return Started{}, err
	}
	if !admission.Admitted {
		e.log.Info("session queued", "tenant_id", request.TenantID, "ticket_id", admission.Ticket.ID, "position", admission.Position)
		return Started{Ticket: &admission.Ticket, Position: admission.Position, PollAfter: e.set.PollAfter}, nil
	}
	e.log.Info("session created", "session_id", row.ID, "tenant_id", row.TenantID, "provider", row.Voice.Provider, "model", row.Voice.Model)
	return Started{Session: row, Token: token}, nil
}

func (e *Engine) seats(limits Limits) postgres.Seats {
	limit := limits.MaxConcurrent
	if limit <= 0 {
		limit = e.set.MaxConcurrent
	}
	return postgres.Seats{Limit: limit, MaxWaiting: e.set.MaxWaiting, TicketTTL: e.set.TicketTTL, OnePerUser: !e.set.AllowParallelSessions}
}

// build turns a request into a session with its final prompt and voice. It saves nothing.
func (e *Engine) build(ctx context.Context, request SessionRequest, channel session.Channel, callID *uuid.UUID) (*session.Session, error) {
	text, err := e.renderPrompt(ctx, request)
	if err != nil {
		return nil, err
	}
	voice, err := request.Voice.Resolve(e.set.Voice)
	if err != nil {
		return nil, err
	}
	limit := request.DurationLimitSeconds
	if limit == 0 {
		limit = int(e.set.SessionMax.Seconds())
	}
	// Up to soft min the agent keeps the talk going, after soft max it starts to round it off.
	softMin, softMax := min(240, limit*2/5), min(480, limit*4/5)
	if request.SoftMinSeconds != nil {
		softMin = *request.SoftMinSeconds
	}
	if request.SoftMaxSeconds != nil {
		softMax = *request.SoftMaxSeconds
	}
	recording := e.set.RecordByDefault
	if request.Recording != nil {
		recording = *request.Recording
	}
	return session.New(session.Params{
		TenantID: request.TenantID, UserID: request.UserID, CallID: callID,
		Profile: request.Profile, Channel: channel, ParticipantName: request.ParticipantName,
		Locale: request.Locale, FollowLanguage: request.FollowSpokenLanguage, Greeting: request.Greeting,
		SystemPrompt: text, PromptID: request.PromptID, Voice: voice,
		KnowledgeIDs: request.KnowledgeIDs, Outcomes: request.Outcomes, Metadata: request.Metadata,
		RecordingWanted: recording, DurationLimit: limit, Closing: request.Closing,
		SoftMin: softMin, SoftMax: softMax, Now: e.now(),
	})
}

func (e *Engine) renderPrompt(ctx context.Context, request SessionRequest) (string, error) {
	inline := strings.TrimSpace(request.SystemPrompt) != ""
	if inline == (request.PromptID != "") {
		return "", fmt.Errorf("%w: give either system_prompt or prompt_id", fault.ErrValidation)
	}
	template := promptText(request.SystemPrompt)
	if !inline {
		var err error
		if template, err = e.prompts.Load(ctx, request.TenantID, request.PromptID); err != nil {
			return "", err
		}
	}
	return template.Render(request.Variables)
}

func (e *Engine) issue(row *session.Session, agentDispatched bool) (*livekit.IssuedToken, error) {
	token, err := e.lk.Tokens.Issue(livekit.IssueTokenParams{
		SessionID: row.ID, UserID: row.UserID, ParticipantName: row.ParticipantName, Channel: string(row.Channel),
		Model: row.Voice.Model, Voice: row.Voice.Voice, SkipAgentDispatch: agentDispatched, Now: e.now(),
	})
	if err != nil {
		return nil, unavailable("issue LiveKit token", err)
	}
	return &token, nil
}

func validateOwner(request SessionRequest) error {
	return errors.Join(session.ValidateExternalID("tenant_id", request.TenantID), session.ValidateExternalID("user_id", request.UserID))
}

func isActiveSession(err error) bool {
	var active *postgres.ActiveSessionError
	return errors.As(err, &active)
}

func isAny(err error, targets ...error) bool {
	for _, target := range targets {
		if errors.Is(err, target) {
			return true
		}
	}
	return false
}

// orUnavailable keeps a refusal and wraps everything else as an outage.
func orUnavailable(what string, err error) error {
	if isRefusal(err) {
		return err
	}
	return unavailable(what, err)
}
