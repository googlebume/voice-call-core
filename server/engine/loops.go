package engine

import (
	"context"
	"sync"
	"time"

	"github.com/googlebume/voice-call-core/server/internal/safego"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
)

// Run does the periodic work until ctx is done: it closes overdue sessions, dials, delivers
// events and finishes recordings. Several processes may run it at the same time. After it
// returns, call Wait to let the dials in progress finish.
func (e *Engine) Run(ctx context.Context) {
	loops := []struct {
		name  string
		every time.Duration
		kick  <-chan struct{}
		fn    func(context.Context)
	}{
		{"close overdue sessions", 10 * time.Second, nil, e.closeOverdue},
		{"calls", e.set.CallsTick, e.kick, e.tickCalls},
		{"deliver events", 2 * time.Second, nil, e.deliverEvents},
		{"lost pauses", time.Minute, nil, e.markLostPauses},
		{"recordings", time.Minute, nil, e.reconcileRecordings},
		{"queue", time.Minute, nil, func(ctx context.Context) {
			if err := e.store.SweepTickets(ctx, e.now().Add(-e.set.TicketTTL)); err != nil {
				e.log.Warn("queue not swept", "error", err)
			}
		}},
	}
	var running sync.WaitGroup
	for _, loop := range loops {
		running.Add(1)
		go func() {
			defer running.Done()
			ticker := time.NewTicker(loop.every)
			defer ticker.Stop()
			for {
				safego.Run(e.log, loop.name, func() { loop.fn(ctx) })
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				case <-loop.kick:
				}
			}
		}()
	}
	running.Wait()
}

func (e *Engine) closeOverdue(ctx context.Context) {
	ids, err := e.store.ExpiredSessions(ctx, e.now(), e.set.OrphanTTL, sweepBatch)
	if err != nil {
		e.log.Warn("overdue sessions not listed", "error", err)
		return
	}
	for _, id := range ids {
		row, err := e.store.Session(ctx, id)
		if err != nil {
			continue
		}
		reason, outcome := session.EndTimeout, session.OutcomeTimeout
		if row.StartedAt == nil {
			reason, outcome = session.EndError, "" // no agent ever came
		}
		if _, err := e.end(ctx, id, reason, outcome, e.now(), true); err != nil {
			e.log.Warn("overdue session not ended", "session_id", id, "error", err)
		}
	}
}

// markLostPauses unfreezes sessions whose person and agent are both gone without a report.
func (e *Engine) markLostPauses(ctx context.Context) {
	before := e.now().Add(-e.set.LostPause)
	rows, err := e.store.LongPaused(ctx, before, sweepBatch)
	if err != nil || len(rows) == 0 {
		if err != nil {
			e.log.Warn("long pauses not listed", "error", err)
		}
		return
	}
	names := make([]string, 0, len(rows))
	for _, row := range rows {
		names = append(names, row.Room)
	}
	existing, err := e.lk.Rooms.ExistingRooms(ctx, names)
	if err != nil {
		e.log.Warn("rooms of paused sessions not checked", "error", err)
		return
	}
	for _, row := range rows {
		if existing[row.Room] {
			continue
		}
		if err := e.change(ctx, row.ID, func(row *session.Session) ([]postgres.Event, error) {
			if row.PausedAt == nil || row.PausedAt.After(before) {
				return nil, nil
			}
			return nil, row.MarkAway(e.now())
		}); err != nil {
			e.log.Warn("lost pause not marked", "session_id", row.ID, "error", err)
		}
	}
}
