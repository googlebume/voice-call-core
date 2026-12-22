package engine

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
)

const (
	recordingMime      = "audio/ogg"
	recordingTimeout   = 45 * time.Second
	recordingGiveUp    = 15 * time.Minute
	recordingFollow    = 1500 * time.Millisecond
	recordingFollowMax = 20
)

// startRecording asks for permission first and fails closed: the talk goes on, but without a
// recording nobody agreed to.
func (e *Engine) startRecording(ctx context.Context, row *session.Session) {
	if !row.RecordingWanted || e.set.Recording.Bucket == "" {
		return
	}
	snapshot := *row
	e.background(ctx, "start recording", recordingTimeout, func(ctx context.Context) {
		subject := Subject{TenantID: snapshot.TenantID, UserID: snapshot.UserID, Metadata: snapshot.Metadata}
		if err := e.policy.Authorize(ctx, ActionRecord, subject); err != nil {
			e.log.Info("recording skipped", "session_id", snapshot.ID, "reason", err)
			return
		}
		key := fmt.Sprintf("%s/%s/%s.ogg", e.set.RecordingPrefix, e.now().Format("2006/01/02"), snapshot.ID)
		handle, err := e.lk.Egress.StartRoomAudioRecording(ctx, livekit.StartRecordingInput{Room: snapshot.Room, Key: key, S3: e.set.Recording})
		if errors.Is(err, livekit.ErrEgressDisabled) {
			return
		}
		if err != nil {
			e.log.Warn("recording not started", "session_id", snapshot.ID, "error", err)
			e.failRecording(ctx, snapshot.ID, "not started")
			return
		}
		attached := false
		_, err = e.store.UpdateSession(ctx, snapshot.ID, func(row *session.Session) ([]postgres.Event, error) {
			attached = row.StartRecording(handle.EgressID, handle.Key)
			return nil, nil
		})
		if err != nil || !attached {
			// The session ended while the egress was starting: nobody else knows about it.
			e.log.Info("recording dropped", "session_id", snapshot.ID, "egress_id", handle.EgressID, "error", err)
			if err := e.lk.Egress.StopRecording(context.WithoutCancel(ctx), handle.EgressID); err != nil {
				e.log.Error("orphan egress not stopped", "egress_id", handle.EgressID, "error", err)
			}
		}
	})
}

// stopRecording also waits for the file for half a minute, so that it shows up at once and not on
// the next sweep.
func (e *Engine) stopRecording(ctx context.Context, row *session.Session) {
	if row.RecordingStatus != session.RecordingActive {
		return
	}
	if err := e.lk.Egress.StopRecording(ctx, row.EgressID); err != nil && !errors.Is(err, livekit.ErrRecordingNotFound) {
		// Not a failure yet: the egress also stops when the room closes, and the sweep will look.
		e.log.Warn("recording not stopped", "session_id", row.ID, "error", err)
	}
	if _, err := e.store.UpdateSession(ctx, row.ID, func(row *session.Session) ([]postgres.Event, error) {
		if row.RecordingStatus == session.RecordingActive {
			row.RecordingStatus = session.RecordingProcessing
		}
		return nil, nil
	}); err != nil {
		e.log.Warn("recording state not saved", "session_id", row.ID, "error", err)
	}
	egressID, id := row.EgressID, row.ID
	e.background(ctx, "follow recording", recordingFollowMax*recordingFollow+recordingTimeout, func(ctx context.Context) {
		for range recordingFollowMax {
			time.Sleep(recordingFollow)
			result, err := e.lk.Egress.GetRecording(ctx, egressID)
			if err == nil && e.applyRecording(ctx, id, result) {
				return
			}
		}
	})
}

// applyRecording reports whether the egress has reached its end.
func (e *Engine) applyRecording(ctx context.Context, id uuid.UUID, result livekit.RecordingResult) bool {
	switch result.Status {
	case livekit.RecordingStatusComplete:
		_, err := e.store.UpdateSession(ctx, id, func(row *session.Session) ([]postgres.Event, error) {
			if !row.FinishRecording(result.Key, recordingMime, time.Duration(result.DurationMs)*time.Millisecond, result.Bytes) {
				return nil, nil
			}
			return e.event(EventRecordingReady, row.TenantID, &row.ID, row.CallID, 0), nil
		})
		if err != nil {
			e.log.Warn("ready recording not saved", "session_id", id, "error", err)
		}
		return err == nil
	case livekit.RecordingStatusFailed, livekit.RecordingStatusAborted:
		e.failRecording(ctx, id, string(result.Status)+": "+result.Error)
		return true
	}
	return false
}

func (e *Engine) failRecording(ctx context.Context, id uuid.UUID, reason string) {
	_, err := e.store.UpdateSession(ctx, id, func(row *session.Session) ([]postgres.Event, error) {
		if !row.FailRecording(reason) {
			return nil, nil
		}
		return e.event(EventRecordingFailed, row.TenantID, &row.ID, row.CallID, 0), nil
	})
	if err != nil {
		e.log.Warn("failed recording not saved", "session_id", id, "error", err)
	}
}

// EgressUpdated handles LiveKit's egress webhook.
func (e *Engine) EgressUpdated(ctx context.Context, result livekit.RecordingResult) error {
	row, err := e.store.SessionByEgress(ctx, result.EgressID)
	if err != nil {
		return err
	}
	e.applyRecording(ctx, row.ID, result)
	return nil
}

func (e *Engine) reconcileRecordings(ctx context.Context) {
	now := e.now()
	rows, err := e.store.OpenRecordings(ctx, now.Add(-time.Minute), 50)
	if err != nil {
		e.log.Warn("open recordings not listed", "error", err)
		return
	}
	for _, row := range rows {
		result, err := e.lk.Egress.GetRecording(ctx, row.EgressID)
		if err == nil && e.applyRecording(ctx, row.ID, result) {
			continue
		}
		if now.Sub(*row.EndedAt) > recordingGiveUp {
			e.failRecording(ctx, row.ID, "the file did not arrive in time")
		}
	}
}
