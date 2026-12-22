package livekit

import (
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/internal/env"
)

type Config struct {
	URL              string
	APIKey           string
	APISecret        string
	AgentName        string
	TokenTTL         time.Duration
	RoomEmptyTimeout time.Duration
	// RoomDepartureTimeout is how long a room outlives the person leaving it. LiveKit's own default
	// (20s) deletes the room during a page reload. It must stay above the worker's absence window,
	// which is what decides that a person is gone for good.
	RoomDepartureTimeout time.Duration
	// RoomMaxParticipants must fit the person, the voice agent and the egress recorder.
	RoomMaxParticipants  uint32
	EgressEnabled        bool
	EgressAPIURL         string
	EgressRequestTimeout time.Duration
	EgressTokenTTL       time.Duration
	WebhookEnabled       bool
}

func Load() (Config, error) {
	maxParticipants := env.Int("LIVEKIT_ROOM_MAX_PARTICIPANTS", 3)
	if maxParticipants < 0 {
		maxParticipants = 0
	}

	cfg := Config{
		URL:                  env.String("LIVEKIT_URL", ""),
		APIKey:               env.String("LIVEKIT_API_KEY", ""),
		APISecret:            env.String("LIVEKIT_API_SECRET", ""),
		AgentName:            env.String("LIVEKIT_AGENT_NAME", "voice-agent"),
		TokenTTL:             env.Duration("LIVEKIT_TOKEN_TTL", 30*time.Minute),
		RoomEmptyTimeout:     env.Duration("LIVEKIT_ROOM_EMPTY_TIMEOUT", 60*time.Second),
		RoomDepartureTimeout: env.Duration("LIVEKIT_ROOM_DEPARTURE_TIMEOUT", 60*time.Second),
		RoomMaxParticipants:  uint32(maxParticipants),
		EgressEnabled:        env.Bool("LIVEKIT_EGRESS_ENABLED", false),
		EgressAPIURL:         env.String("LIVEKIT_EGRESS_API_URL", ""),
		EgressRequestTimeout: env.Duration("LIVEKIT_EGRESS_REQUEST_TIMEOUT", 10*time.Second),
		EgressTokenTTL:       env.Duration("LIVEKIT_EGRESS_TOKEN_TTL", 10*time.Minute),
		WebhookEnabled:       env.Bool("LIVEKIT_WEBHOOK_ENABLED", false),
	}

	if cfg.EgressAPIURL == "" {
		cfg.EgressAPIURL = httpFromWebSocketURL(cfg.URL)
	}

	if err := cfg.Validate(); err != nil {
		return Config{}, fmt.Errorf("validate livekit config: %w", err)
	}

	return cfg, nil
}

func (c Config) Validate() error {
	if strings.TrimSpace(c.URL) == "" {
		return fmt.Errorf("%w: LIVEKIT_URL is required", fault.ErrValidation)
	}

	parsed, err := url.Parse(c.URL)
	if err != nil {
		return fmt.Errorf("%w: LIVEKIT_URL is invalid: %v", fault.ErrValidation, err)
	}
	if parsed.Scheme != "ws" && parsed.Scheme != "wss" {
		return fmt.Errorf("%w: LIVEKIT_URL must use ws:// or wss:// scheme", fault.ErrValidation)
	}

	if strings.TrimSpace(c.APIKey) == "" {
		return fmt.Errorf("%w: LIVEKIT_API_KEY is required", fault.ErrValidation)
	}
	if strings.TrimSpace(c.APISecret) == "" {
		return fmt.Errorf("%w: LIVEKIT_API_SECRET is required", fault.ErrValidation)
	}
	if len(c.APISecret) < 16 {
		return fmt.Errorf("%w: LIVEKIT_API_SECRET must be at least 16 characters", fault.ErrValidation)
	}
	if strings.TrimSpace(c.AgentName) == "" {
		return fmt.Errorf("%w: LIVEKIT_AGENT_NAME is required", fault.ErrValidation)
	}
	if c.TokenTTL < time.Minute || c.TokenTTL > 6*time.Hour {
		return fmt.Errorf("%w: LIVEKIT_TOKEN_TTL must be between 1m and 6h", fault.ErrValidation)
	}
	if c.RoomMaxParticipants < 3 || c.RoomMaxParticipants > 10 {
		return fmt.Errorf("%w: LIVEKIT_ROOM_MAX_PARTICIPANTS must be between 3 and 10", fault.ErrValidation)
	}
	if c.RoomDepartureTimeout < 30*time.Second || c.RoomDepartureTimeout > 5*time.Minute {
		return fmt.Errorf("%w: LIVEKIT_ROOM_DEPARTURE_TIMEOUT must be between 30s and 5m", fault.ErrValidation)
	}

	if c.EgressEnabled {
		egressURL, err := url.Parse(c.EgressAPIURL)
		if err != nil {
			return fmt.Errorf("%w: LIVEKIT_EGRESS_API_URL is invalid: %v", fault.ErrValidation, err)
		}
		if egressURL.Scheme != "http" && egressURL.Scheme != "https" {
			return fmt.Errorf("%w: LIVEKIT_EGRESS_API_URL must use http:// or https:// scheme", fault.ErrValidation)
		}
		if c.EgressRequestTimeout < time.Second || c.EgressRequestTimeout > time.Minute {
			return fmt.Errorf("%w: LIVEKIT_EGRESS_REQUEST_TIMEOUT must be between 1s and 1m", fault.ErrValidation)
		}
		if c.EgressTokenTTL < time.Minute || c.EgressTokenTTL > time.Hour {
			return fmt.Errorf("%w: LIVEKIT_EGRESS_TOKEN_TTL must be between 1m and 1h", fault.ErrValidation)
		}
	}

	return nil
}

func httpFromWebSocketURL(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	switch parsed.Scheme {
	case "ws":
		parsed.Scheme = "http"
	case "wss":
		parsed.Scheme = "https"
	default:
		return ""
	}
	return strings.TrimSuffix(parsed.String(), "/")
}
