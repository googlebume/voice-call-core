package aimodel

import (
	"errors"
	"strings"
	"testing"

	"github.com/googlebume/voice-call-core/server/fault"
)

func TestValidateModelIDAcceptsOrdinaryIdentifiers(t *testing.T) {
	t.Parallel()

	for _, value := range []string{"gpt-4o-mini", "gemini-2.5-flash", "models/gemini-2.5-flash-live", "o1@2024-12-17"} {
		got, err := ValidateModelID(value)
		if err != nil {
			t.Fatalf("ValidateModelID(%q): %v", value, err)
		}
		if got != value {
			t.Fatalf("ValidateModelID(%q) = %q", value, got)
		}
	}
}

func TestValidateModelIDTrimsSpace(t *testing.T) {
	t.Parallel()

	got, err := ValidateModelID("  gpt-4o-mini  ")
	if err != nil {
		t.Fatalf("ValidateModelID: %v", err)
	}
	if got != "gpt-4o-mini" {
		t.Fatalf("got = %q", got)
	}
}

func TestValidateModelIDRejectsEmpty(t *testing.T) {
	t.Parallel()

	for _, value := range []string{"", "   "} {
		if _, err := ValidateModelID(value); !errors.Is(err, fault.ErrValidation) {
			t.Fatalf("ValidateModelID(%q) err = %v, want validation error", value, err)
		}
	}
}

func TestValidateModelIDRejectsTooLong(t *testing.T) {
	t.Parallel()

	tooLong := strings.Repeat("a", ModelIDMax+1)
	if _, err := ValidateModelID(tooLong); !errors.Is(err, fault.ErrValidation) {
		t.Fatalf("ValidateModelID(len=%d) err = %v, want validation error", len(tooLong), err)
	}
}

func TestValidateModelIDRejectsUnsupportedCharacters(t *testing.T) {
	t.Parallel()

	for _, value := range []string{"gpt 4o", "gpt<script>", "gpt;drop"} {
		if _, err := ValidateModelID(value); !errors.Is(err, fault.ErrValidation) {
			t.Fatalf("ValidateModelID(%q) err = %v, want validation error", value, err)
		}
	}
}

func TestValidateModelIDAcceptsExactlyMaxLength(t *testing.T) {
	t.Parallel()

	exact := strings.Repeat("a", ModelIDMax)
	if _, err := ValidateModelID(exact); err != nil {
		t.Fatalf("ValidateModelID(len=%d): %v", len(exact), err)
	}
}

func TestIsGPTLiveModel(t *testing.T) {
	t.Parallel()

	tests := map[string]bool{
		"gpt-live-1":       true,
		" GPT-Live-1 ":     true,
		"gpt-realtime-2.1": false,
		"gpt-5.6-luna":     false,
		"":                 false,
	}
	for id, want := range tests {
		if got := IsGPTLiveModel(id); got != want {
			t.Fatalf("IsGPTLiveModel(%q) = %v, want %v", id, got, want)
		}
	}
}
