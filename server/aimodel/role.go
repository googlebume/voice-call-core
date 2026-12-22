package aimodel

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/googlebume/voice-call-core/server/fault"
)

// Role is what a model is used for. The core reports the roles below; a host may add its own
// (scoring, summaries) and price them with the same book.
type Role string

const (
	RoleVoice         Role = "voice"
	RoleTranscription Role = "transcription"
	// RoleVoiceBackend is the text model GPT-Live delegates reasoning and tool calls to.
	RoleVoiceBackend Role = "voice_backend"
)

var rolePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)

func ParseRole(value string) (Role, error) {
	trimmed := strings.TrimSpace(value)
	if !rolePattern.MatchString(trimmed) {
		return "", fmt.Errorf("%w: %q is not a valid AI model role", fault.ErrValidation, value)
	}
	return Role(trimmed), nil
}

func (r Role) String() string {
	return string(r)
}
