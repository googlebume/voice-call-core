package livekit

import (
	"errors"
	"testing"

	"github.com/todo/sales-trainer/libs/ddd"
)

func TestAgentDispatchMetadataRoundTrip(t *testing.T) {
	in := AgentDispatchMetadata{
		SessionID: "8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f",
		Model:     "gpt-realtime-2",
		Voice:     "marin",
	}
	encoded, err := in.Encode()
	if err != nil {
		t.Fatalf("Encode() error = %v", err)
	}
	if len(encoded) > maxAgentDispatchMetadataBytes {
		t.Fatalf("Encode() length = %d, want <= %d", len(encoded), maxAgentDispatchMetadataBytes)
	}
	got, err := DecodeAgentDispatchMetadata(encoded)
	if err != nil {
		t.Fatalf("DecodeAgentDispatchMetadata() error = %v", err)
	}
	if got != in {
		t.Fatalf("DecodeAgentDispatchMetadata() = %+v, want %+v", got, in)
	}
}

func TestAgentDispatchMetadataEncodeFitsLimit(t *testing.T) {
	in := AgentDispatchMetadata{
		SessionID: "8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f",
		Model:     "gpt-realtime-2",
		Voice:     "marin",
	}
	encoded, err := in.Encode()
	if err != nil {
		t.Fatalf("Encode() error = %v", err)
	}
	if len(encoded) > 512 {
		t.Fatalf("Encode() length = %d, want <= 512", len(encoded))
	}
}

func TestAgentDispatchMetadataRejectsInvalidVoice(t *testing.T) {
	in := AgentDispatchMetadata{
		SessionID: "8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f",
		Model:     "gpt-realtime-2",
		Voice:     "not-a-voice",
	}
	_, err := in.Encode()
	if err == nil {
		t.Fatal("Encode() error = nil, want validation error")
	}
	if !errors.Is(err, ddd.ErrValidation) {
		t.Fatalf("Encode() error = %v, want errors.Is(..., ddd.ErrValidation)", err)
	}
}

func TestDecodeAgentDispatchMetadataRejectsBrokenJSON(t *testing.T) {
	_, err := DecodeAgentDispatchMetadata("{not-json")
	if err == nil {
		t.Fatal("DecodeAgentDispatchMetadata() error = nil, want error")
	}
}
