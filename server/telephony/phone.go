package telephony

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/googlebume/voice-call-core/server/fault"
)

var e164Pattern = regexp.MustCompile(`^\+[1-9]\d{7,14}$`)

func IsE164(number string) bool { return e164Pattern.MatchString(number) }

// ParseAllowedNumbers reads a comma-separated list; an empty list allows every number.
func ParseAllowedNumbers(raw string) []string {
	var allowed []string
	for part := range strings.SplitSeq(raw, ",") {
		if number := strings.TrimSpace(part); number != "" {
			allowed = append(allowed, number)
		}
	}
	return allowed
}

func CheckPhone(number string, allowed []string) error {
	if !IsE164(number) {
		return fmt.Errorf("%w: phone must be in E.164 form, for example +380501234567", fault.ErrValidation)
	}
	if len(allowed) > 0 && !slices.Contains(allowed, number) {
		return fmt.Errorf("%w: this phone is not in the allowed list", fault.ErrForbidden)
	}
	return nil
}

// MaskNumber is how a number goes to logs.
func MaskNumber(number string) string {
	if len(number) <= 4 {
		return "***"
	}
	return "***" + number[len(number)-4:]
}
