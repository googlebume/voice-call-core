package livekit

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/livekit/protocol/auth"
	lkproto "github.com/livekit/protocol/livekit"
)

// The agent is dispatched in two ways.
//
// A first join carries RoomConfiguration.Agents in the token, and LiveKit starts the job when it
// CREATES the room. For a room that already exists that part of the token does nothing.
//
// A person who comes back to an interrupted talk usually lands in such a room: the agent has left,
// but the room lives on for LIVEKIT_ROOM_EMPTY_TIMEOUT. So a return dispatches the agent
// explicitly, with this client, and its token has no Agents (IssueTokenParams.SkipAgentDispatch).
// Phone calls are always dispatched explicitly.
var ErrDispatchUnavailable = errors.New("livekit agent dispatch unavailable")

type DispatchInput struct {
	Room      string
	SessionID string
	Model     string
	Voice     string
}

type AgentDispatcher interface {
	// Dispatch brings the agent into the room whether or not the room already exists.
	Dispatch(ctx context.Context, in DispatchInput) error
}

type NoopAgentDispatcher struct{}

func NewNoopAgentDispatcher() NoopAgentDispatcher {
	return NoopAgentDispatcher{}
}

func (NoopAgentDispatcher) Dispatch(context.Context, DispatchInput) error {
	return ErrDispatchUnavailable
}

var _ AgentDispatcher = NoopAgentDispatcher{}

type LiveKitAgentDispatcher struct {
	baseURL   string
	agentName string
	apiKey    string
	apiSecret string
	tokenTTL  time.Duration
	transport *http.Client
}

func NewAgentDispatcher(cfg Config) (*LiveKitAgentDispatcher, error) {
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("new livekit agent dispatcher: %w", err)
	}

	return &LiveKitAgentDispatcher{
		baseURL:   strings.TrimSuffix(cfg.EgressAPIURL, "/"),
		agentName: cfg.AgentName,
		apiKey:    cfg.APIKey,
		apiSecret: cfg.APISecret,
		tokenTTL:  cfg.EgressTokenTTL,
		transport: &http.Client{Timeout: cfg.EgressRequestTimeout},
	}, nil
}

func (d *LiveKitAgentDispatcher) Dispatch(ctx context.Context, in DispatchInput) error {
	metadata, err := (AgentDispatchMetadata{
		SessionID: in.SessionID,
		Model:     in.Model,
		Voice:     in.Voice,
	}).Encode()
	if err != nil {
		return fmt.Errorf("encode dispatch metadata: %w", err)
	}

	// A RoomAdmin grant is bound to a room name; without it LiveKit answers "permissions denied".
	client := lkproto.NewAgentDispatchServiceProtobufClient(d.baseURL, &dispatchAuthInjector{
		inner:     d.transport,
		apiKey:    d.apiKey,
		apiSecret: d.apiSecret,
		ttl:       d.tokenTTL,
		room:      in.Room,
	})

	if _, err := client.CreateDispatch(ctx, &lkproto.CreateAgentDispatchRequest{
		AgentName: d.agentName,
		Room:      in.Room,
		Metadata:  metadata,
	}); err != nil {
		return fmt.Errorf("%w: %v", ErrDispatchUnavailable, err)
	}
	return nil
}

var _ AgentDispatcher = (*LiveKitAgentDispatcher)(nil)

type dispatchAuthInjector struct {
	inner     *http.Client
	apiKey    string
	apiSecret string
	ttl       time.Duration
	room      string
}

func (a *dispatchAuthInjector) Do(req *http.Request) (*http.Response, error) {
	token, err := auth.NewAccessToken(a.apiKey, a.apiSecret).
		SetValidFor(a.ttl).
		SetVideoGrant(&auth.VideoGrant{RoomAdmin: true, RoomCreate: true, Room: a.room}).
		ToJWT()
	if err != nil {
		return nil, fmt.Errorf("mint dispatch token: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	return a.inner.Do(req)
}
