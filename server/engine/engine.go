// Package engine runs voice sessions: it creates them, lets people in, feeds the agent worker,
// counts minutes and tokens, dials phones, records, and ends whatever was left open.
//
// An Engine is safe for concurrent use, and several processes may share one database.
package engine

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/internal/safego"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/pricing"
	"github.com/googlebume/voice-call-core/server/prompt"
	"github.com/googlebume/voice-call-core/server/secretbox"
	"github.com/googlebume/voice-call-core/server/session"
)

// Rooms is the part of LiveKit's room service the engine needs.
type Rooms interface {
	ExistingRooms(ctx context.Context, names []string) (map[string]bool, error)
	DeleteRoom(ctx context.Context, name string) error
	RoomHasAgent(ctx context.Context, name string) (bool, error)
}

type Tokens interface {
	Issue(params livekit.IssueTokenParams) (livekit.IssuedToken, error)
}

// LiveKit holds the clients. NewLiveKit builds them from a config; tests pass their own.
type LiveKit struct {
	Tokens Tokens
	Agents livekit.AgentDispatcher
	Rooms  Rooms
	SIP    livekit.SIPClient
	Egress livekit.EgressClient
}

func NewLiveKit(cfg livekit.Config) (LiveKit, error) {
	tokens, err := livekit.NewIssuer(cfg)
	if err != nil {
		return LiveKit{}, err
	}
	agents, err := livekit.NewAgentDispatcher(cfg)
	if err != nil {
		return LiveKit{}, err
	}
	rooms, err := livekit.NewRoomService(cfg)
	if err != nil {
		return LiveKit{}, err
	}
	clients := LiveKit{Tokens: tokens, Agents: agents, Rooms: rooms, SIP: livekit.NewSIPClient(cfg), Egress: livekit.NewNoopEgressClient()}
	if cfg.EgressEnabled {
		if clients.Egress, err = livekit.NewEgressClient(cfg); err != nil {
			return LiveKit{}, err
		}
	}
	return clients, nil
}

// Settings; a zero value means the default next to it.
type Settings struct {
	AgentName     string        // names the SIP trunk in LiveKit
	SessionMax    time.Duration // 12m: the limit of a session that asks for none
	OrphanTTL     time.Duration // 5m: a session no agent has started is closed after this
	MaxResumes    int           // 5
	AbsenceGrace  time.Duration // 25s: how long the agent waits for a person who dropped off
	LostPause     time.Duration // 30m: when to check that a paused session still has a room
	MaxConcurrent int           // 22 browser sessions per tenant without limits of its own
	MaxWaiting    int           // 200 people in a tenant's queue
	TicketTTL     time.Duration // 90s without a poll and the place is lost
	PollAfter     time.Duration // 3s
	// AllowParallelSessions lets one user hold several live sessions.
	AllowParallelSessions bool
	KnowledgeMaxCalls     int // 4 lookups per session
	Voice                 session.VoiceDefaults

	RecordByDefault bool
	Recording       livekit.S3Target
	RecordingPrefix string // "voice-recordings"

	SecretKey      *secretbox.Key // seals SIP passwords; without it a trunk cannot be saved
	AllowedNumbers []string       // when set, only these numbers may be dialed
	AgentWait      time.Duration  // 20s for the agent to get ready before the phone rings
	AgentGoneGrace time.Duration  // 20s a live phone call may stay without its agent
	CallsTick      time.Duration  // 15s
}

func (s Settings) withDefaults() Settings {
	duration := func(value *time.Duration, fallback time.Duration) {
		if *value <= 0 {
			*value = fallback
		}
	}
	number := func(value *int, fallback int) {
		if *value <= 0 {
			*value = fallback
		}
	}
	duration(&s.SessionMax, 12*time.Minute)
	duration(&s.OrphanTTL, 5*time.Minute)
	duration(&s.AbsenceGrace, 25*time.Second)
	duration(&s.LostPause, 30*time.Minute)
	duration(&s.TicketTTL, 90*time.Second)
	duration(&s.PollAfter, 3*time.Second)
	duration(&s.AgentWait, 20*time.Second)
	duration(&s.AgentGoneGrace, 20*time.Second)
	duration(&s.CallsTick, 15*time.Second)
	number(&s.MaxResumes, 5)
	number(&s.MaxConcurrent, 22)
	number(&s.MaxWaiting, 200)
	number(&s.KnowledgeMaxCalls, 4)
	if s.AgentName == "" {
		s.AgentName = "voice-agent"
	}
	if s.RecordingPrefix == "" {
		s.RecordingPrefix = "voice-recordings"
	}
	s.Voice = withVoiceDefaults(s.Voice)
	return s
}

