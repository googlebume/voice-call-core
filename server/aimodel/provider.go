package aimodel

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/googlebume/voice-call-core/server/fault"
)

// Provider names who runs the realtime model. OpenAI and Gemini are built in; any other id is a
// custom provider, registered in the agent worker under the same name.
type Provider string

const (
	ProviderOpenAI Provider = "openai"
	ProviderGemini Provider = "gemini"
)

var providers = []Provider{ProviderOpenAI, ProviderGemini}

var providerPattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)

// Providers returns the built-in providers.
func Providers() []Provider {
	return slices.Clone(providers)
}

func IsBuiltinProvider(value string) bool {
	return slices.Contains(providers, Provider(strings.TrimSpace(value)))
}

func ParseProvider(value string) (Provider, error) {
	trimmed := strings.TrimSpace(value)
	if !providerPattern.MatchString(trimmed) {
		return "", fmt.Errorf("%w: %q is not a valid AI provider id", fault.ErrValidation, value)
	}
	return Provider(trimmed), nil
}

func (p Provider) String() string {
	return string(p)
}
