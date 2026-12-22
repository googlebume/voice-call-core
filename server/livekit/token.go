package livekit

import (
	"fmt"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/livekit/protocol/auth"
	lkproto "github.com/livekit/protocol/livekit"
)

type Issuer struct {
	cfg Config
}

func NewIssuer(cfg Config) (*Issuer, error) {
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("new livekit issuer: %w", err)
	}
	return &Issuer{cfg: cfg}, nil
}

type IssueTokenParams struct {
	SessionID       uuid.UUID
	UserID          string
	ParticipantName string
	Channel         string
	Model           string
	Voice           string
	// SkipAgentDispatch leaves the Agents block out: on a return the agent is dispatched explicitly,
	// and a second, implicit dispatch would bring two agents into the room.
	SkipAgentDispatch bool
	Now               time.Time
}

type IssuedToken struct {
	Token     string
	URL       string
	Room      string
	Identity  string
	ExpiresAt time.Time
}

func (i *Issuer) Issue(params IssueTokenParams) (IssuedToken, error) {
	if params.SessionID == uuid.Nil {
		return IssuedToken{}, fmt.Errorf("%w: session_id is required", fault.ErrValidation)
	}
	if params.UserID == "" {
		return IssuedToken{}, fmt.Errorf("%w: user_id is required", fault.ErrValidation)
	}
	if params.Channel == "" {
		return IssuedToken{}, fmt.Errorf("%w: channel is required", fault.ErrValidation)
	}
	if params.Now.IsZero() {
		return IssuedToken{}, fmt.Errorf("%w: now is required", fault.ErrValidation)
	}

	name := truncateRunes(params.ParticipantName, 64)
	room := RoomName(params.Channel, params.SessionID)
	identity := ParticipantIdentity(params.UserID, params.SessionID)

	metadata, err := (AgentDispatchMetadata{
		SessionID: params.SessionID.String(),
		Model:     params.Model,
		Voice:     params.Voice,
	}).Encode()
	if err != nil {
		return IssuedToken{}, fmt.Errorf("issue livekit token: %w", err)
	}

	canPublish := true
	canSubscribe := true
	canPublishData := true
	grant := &auth.VideoGrant{
		RoomJoin:       true,
		Room:           room,
		CanPublish:     &canPublish,
		CanSubscribe:   &canSubscribe,
		CanPublishData: &canPublishData,
	}

	roomConfig := &lkproto.RoomConfiguration{
		EmptyTimeout:     uint32(i.cfg.RoomEmptyTimeout.Seconds()),
		DepartureTimeout: uint32(i.cfg.RoomDepartureTimeout.Seconds()),
		MaxParticipants:  i.cfg.RoomMaxParticipants,
	}
	if !params.SkipAgentDispatch {
		roomConfig.Agents = []*lkproto.RoomAgentDispatch{
			{AgentName: i.cfg.AgentName, Metadata: metadata},
		}
	}

	at := auth.NewAccessToken(i.cfg.APIKey, i.cfg.APISecret).
		SetIdentity(identity).
		SetName(name).
		SetValidFor(i.cfg.TokenTTL).
		SetVideoGrant(grant).
		SetRoomConfig(roomConfig)

	token, err := at.ToJWT()
	if err != nil {
		return IssuedToken{}, fmt.Errorf("issue livekit token: %w", err)
	}

	return IssuedToken{
		Token:     token,
		URL:       i.cfg.URL,
		Room:      room,
		Identity:  identity,
		ExpiresAt: params.Now.Add(i.cfg.TokenTTL),
	}, nil
}

func truncateRunes(value string, max int) string {
	if utf8.RuneCountInString(value) <= max {
		return value
	}
	runes := []rune(value)
	return string(runes[:max])
}
