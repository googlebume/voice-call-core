package safego

import (
	"log/slog"
	"runtime/debug"
)

func Run(logger *slog.Logger, name string, fn func()) {
	defer func() {
		value := recover()
		if value == nil {
			return
		}
		if logger == nil {
			logger = slog.Default()
		}
		logger.Error("background task panicked", "task", name, "panic", value, "stack", string(debug.Stack()))
	}()
	fn()
}

func Go(logger *slog.Logger, name string, fn func()) {
	go Run(logger, name, fn)
}
