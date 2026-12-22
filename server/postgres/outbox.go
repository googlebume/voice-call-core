package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Event is something the host should learn about. It is stored in the same transaction as the
// change it tells of, so neither can exist without the other. The content is read on delivery.
type Event struct {
	ID            uuid.UUID `gorm:"primaryKey"`
	Type          string
	TenantID      string
	SessionID     *uuid.UUID
	CallID        *uuid.UUID
	OccurredAt    time.Time
	Attempts      int
	NextAttemptAt time.Time
	LastError     string
}

func (Event) TableName() string { return "voice_core.outbox" }

func enqueue(tx *gorm.DB, events []Event) error {
	if len(events) == 0 {
		return nil
	}
	return tx.Create(&events).Error
}

// ClaimEvents takes due events and hides them from other processes for the lease.
func (s *Store) ClaimEvents(ctx context.Context, now time.Time, lease time.Duration, limit int) ([]Event, error) {
	var rows []Event
	err := s.db.WithContext(ctx).Raw(`
		UPDATE voice_core.outbox SET next_attempt_at = ?, attempts = attempts + 1
		WHERE id IN (
			SELECT id FROM voice_core.outbox WHERE next_attempt_at <= ?
			ORDER BY next_attempt_at LIMIT ? FOR UPDATE SKIP LOCKED)
		RETURNING *`, now.Add(lease).UTC(), now.UTC(), limit).Scan(&rows).Error
	return rows, err
}

func (s *Store) DeleteEvent(ctx context.Context, id uuid.UUID) error {
	return s.db.WithContext(ctx).Where("id = ?", id).Delete(&Event{}).Error
}

func (s *Store) DeferEvent(ctx context.Context, id uuid.UUID, next time.Time, reason string) error {
	return s.db.WithContext(ctx).Model(&Event{}).Where("id = ?", id).
		Updates(map[string]any{"next_attempt_at": next.UTC(), "last_error": reason}).Error
}
