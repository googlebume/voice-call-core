package telephony

import (
	"errors"
	"regexp"
	"slices"
	"strings"
)

var (
	ErrPhoneInvalid    = errors.New("phone number is not a valid E.164 number")
	ErrPhoneNotAllowed = errors.New("phone number is not in the allowed list")
)

var e164Pattern = regexp.MustCompile(`^\+[1-9]\d{7,14}$`)

func IsE164(number string) bool {
	return e164Pattern.MatchString(number)
}

func ParseAllowedNumbers(raw string) []string {
	parts := strings.Split(raw, ",")
	allowed := make([]string, 0, len(parts))
	for _, part := range parts {
		if number := strings.TrimSpace(part); number != "" {
			allowed = append(allowed, number)
		}
	}
	return allowed
}

func CheckPhone(number string, allowed []string) error {
	if !IsE164(number) {
		return ErrPhoneInvalid
	}
	if len(allowed) > 0 && !slices.Contains(allowed, number) {
		return ErrPhoneNotAllowed
	}
	return nil
}

func MaskNumber(number string) string {
	if len(number) <= 4 {
		return "***"
	}
	return "***" + number[len(number)-4:]
}
