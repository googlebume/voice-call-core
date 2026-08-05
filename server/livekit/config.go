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
	URL                 string
	APIKey              string
	APISecret           string
	AgentName           string
	TokenTTL            time.Duration
	RoomEmptyTimeout    time.Duration
	RoomMaxParticipants uint32
}

func Load() (Config, error) {
	maxParticipants := config.GetInt("LIVEKIT_ROOM_MAX_PARTICIPANTS", 2)
	if maxParticipants < 0 {
		maxParticipants = 0
	}

	cfg := Config{
		URL:                 config.GetEnv("LIVEKIT_URL", ""),
		APIKey:              config.GetEnv("LIVEKIT_API_KEY", ""),
		APISecret:           config.GetEnv("LIVEKIT_API_SECRET", ""),
		AgentName:           config.GetEnv("LIVEKIT_AGENT_NAME", "sales-trainer-client"),
		TokenTTL:            config.GetDuration("LIVEKIT_TOKEN_TTL", 30*time.Minute),
		RoomEmptyTimeout:    config.GetDuration("LIVEKIT_ROOM_EMPTY_TIMEOUT", 60*time.Second),
		RoomMaxParticipants: uint32(maxParticipants),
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
	if c.RoomMaxParticipants < 2 || c.RoomMaxParticipants > 10 {
		return fmt.Errorf("%w: LIVEKIT_ROOM_MAX_PARTICIPANTS must be between 2 and 10", ddd.ErrValidation)
	}

	return nil
}