func withVoiceDefaults(v session.VoiceDefaults) session.VoiceDefaults {
	fill := func(values map[aimodel.Provider]string, defaults map[aimodel.Provider]string) map[aimodel.Provider]string {
		result := map[aimodel.Provider]string{}
		for provider, value := range defaults {
			result[provider] = value
		}
		for provider, value := range values {
			if value != "" {
				result[provider] = value
			}
		}
		return result
	}
	if v.Provider == "" {
		v.Provider = aimodel.ProviderOpenAI
	}
	v.Models = fill(v.Models, map[aimodel.Provider]string{aimodel.ProviderOpenAI: "gpt-realtime-2.1", aimodel.ProviderGemini: "gemini-3.8-live"})
	v.Voices = fill(v.Voices, map[aimodel.Provider]string{aimodel.ProviderOpenAI: "marin", aimodel.ProviderGemini: "Kore"})
	v.TranscribeModels = fill(v.TranscribeModels, map[aimodel.Provider]string{aimodel.ProviderOpenAI: "gpt-4o-mini-transcribe"})
	if v.BackendModel == "" {
		v.BackendModel, v.BackendEffort = "gpt-5-mini", "low"
	}
	return v
}

type Options struct {
	Store    *postgres.Store
	LiveKit  LiveKit
	Settings Settings
	// Prompts resolves prompt_id. Nil means the prompts stored in the database.
	Prompts prompt.Source
	// Knowledge answers the agent's lookups. Nil turns them off.
	Knowledge Knowledge
	// Policy says who may do what and how much. Nil means everything within the stored limits.
	Policy Policy
	// Inbound decides what to do with each incoming call. Nil: the session saved with the line.
	Inbound InboundRouter
	// Sink receives events. Nil means nobody listens, and none are stored.
	Sink   Sink
	Prices pricing.Book // nil: the built-in book
	Logger *slog.Logger
	Now    func() time.Time
}

type Engine struct {
	store     *postgres.Store
	lk        LiveKit
	set       Settings
	prompts   prompt.Source
	knowledge Knowledge
	policy    Policy
	inbound   InboundRouter
	sink      Sink
	prices    pricing.Book
	log       *slog.Logger
	now       func() time.Time

	work    sync.WaitGroup
	kick    chan struct{}
	absence absences
}

func New(o Options) (*Engine, error) {
	if o.Store == nil {
		return nil, errors.New("engine: a store is required")
	}
	if o.LiveKit.Tokens == nil || o.LiveKit.Agents == nil || o.LiveKit.Rooms == nil {
		return nil, errors.New("engine: LiveKit clients are required")
	}
	if o.LiveKit.SIP == nil {
		o.LiveKit.SIP = livekit.NoopSIPClient{}
	}
	if o.LiveKit.Egress == nil {
		o.LiveKit.Egress = livekit.NewNoopEgressClient()
	}
	if o.Prompts == nil {
		o.Prompts = o.Store
	}
	if o.Policy == nil {
		o.Policy = StoredPolicy{Store: o.Store}
	}
	if o.Prices == nil {
		book, err := pricing.Load()
		if err != nil {
			return nil, err
		}
		o.Prices = book
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	return &Engine{
		store: o.Store, lk: o.LiveKit, set: o.Settings.withDefaults(), prompts: o.Prompts, knowledge: o.Knowledge,
		policy: o.Policy, inbound: o.Inbound, sink: o.Sink, prices: o.Prices, log: o.Logger,
		now:  func() time.Time { return o.Now().UTC() },
		kick: make(chan struct{}, 1), absence: absences{since: map[string]time.Time{}},
	}, nil
}

func (e *Engine) Store() *postgres.Store { return e.store }

// background runs work that must outlive the request that caused it.
func (e *Engine) background(ctx context.Context, name string, timeout time.Duration, fn func(ctx context.Context)) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), timeout)
	e.work.Add(1)
	safego.Go(e.log, name, func() {
		defer e.work.Done()
		defer cancel()
		fn(ctx)
	})
}

// Wait returns when background work (dials, recordings) is done or ctx is.
func (e *Engine) Wait(ctx context.Context) error {
	done := make(chan struct{})
	go func() { e.work.Wait(); close(done) }()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (e *Engine) event(kind string, tenantID string, sessionID, callID *uuid.UUID, delay time.Duration) []postgres.Event {
	if e.sink == nil {
		return nil
	}
	now := e.now()
	return []postgres.Event{{
		ID: uuid.New(), Type: kind, TenantID: tenantID, SessionID: sessionID, CallID: callID,
		OccurredAt: now, NextAttemptAt: now.Add(delay),
	}}
}

// ofTenant hides other tenants' rows: they look missing, not forbidden.
func (e *Engine) ofTenant(ctx context.Context, tenantID string, id uuid.UUID) (*session.Session, error) {
	row, err := e.store.Session(ctx, id)
	if err != nil {
		return nil, err
	}
	if tenantID != "" && row.TenantID != tenantID {
		return nil, fault.ErrNotFound
	}
	return row, nil
}

func unavailable(what string, err error) error {
	return fmt.Errorf("%w: %s: %v", fault.ErrUnavailable, what, err)
}
