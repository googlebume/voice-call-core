package livekit

import (
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/todo/sales-trainer/libs/config"
	"github.com/todo/sales-trainer/libs/ddd"
)

type Config struct {
	URL              string
	APIKey           string
	APISecret        string
	AgentName        string
	TokenTTL         time.Duration
	RoomEmptyTimeout time.Duration
	// RoomDepartureTimeout is how long a room outlives the manager leaving it. A page reload takes
	// the browser out of the room for a couple of seconds, and LiveKit's own default (20s) used to
	// delete the room from under the agent before the learner was back - the reload then landed in
	// a room whose client had already hung up. It must stay above the worker's own absence window
	// (apps/agent-worker/src/main.ts, MANAGER_ABSENCE_GRACE_MS), which is what decides that a
	// manager is gone for good.
	RoomDepartureTimeout time.Duration
	// RoomMaxParticipants must fit the manager, the voice agent, and the egress recorder that joins
	// as kind=EGRESS when recording is on. A ceiling of 2 rejected that third join (or worse,
	// bounced the manager) the moment the session reported "started" and kicked off egress.
	RoomMaxParticipants  uint32
	EgressEnabled        bool
	EgressAPIURL         string
	EgressRequestTimeout time.Duration
	EgressTokenTTL       time.Duration
	WebhookEnabled       bool
}

func Load() (Config, error) {
	maxParticipants := config.GetInt("LIVEKIT_ROOM_MAX_PARTICIPANTS", 3)
	if maxParticipants < 0 {
		maxParticipants = 0
	}

	cfg := Config{
		URL:                  config.GetEnv("LIVEKIT_URL", ""),
		APIKey:               config.GetEnv("LIVEKIT_API_KEY", ""),
		APISecret:            config.GetEnv("LIVEKIT_API_SECRET", ""),
		AgentName:            config.GetEnv("LIVEKIT_AGENT_NAME", "sales-trainer-client"),
		TokenTTL:             config.GetDuration("LIVEKIT_TOKEN_TTL", 30*time.Minute),
		RoomEmptyTimeout:     config.GetDuration("LIVEKIT_ROOM_EMPTY_TIMEOUT", 60*time.Second),
		RoomDepartureTimeout: config.GetDuration("LIVEKIT_ROOM_DEPARTURE_TIMEOUT", 60*time.Second),
		RoomMaxParticipants:  uint32(maxParticipants),
		EgressEnabled:        config.GetBool("LIVEKIT_EGRESS_ENABLED", false),
		EgressAPIURL:         config.GetEnv("LIVEKIT_EGRESS_API_URL", ""),
		EgressRequestTimeout: config.GetDuration("LIVEKIT_EGRESS_REQUEST_TIMEOUT", 10*time.Second),
		EgressTokenTTL:       config.GetDuration("LIVEKIT_EGRESS_TOKEN_TTL", 10*time.Minute),
		WebhookEnabled:       config.GetBool("LIVEKIT_WEBHOOK_ENABLED", false),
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
		return fmt.Errorf("%w: LIVEKIT_URL is required", ddd.ErrValidation)
	}

	parsed, err := url.Parse(c.URL)
	if err != nil {
		return fmt.Errorf("%w: LIVEKIT_URL is invalid: %v", ddd.ErrValidation, err)
	}
	if parsed.Scheme != "ws" && parsed.Scheme != "wss" {
		return fmt.Errorf("%w: LIVEKIT_URL must use ws:// or wss:// scheme", ddd.ErrValidation)
	}

	if strings.TrimSpace(c.APIKey) == "" {
		return fmt.Errorf("%w: LIVEKIT_API_KEY is required", ddd.ErrValidation)
	}
	if strings.TrimSpace(c.APISecret) == "" {
		return fmt.Errorf("%w: LIVEKIT_API_SECRET is required", ddd.ErrValidation)
	}
	if len(c.APISecret) < 16 {
		return fmt.Errorf("%w: LIVEKIT_API_SECRET must be at least 16 characters", ddd.ErrValidation)
	}
	if strings.TrimSpace(c.AgentName) == "" {
		return fmt.Errorf("%w: LIVEKIT_AGENT_NAME is required", ddd.ErrValidation)
	}
	if c.TokenTTL < time.Minute || c.TokenTTL > 6*time.Hour {
		return fmt.Errorf("%w: LIVEKIT_TOKEN_TTL must be between 1m and 6h", ddd.ErrValidation)
	}
	if c.RoomMaxParticipants < 3 || c.RoomMaxParticipants > 10 {
		return fmt.Errorf("%w: LIVEKIT_ROOM_MAX_PARTICIPANTS must be between 3 and 10", ddd.ErrValidation)
	}
	if c.RoomDepartureTimeout < 30*time.Second || c.RoomDepartureTimeout > 5*time.Minute {
		return fmt.Errorf("%w: LIVEKIT_ROOM_DEPARTURE_TIMEOUT must be between 30s and 5m", ddd.ErrValidation)
	}

	if c.EgressEnabled {
		egressURL, err := url.Parse(c.EgressAPIURL)
		if err != nil {
			return fmt.Errorf("%w: LIVEKIT_EGRESS_API_URL is invalid: %v", ddd.ErrValidation, err)
		}
		if egressURL.Scheme != "http" && egressURL.Scheme != "https" {
			return fmt.Errorf("%w: LIVEKIT_EGRESS_API_URL must use http:// or https:// scheme", ddd.ErrValidation)
		}
		if c.EgressRequestTimeout < time.Second || c.EgressRequestTimeout > time.Minute {
			return fmt.Errorf("%w: LIVEKIT_EGRESS_REQUEST_TIMEOUT must be between 1s and 1m", ddd.ErrValidation)
		}
		if c.EgressTokenTTL < time.Minute || c.EgressTokenTTL > time.Hour {
			return fmt.Errorf("%w: LIVEKIT_EGRESS_TOKEN_TTL must be between 1m and 1h", ddd.ErrValidation)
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
