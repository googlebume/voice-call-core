package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/googlebume/voice-call-core/server/session"
)

const live = `status IN ('pending', 'active', 'paused')`

func (s *Store) Session(ctx context.Context, id uuid.UUID) (*session.Session, error) {
	var row session.Session
	if err := first(s.db.WithContext(ctx).Where("id = ?", id), &row); err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Store) SessionByEgress(ctx context.Context, egressID string) (*session.Session, error) {
	var row session.Session
	if err := first(s.db.WithContext(ctx).Where("egress_id = ? AND egress_id <> ''", egressID), &row); err != nil {
		return nil, err
	}
	return &row, nil
}

// LiveSessionInRoom finds the session by its LiveKit room: LiveKit itself names the room of an
// inbound call.
func (s *Store) LiveSessionInRoom(ctx context.Context, room string) (*session.Session, error) {
	var row session.Session
	if err := first(s.db.WithContext(ctx).Where("room = ? AND "+live, room), &row); err != nil {
		return nil, err
	}
	return &row, nil
}

// UpdateSession runs fn on the locked, current row. An error of fn changes nothing.
func (s *Store) UpdateSession(ctx context.Context, id uuid.UUID, fn func(*session.Session) ([]Event, error)) (*session.Session, error) {
	return mutate(ctx, s, id, func(row *session.Session, now time.Time) { row.UpdatedAt = now }, fn)
}

type SessionFilter struct {
	TenantID, UserID string
	Status           session.Status
	// Before continues a list: the last row of the previous page.
	Before *Cursor
	Limit  int
}

type Cursor struct {
	CreatedAt time.Time
	ID        uuid.UUID
}

func (s *Store) Sessions(ctx context.Context, filter SessionFilter) ([]session.Session, error) {
	query := s.db.WithContext(ctx).Where("tenant_id = ?", filter.TenantID)
	if filter.UserID != "" {
		query = query.Where("user_id = ?", filter.UserID)
	}
	if filter.Status != "" {
		query = query.Where("status = ?", filter.Status)
	}
	var rows []session.Session
	err := page(query, filter.Before, filter.Limit).Find(&rows).Error
	return rows, err
}

func page(query *gorm.DB, before *Cursor, limit int) *gorm.DB {
	if before != nil {
		query = query.Where("(created_at, id) < (?, ?)", before.CreatedAt, before.ID)
	}
	return query.Order("created_at DESC, id DESC").Limit(limit)
}

// LiveSessionOf returns the session the user is in now, or nil.
func (s *Store) LiveSessionOf(ctx context.Context, tenantID, userID string) (*session.Session, error) {
	return liveSessionOf(s.db.WithContext(ctx), tenantID, userID)
}

func liveSessionOf(db *gorm.DB, tenantID, userID string) (*session.Session, error) {
	var rows []session.Session
	err := db.Where("tenant_id = ? AND user_id = ? AND channel <> 'line_check' AND "+live, tenantID, userID).
		Order("created_at DESC").Limit(1).Find(&rows).Error
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return &rows[0], nil
}

// ExpiredSessions are those past their deadline, plus orphans no agent ever started.
func (s *Store) ExpiredSessions(ctx context.Context, now time.Time, orphanTTL time.Duration, limit int) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := s.db.WithContext(ctx).Raw(`
		SELECT id FROM voice_core.sessions
		WHERE `+live+` AND (
			(started_at IS NULL AND created_at < @orphan)
			OR @now > started_at
				+ make_interval(secs => hard_limit_seconds + paused_total_ms / 1000.0)
				+ COALESCE(GREATEST(@now - paused_at, interval '0'), interval '0'))
		ORDER BY created_at LIMIT @limit`,
		map[string]any{"now": now.UTC(), "orphan": now.UTC().Add(-orphanTTL), "limit": limit}).Scan(&ids).Error
	return ids, err
}

// LongPaused are sessions paused before the moment and not marked away: the agent may have died
// without a word, and then nobody would ever unfreeze their clock.
func (s *Store) LongPaused(ctx context.Context, before time.Time, limit int) ([]session.Session, error) {
	var rows []session.Session
	err := s.db.WithContext(ctx).Where("paused_at < ? AND away_since IS NULL AND "+live, before.UTC()).
		Order("paused_at").Limit(limit).Find(&rows).Error
	return rows, err
}

func (s *Store) OpenRecordings(ctx context.Context, endedBefore time.Time, limit int) ([]session.Session, error) {
	var rows []session.Session
	err := s.db.WithContext(ctx).
		Where("recording_status IN ('recording', 'processing') AND ended_at < ?", endedBefore.UTC()).
		Order("ended_at").Limit(limit).Find(&rows).Error
	return rows, err
}

// AppendTurn ignores a turn that is already there: the agent repeats a report it is not sure about.
func (s *Store) AppendTurn(ctx context.Context, turn session.Turn) error {
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&turn).Error
}

func (s *Store) Turns(ctx context.Context, sessionID uuid.UUID) ([]session.Turn, error) {
	var rows []session.Turn
	err := s.db.WithContext(ctx).Where("session_id = ?", sessionID).Order("turn_index").Find(&rows).Error
	return rows, err
}

// CreateSession saves a session that needs no seat: a phone call is limited by its trunk's lines.
func (s *Store) CreateSession(ctx context.Context, row *session.Session) error {
	return s.db.WithContext(ctx).Create(row).Error
}
