package aimodel

import (
	"fmt"
	"slices"
	"strings"

	"github.com/todo/sales-trainer/libs/ddd"
)

type Provider string

const (
	ProviderOpenAI Provider = "openai"
	ProviderGemini Provider = "gemini"
)

var providers = []Provider{ProviderOpenAI, ProviderGemini}

func Providers() []Provider {
	return slices.Clone(providers)
}

func IsValidProvider(value string) bool {
	return slices.Contains(providers, Provider(strings.TrimSpace(value)))
}

func ParseProvider(value string) (Provider, error) {
	trimmed := strings.TrimSpace(value)
	if !IsValidProvider(trimmed) {
		return "", fmt.Errorf("%w: %q is not a supported AI provider", ddd.ErrValidation, value)
	}
	return Provider(trimmed), nil
}

func (p Provider) String() string {
	return string(p)
}
