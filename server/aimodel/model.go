package aimodel

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/todo/sales-trainer/libs/ddd"
)

const ModelIDMax = 128

var modelIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:@/-]+$`)

// ValidateModelID - непорожній після TrimSpace, довжина <= ModelIDMax,
// лише [A-Za-z0-9._:@/-].
func ValidateModelID(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", fmt.Errorf("%w: model id must not be empty", ddd.ErrValidation)
	}
	if len(trimmed) > ModelIDMax {
		return "", fmt.Errorf("%w: model id must be at most %d characters", ddd.ErrValidation, ModelIDMax)
	}
	if !modelIDPattern.MatchString(trimmed) {
		return "", fmt.Errorf("%w: model id %q has unsupported characters", ddd.ErrValidation, value)
	}
	return trimmed, nil
}

// IsGPTLiveModel - OpenAI full-duplex голосова модель GPT-Live, якій потрібна модель voice_backend.
func IsGPTLiveModel(modelID string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(modelID)), "gpt-live")
}
