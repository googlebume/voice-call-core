package aimodel

import (
	"errors"
	"testing"

	"github.com/googlebume/voice-call-core/server/fault"
)

func TestParseProvider(t *testing.T) {
	for _, value := range []string{"openai", " gemini ", "my-own_1"} {
		if _, err := ParseProvider(value); err != nil {
			t.Errorf("ParseProvider(%q): %v", value, err)
		}
	}
	for _, value := range []string{"", "OpenAI", "1x", "a b", "a/b"} {
		if _, err := ParseProvider(value); !errors.Is(err, fault.ErrValidation) {
			t.Errorf("ParseProvider(%q) = %v, want validation error", value, err)
		}
	}
	if !IsBuiltinProvider("openai") || IsBuiltinProvider("my-own_1") {
		t.Error("built-in provider check is wrong")
	}
}
