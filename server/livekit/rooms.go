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

var (
	ErrRoomServiceUnavailable = errors.New("livekit room service unavailable")
	ErrRoomNotFound           = errors.New("livekit room not found")
)

type RoomService struct {
	baseURL   string
	apiKey    string
	apiSecret string
	tokenTTL  time.Duration
	transport *http.Client
}

func NewRoomService(cfg Config) (*RoomService, error) {
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("new livekit room service: %w", err)
	}
	baseURL := strings.TrimSuffix(cfg.EgressAPIURL, "/")
	if baseURL == "" {
		baseURL = httpFromWebSocketURL(cfg.URL)
	}
	if baseURL == "" {
		return nil, fmt.Errorf("new livekit room service: %w: no http url", ErrRoomServiceUnavailable)
	}
	timeout := cfg.EgressRequestTimeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	ttl := cfg.EgressTokenTTL
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	return &RoomService{
		baseURL:   baseURL,
		apiKey:    cfg.APIKey,
		apiSecret: cfg.APISecret,
		tokenTTL:  ttl,
		transport: &http.Client{Timeout: timeout},
	}, nil
}

func (s *RoomService) ExistingRooms(ctx context.Context, names []string) (map[string]bool, error) {
	existing := make(map[string]bool, len(names))
	if len(names) == 0 {
		return existing, nil
	}
	client := s.client(&auth.VideoGrant{RoomList: true})
	response, err := client.ListRooms(ctx, &lkproto.ListRoomsRequest{Names: names})
	if err != nil {
		return nil, fmt.Errorf("list rooms: %w", errors.Join(ErrRoomServiceUnavailable, err))
	}
	for _, room := range response.GetRooms() {
		existing[room.GetName()] = true
	}
	return existing, nil
}

func (s *RoomService) DeleteRoom(ctx context.Context, name string) error {
	if strings.TrimSpace(name) == "" {
		return fmt.Errorf("delete room: %w", ErrRoomNotFound)
	}
	client := s.client(&auth.VideoGrant{RoomCreate: true, Room: name})
	if _, err := client.DeleteRoom(ctx, &lkproto.DeleteRoomRequest{Room: name}); err != nil {
		if isRoomNotFound(err) {
			return fmt.Errorf("delete room %s: %w", name, ErrRoomNotFound)
		}
		return fmt.Errorf("delete room %s: %w", name, errors.Join(ErrRoomServiceUnavailable, err))
	}
	return nil
}

// RoomHasAgent reports whether an agent participant is in the room; a missing room is ErrRoomNotFound.
func (s *RoomService) RoomHasAgent(ctx context.Context, name string) (bool, error) {
	if strings.TrimSpace(name) == "" {
		return false, fmt.Errorf("list participants: %w", ErrRoomNotFound)
	}
	client := s.client(&auth.VideoGrant{RoomAdmin: true, Room: name})
	response, err := client.ListParticipants(ctx, &lkproto.ListParticipantsRequest{Room: name})
	if err != nil {
		if isRoomNotFound(err) {
			return false, fmt.Errorf("list participants %s: %w", name, ErrRoomNotFound)
		}
		return false, fmt.Errorf("list participants %s: %w", name, errors.Join(ErrRoomServiceUnavailable, err))
	}
	for _, participant := range response.GetParticipants() {
		if IsAgentParticipant(participant) {
			return true, nil
		}
	}
	return false, nil
}

func IsAgentParticipant(participant *lkproto.ParticipantInfo) bool {
	return participant != nil && participant.GetKind() == lkproto.ParticipantInfo_AGENT
}

func (s *RoomService) client(grant *auth.VideoGrant) lkproto.RoomService {
	return lkproto.NewRoomServiceProtobufClient(s.baseURL, &roomAuthInjector{
		inner:     s.transport,
		apiKey:    s.apiKey,
		apiSecret: s.apiSecret,
		ttl:       s.tokenTTL,
		grant:     grant,
	})
}

type roomAuthInjector struct {
	inner     *http.Client
	apiKey    string
	apiSecret string
	ttl       time.Duration
	grant     *auth.VideoGrant
}

func (a *roomAuthInjector) Do(req *http.Request) (*http.Response, error) {
	token, err := auth.NewAccessToken(a.apiKey, a.apiSecret).
		SetValidFor(a.ttl).
		SetVideoGrant(a.grant).
		ToJWT()
	if err != nil {
		return nil, fmt.Errorf("mint room service token: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	return a.inner.Do(req)
}

func isRoomNotFound(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "not_found") ||
		strings.Contains(message, "room not found") ||
		strings.Contains(message, "requested room does not exist")
}
