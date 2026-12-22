// Package env reads typed settings from the environment; an empty value is the fallback, a
// broken one too, with a warning.
package env

import (
	"log/slog"
	"os"
	"strconv"
	"time"
)

func parse[T any](key string, fallback T, convert func(string) (T, error)) T {
	raw := os.Getenv(key)
	if raw == "" {
		return fallback
	}
	value, err := convert(raw)
	if err != nil {
		slog.Warn("environment variable is not readable, the default is used", "name", key)
		return fallback
	}
	return value
}

func String(key, fallback string) string {
	return parse(key, fallback, func(v string) (string, error) { return v, nil })
}

func Duration(key string, fallback time.Duration) time.Duration {
	return parse(key, fallback, time.ParseDuration)
}

func Int(key string, fallback int) int { return parse(key, fallback, strconv.Atoi) }

func Bool(key string, fallback bool) bool { return parse(key, fallback, strconv.ParseBool) }
