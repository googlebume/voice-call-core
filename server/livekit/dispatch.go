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

// Агент диспатчиться двома різними шляхами, і плутати їх не можна.
//
// Звичайний старт: у токені лежить RoomConfiguration з Agents, і LiveKit піднімає джоб, коли
// СТВОРЮЄ кімнату під перший join. Ключове слово - створює: для кімнати, яка вже існує, цей
// блок токена не робить нічого.
//
// Саме сюди потрапляє повернення до перерваної розмови. Менеджер вийшов, агент завершив джоб,
// але кімната живе ще LIVEKIT_ROOM_EMPTY_TIMEOUT (60 с). Повернувшись у це вікно, браузер
// заходить у стару кімнату - і жодного агента там не з'являється: людина бачить порожній
// екран дзвінка, де ніхто не говорить. Тому повернення диспатчить агента явно, цим клієнтом.
var ErrDispatchUnavailable = errors.New("livekit agent dispatch unavailable")

type DispatchInput struct {
	Room      string
	SessionID string
	Model     string
	Voice     string
}

type AgentDispatcher interface {
	// Dispatch піднімає агента в кімнаті незалежно від того, існує вона вже чи ні.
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

	// Грант RoomAdmin у LiveKit іменний: без назви кімнати виклик відхиляється як
	// "permissions denied", тому токен мінтиться під конкретну кімнату на кожен диспатч.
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
	// Диспатч агента - адмінська операція над кімнатою, тому грант саме RoomAdmin, а не
	// RoomRecord, яким ходить егрес.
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
