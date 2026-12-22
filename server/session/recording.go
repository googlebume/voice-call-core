package session

import (
	"strings"
	"time"
)

type RecordingStatus string

const (
	RecordingNone       RecordingStatus = "none"
	RecordingActive     RecordingStatus = "recording"
	RecordingProcessing RecordingStatus = "processing"
	RecordingReady      RecordingStatus = "ready"
	RecordingFailed     RecordingStatus = "failed"

	recordingErrorMax = 255
)

// StartRecording reports false when the session is over or already has a recording: the caller
// must then stop the egress it has just started.
func (s *Session) StartRecording(egressID, key string) bool {
	if s.IsTerminal() || s.RecordingStatus != RecordingNone {
		return false
	}
	s.EgressID, s.RecordingKey, s.RecordingStatus = egressID, key, RecordingActive
	return true
}

func (s *Session) RecordingInProgress() bool {
	return s.RecordingStatus == RecordingActive || s.RecordingStatus == RecordingProcessing
}

// FinishRecording reports whether the file became ready now.
func (s *Session) FinishRecording(key, mime string, duration time.Duration, bytes int64) bool {
	if !s.RecordingInProgress() {
		return false
	}
	if key != "" {
		s.RecordingKey = key
	}
	s.RecordingStatus, s.RecordingMime, s.RecordingError = RecordingReady, mime, ""
	s.RecordingDurationMs, s.RecordingBytes = max(duration.Milliseconds(), 0), max(bytes, 0)
	return true
}

// FailRecording reports whether the recording became failed now.
func (s *Session) FailRecording(reason string) bool {
	if s.RecordingStatus == RecordingReady || s.RecordingStatus == RecordingFailed {
		return false
	}
	runes := []rune(strings.TrimSpace(reason))
	s.RecordingStatus, s.RecordingError = RecordingFailed, string(runes[:min(len(runes), recordingErrorMax)])
	return true
}
