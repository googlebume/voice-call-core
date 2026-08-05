package livekit

import (
	"encoding/json"
	"fmt"
	"slices"

	"github.com/google/uuid"
	"github.com/todo/sales-trainer/libs/ddd"
)

const maxAgentDispatchMetadataBytes = 512

var realtimeVoices = [...]string{
	"alloy",
	"ash",
	"ballad",
	"coral",
	"echo",
	"sage",
	"shimmer",
	"verse",
	"marin",
	"cedar",
}

type AgentDispatchMetadata struct {
	SessionID string `json:"session_id"`
	Model     string `json:"model"`
	Voice     string `json:"voice"`
}

func (m AgentDispatchMetadata) Validate() error {
	if _, err := uuid.Parse(m.SessionID); err != nil {
		return fmt.Errorf("%w: session_id must be a uuid", ddd.ErrValidation)
	}
	if m.Model == "" {
		return fmt.Errorf("%w: model is required", ddd.ErrValidation)
	}
	if m.Voice == "" {
		return fmt.Errorf("%w: voice is required", ddd.ErrValidation)
	}
	if !slices.Contains(realtimeVoices[:], m.Voice) {
		return fmt.Errorf("%w: voice %q is not supported", ddd.ErrValidation, m.Voice)
	}
	return nil
}

func (m AgentDispatchMetadata) Encode() (string, error) {
	if err := m.Validate(); err != nil {
		return "", err
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return "", fmt.Errorf("encode agent dispatch metadata: %w", err)
	}
	if len(raw) > maxAgentDispatchMetadataBytes {
		return "", fmt.Errorf("%w: agent dispatch metadata exceeds %d bytes", ddd.ErrValidation, maxAgentDispatchMetadataBytes)
	}
	return string(raw), nil
}

func DecodeAgentDispatchMetadata(raw string) (AgentDispatchMetadata, error) {
	var m AgentDispatchMetadata
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		return AgentDispatchMetadata{}, fmt.Errorf("decode agent dispatch metadata: %w", err)
	}
	if err := m.Validate(); err != nil {
		return AgentDispatchMetadata{}, err
	}
	return m, nil
}
