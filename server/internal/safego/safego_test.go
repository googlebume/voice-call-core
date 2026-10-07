package safego

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func newJSONLogger() (*slog.Logger, *lockedBuffer) {
	buf := &lockedBuffer{}
	return slog.New(slog.NewJSONHandler(buf, nil)), buf
}

func decodeRecord(t *testing.T, raw string) map[string]any {
	t.Helper()
	lines := strings.Split(strings.TrimSpace(raw), "\n")
	if len(lines) != 1 {
		t.Fatalf("log lines = %d, want 1: %q", len(lines), raw)
	}
	record := map[string]any{}
	if err := json.Unmarshal([]byte(lines[0]), &record); err != nil {
		t.Fatalf("decode log: %v", err)
	}
	return record
}

func TestRunRecoversPanic(t *testing.T) {
	tests := []struct {
		name      string
		value     any
		wantPanic string
	}{
		{name: "string", value: "boom", wantPanic: "boom"},
		{name: "error", value: errors.New("failed"), wantPanic: "failed"},
		{name: "abort handler", value: http.ErrAbortHandler, wantPanic: http.ErrAbortHandler.Error()},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			logger, buf := newJSONLogger()
			Run(logger, "unit-task", func() { panic(tt.value) })
			record := decodeRecord(t, buf.String())
			if record["msg"] != "background task panicked" {
				t.Fatalf("msg = %v", record["msg"])
			}
			if record["level"] != "ERROR" {
				t.Fatalf("level = %v", record["level"])
			}
			if record["task"] != "unit-task" {
				t.Fatalf("task = %v", record["task"])
			}
			if record["panic"] != tt.wantPanic {
				t.Fatalf("panic = %v, want %v", record["panic"], tt.wantPanic)
			}
			stack, _ := record["stack"].(string)
			if !strings.Contains(stack, "safego") {
				t.Fatalf("stack missing: %q", stack)
			}
		})
	}
}

func TestRunWithoutPanicDoesNotLog(t *testing.T) {
	logger, buf := newJSONLogger()
	called := false
	Run(logger, "quiet", func() { called = true })
	if !called {
		t.Fatal("fn not called")
	}
	if buf.String() != "" {
		t.Fatalf("unexpected log: %q", buf.String())
	}
}

func TestRunNilLoggerUsesDefault(t *testing.T) {
	previous := slog.Default()
	logger, buf := newJSONLogger()
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(previous) })

	Run(nil, "nil-logger", func() { panic("boom") })

	record := decodeRecord(t, buf.String())
	if record["task"] != "nil-logger" {
		t.Fatalf("task = %v", record["task"])
	}
}

func TestGoRecoversPanicAndReleasesWaitGroup(t *testing.T) {
	logger, buf := newJSONLogger()
	var wg sync.WaitGroup
	for range 3 {
		wg.Add(1)
		Go(logger, "worker", func() {
			defer wg.Done()
			panic("boom")
		})
	}
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("wait group not released")
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		got := strings.Count(buf.String(), "background task panicked")
		if got == 3 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("panic logs = %d, want 3", got)
		}
		time.Sleep(time.Millisecond)
	}
}
