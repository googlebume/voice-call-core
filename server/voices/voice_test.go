package realtimevoice

import (
	"errors"
	"testing"

	"github.com/todo/sales-trainer/libs/ddd"
)

func TestParseAcceptsEverySupportedVoice(t *testing.T) {
	t.Parallel()

	for _, voice := range All() {
		parsed, err := Parse(voice.String())
		if err != nil {
			t.Fatalf("Parse(%q): %v", voice, err)
		}
		if parsed != voice {
			t.Fatalf("Parse(%q) = %q", voice, parsed)
		}
	}
}

func TestParseTrimsSpace(t *testing.T) {
	t.Parallel()

	parsed, err := Parse("  marin  ")
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if parsed != Marin {
		t.Fatalf("parsed = %q", parsed)
	}
}

func TestParseRejectsUnknownVoice(t *testing.T) {
	t.Parallel()

	for _, value := range []string{"", "nova", "MARIN", "marin2"} {
		if _, err := Parse(value); !errors.Is(err, ddd.ErrValidation) {
			t.Fatalf("Parse(%q) err = %v, want validation error", value, err)
		}
	}
}

func TestAllReturnsCopy(t *testing.T) {
	t.Parallel()

	first := All()
	first[0] = "mutated"
	if All()[0] != Alloy {
		t.Fatal("All() must not expose the package slice")
	}
}

func TestDefaultIsSupported(t *testing.T) {
	t.Parallel()

	if !IsValid(Default.String()) {
		t.Fatalf("default voice %q is not in the roster", Default)
	}
}
