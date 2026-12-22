package aimodel

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/googlebume/voice-call-core/server/fault"
)

const ModelIDMax = 128

var modelIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:@/-]+$`)

// ValidateModelID trims the id and accepts 1..ModelIDMax characters of [A-Za-z0-9._:@/-].
func ValidateModelID(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", fmt.Errorf("%w: model id must not be empty", fault.ErrValidation)
	}
	if len(trimmed) > ModelIDMax {
		return "", fmt.Errorf("%w: model id must be at most %d characters", fault.ErrValidation, ModelIDMax)
	}
	if !modelIDPattern.MatchString(trimmed) {
		return "", fmt.Errorf("%w: model id %q has unsupported characters", fault.ErrValidation, value)
	}
	return trimmed, nil
}

// IsGPTLiveModel reports an OpenAI full-duplex GPT-Live model, which needs a voice_backend model.
func IsGPTLiveModel(modelID string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(modelID)), "gpt-live")
}
