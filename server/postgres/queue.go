package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/session"
)

// Ticket is a place in the line for a tenant's browser sessions.
type Ticket struct {
	ID         uuid.UUID `gorm:"primaryKey"`
	TenantID   string
	UserID     string
	Request    []byte `gorm:"type:jsonb"`
	CreatedAt  time.Time
	LastSeenAt time.Time
}

func (Ticket) TableName() string { return "voice_core.queue" }

type Seats struct {
	Limit      int
	MaxWaiting int
	TicketTTL  time.Duration
	// OnePerUser refuses a second live session of the same user.
	OnePerUser bool
}

// Admission is either a session that was saved, or a ticket and its place, counted from 1.
type Admission struct {
	Admitted bool
	Ticket   Ticket
	Position int
}

// Admit saves the session if there is a free seat and nobody waits before it. Otherwise the
// request gets a ticket. ticketID is the ticket the caller already holds, or uuid.Nil.
func (s *Store) Admit(ctx context.Context, row *session.Session, request []byte, ticketID uuid.UUID, seats Seats, now time.Time) (Admission, error) {
	var admission Admission
	err := s.tx(ctx, func(tx *gorm.DB) error {
		if err := lockTenant(tx, row.TenantID); err != nil {
			return err
		}
		if err := tx.Where("tenant_id = ? AND last_seen_at < ?", row.TenantID, now.Add(-seats.TicketTTL)).Delete(&Ticket{}).Error; err != nil {
			return err
		}
		if seats.OnePerUser {
			current, err := liveSessionOf(tx, row.TenantID, row.UserID)
			if err != nil {
				return err
			}
			if current != nil {
				return &ActiveSessionError{SessionID: current.ID, Channel: current.Channel}
			}
		}
		ticket, err := userTicket(tx, row.TenantID, row.UserID)
		if err != nil {
			return err
		}
		if ticketID != uuid.Nil && (ticket == nil || ticket.ID != ticketID) {
			return fault.ErrNotFound
		}
		ahead, err := waitingBefore(tx, row.TenantID, ticket)
		if err != nil {
			return err
		}
		busy, err := busySeats(tx, row.TenantID)
		if err != nil {
			return err
		}
		if ahead == 0 && busy < seats.Limit {
			if ticket != nil {
				if err := tx.Delete(ticket).Error; err != nil {
					return err
				}
			}
			admission.Admitted = true
			return tx.Create(row).Error
		}
		if ticket == nil {
			if ahead >= seats.MaxWaiting {
				return fault.NewLimit("queue_full", "too many people are waiting, try again later")
			}
			ticket = &Ticket{ID: uuid.New(), TenantID: row.TenantID, UserID: row.UserID, CreatedAt: now}
		}
		ticket.LastSeenAt, ticket.Request = now, request
		admission.Ticket, admission.Position = *ticket, ahead+1
		return tx.Save(ticket).Error
	})
	return admission, err
}

// ActiveSessionError tells which session the user is already in.
type ActiveSessionError struct {
	SessionID uuid.UUID
	Channel   session.Channel
}

func (e *ActiveSessionError) Error() string {
	return fmt.Sprintf("the user already has a live session %s", e.SessionID)
}

func (e *ActiveSessionError) Unwrap() error { return fault.ErrConflict }

func (s *Store) Ticket(ctx context.Context, id uuid.UUID) (*Ticket, error) {
	var row Ticket
	if err := first(s.db.WithContext(ctx).Where("id = ?", id), &row); err != nil {
		return nil, err
	}
	return &row, nil
}

// TouchTicket keeps the place and tells whether it is worth trying Admit now. It takes no lock:
// many waiting people poll, and only the first of them has something to do.
func (s *Store) TouchTicket(ctx context.Context, ticket *Ticket, limit int, now time.Time) (position int, seatFree bool, err error) {
	db := s.db.WithContext(ctx)
	result := db.Model(&Ticket{}).Where("id = ?", ticket.ID).Update("last_seen_at", now)
	if result.Error != nil {
		return 0, false, result.Error
	}
	if result.RowsAffected == 0 {
		return 0, false, fault.ErrNotFound
	}
	ahead, err := waitingBefore(db, ticket.TenantID, ticket)
	if err != nil {
		return 0, false, err
	}
	busy, err := busySeats(db, ticket.TenantID)
	return ahead + 1, ahead == 0 && busy < limit, err
}

func (s *Store) DeleteTicket(ctx context.Context, id uuid.UUID) error {
	return s.db.WithContext(ctx).Where("id = ?", id).Delete(&Ticket{}).Error
}

func (s *Store) SweepTickets(ctx context.Context, seenBefore time.Time) error {
	return s.db.WithContext(ctx).Where("last_seen_at < ?", seenBefore).Delete(&Ticket{}).Error
}

func userTicket(tx *gorm.DB, tenantID, userID string) (*Ticket, error) {
	var rows []Ticket
	err := tx.Where("tenant_id = ? AND user_id = ?", tenantID, userID).Limit(1).Find(&rows).Error
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return &rows[0], nil
}

func waitingBefore(db *gorm.DB, tenantID string, ticket *Ticket) (int, error) {
	query := db.Model(&Ticket{}).Where("tenant_id = ?", tenantID)
	if ticket != nil {
		query = query.Where("(created_at, id) < (?, ?)", ticket.CreatedAt, ticket.ID)
	}
	var count int64
	err := query.Count(&count).Error
	return int(count), err
}

func busySeats(db *gorm.DB, tenantID string) (int, error) {
	var count int64
	err := db.Model(&session.Session{}).Where("tenant_id = ? AND channel = 'browser' AND "+live, tenantID).Count(&count).Error
	return int(count), err
}
