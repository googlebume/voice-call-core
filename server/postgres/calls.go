package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/telephony"
)

func (s *Store) CreateCalls(ctx context.Context, calls []*call.Call) error {
	return s.db.WithContext(ctx).Create(&calls).Error
}

func (s *Store) Call(ctx context.Context, id uuid.UUID) (*call.Call, error) {
	var row call.Call
	if err := first(s.db.WithContext(ctx).Where("id = ?", id), &row); err != nil {
		return nil, err
	}
	return &row, nil
}

// UpdateCall runs fn on the locked, current row. An error of fn changes nothing.
func (s *Store) UpdateCall(ctx context.Context, id uuid.UUID, fn func(*call.Call) ([]Event, error)) (*call.Call, error) {
	return mutate(ctx, s, id, func(row *call.Call, now time.Time) { row.UpdatedAt = now }, fn)
}

type CallFilter struct {
	TenantID, UserID string
	Direction        call.Direction
	Status           call.Status
	Before           *Cursor
	Limit            int
}

func (s *Store) Calls(ctx context.Context, filter CallFilter) ([]call.Call, error) {
	query := s.db.WithContext(ctx).Where("tenant_id = ?", filter.TenantID)
	if filter.UserID != "" {
		query = query.Where("user_id = ?", filter.UserID)
	}
	if filter.Direction != "" {
		query = query.Where("direction = ?", filter.Direction)
	}
	if filter.Status != "" {
		query = query.Where("status = ?", filter.Status)
	}
	var rows []call.Call
	err := page(query, filter.Before, filter.Limit).Find(&rows).Error
	return rows, err
}

func (s *Store) Dials(ctx context.Context, callID uuid.UUID) ([]call.Dial, error) {
	rows := []call.Dial{}
	err := s.db.WithContext(ctx).Where("call_id = ?", callID).Order("attempt_no").Find(&rows).Error
	return rows, err
}

type Claimed struct {
	Call call.Call
	Dial call.Dial
}

// ClaimDue takes as many due calls as the trunk has free lines. The trunk row is locked, so two
// processes cannot count the same line as free. A paused trunk still serves line checks.
func (s *Store) ClaimDue(ctx context.Context, trunkID string, now time.Time) ([]Claimed, error) {
	now = now.UTC()
	var due int64
	if err := s.db.WithContext(ctx).Raw(`SELECT COUNT(*) FROM (SELECT 1 FROM voice_core.calls
		WHERE trunk_id = ? AND status = 'scheduled' AND next_attempt_at <= ? LIMIT 1) AS due`, trunkID, now).Scan(&due).Error; err != nil || due == 0 {
		return nil, err
	}
	var claimed []Claimed
	err := s.tx(ctx, func(tx *gorm.DB) error {
		var trunk telephony.Trunk
		if err := first(tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", trunkID), &trunk); err != nil {
			return err
		}
		var busy int64
		if err := tx.Model(&call.Call{}).Where("trunk_id = ? AND status IN ('dialing', 'in_call')", trunkID).Count(&busy).Error; err != nil {
			return err
		}
		free := trunk.Settings.MaxLines - int(busy)
		if free <= 0 {
			return nil
		}
		query := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("trunk_id = ? AND status = 'scheduled' AND next_attempt_at <= ?", trunkID, now)
		if trunk.Settings.Paused {
			query = query.Where("kind = ?", call.KindLineCheck)
		}
		var rows []call.Call
		if err := query.Order("next_attempt_at, created_at, id").Limit(free).Find(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			if err := row.BeginDial(); err != nil {
				return err
			}
			row.UpdatedAt = now
			if err := tx.Save(&row).Error; err != nil {
				return err
			}
			dial := call.Dial{ID: uuid.New(), CallID: row.ID, Result: call.DialPending, StartedAt: now}
			if err := tx.Raw(`SELECT COALESCE(MAX(attempt_no), 0) + 1 FROM voice_core.dials WHERE call_id = ?`, row.ID).Scan(&dial.AttemptNo).Error; err != nil {
				return err
			}
			if err := tx.Create(&dial).Error; err != nil {
				return err
			}
			claimed = append(claimed, Claimed{Call: row, Dial: dial})
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("claim due calls: %w", err)
	}
	return claimed, nil
}

func (s *Store) UpdateDial(ctx context.Context, dial call.Dial) error {
	return s.db.WithContext(ctx).Save(&dial).Error
}

// CloseDials ends the dials of a call that are still open. Those nobody answered get the detail.
func (s *Store) CloseDials(ctx context.Context, callID uuid.UUID, detail string, at time.Time) error {
	return s.db.WithContext(ctx).Exec(`
		UPDATE voice_core.dials SET ended_at = @at,
			detail = CASE WHEN result = 'pending' THEN @detail ELSE detail END,
			result = CASE WHEN result = 'pending' THEN 'internal_error' ELSE result END
		WHERE call_id = @call AND ended_at IS NULL`,
		map[string]any{"at": at.UTC(), "detail": detail, "call": callID}).Error
}

func (s *Store) CallsIn(ctx context.Context, status call.Status, updatedBefore time.Time, limit int) ([]call.Call, error) {
	var rows []call.Call
	err := s.db.WithContext(ctx).Where("status = ? AND updated_at < ?", status, updatedBefore.UTC()).
		Order("updated_at").Limit(limit).Find(&rows).Error
	return rows, err
}

// OverdueCalls were never dialed though their time passed long ago.
func (s *Store) OverdueCalls(ctx context.Context, scheduledBefore, now time.Time, limit int) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := s.db.WithContext(ctx).Model(&call.Call{}).
		Where("status = 'scheduled' AND attempts_made = 0 AND scheduled_at < ? AND next_attempt_at < ?", scheduledBefore.UTC(), now.UTC()).
		Order("scheduled_at").Limit(limit).Pluck("id", &ids).Error
	return ids, err
}

// ReservedSeconds is what the tenant's other live calls may still use. Only dials that began
// before this one count, so of two calls racing for the last minutes exactly one waits. Inbound
// calls always count: they are being answered already.
func (s *Store) ReservedSeconds(ctx context.Context, tenantID string, dial call.Dial, now time.Time) (int64, error) {
	var reserved int64
	err := s.db.WithContext(ctx).Raw(`
		SELECT COALESCE(CEIL(SUM(CASE
			WHEN s.ended_at IS NOT NULL THEN 0
			WHEN s.started_at IS NULL THEN c.duration_limit_seconds
			ELSE GREATEST(0, c.duration_limit_seconds - EXTRACT(EPOCH FROM (@now - s.started_at)))
		END)), 0)::bigint
		FROM voice_core.calls c
		LEFT JOIN voice_core.dials d ON d.call_id = c.id AND d.ended_at IS NULL
		LEFT JOIN voice_core.sessions s ON s.id = COALESCE(d.session_id, c.session_id)
		WHERE c.tenant_id = @tenant AND c.kind = 'conversation' AND c.status IN ('dialing', 'ringing', 'in_call')
			AND c.id <> @call AND (c.direction = 'inbound' OR (d.started_at, c.id) < (@started, @call))`,
		map[string]any{"tenant": tenantID, "call": dial.CallID, "started": dial.StartedAt.UTC(), "now": now.UTC()}).Scan(&reserved).Error
	return reserved, err
}

func (s *Store) Trunk(ctx context.Context, id string) (*telephony.Trunk, error) {
	var row telephony.Trunk
	if err := first(s.db.WithContext(ctx).Where("id = ?", id), &row); err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Store) Trunks(ctx context.Context) ([]telephony.Trunk, error) {
	var rows []telephony.Trunk
	err := s.db.WithContext(ctx).Order("id").Find(&rows).Error
	return rows, err
}

func (s *Store) SaveTrunk(ctx context.Context, trunk telephony.Trunk) error {
	trunk.UpdatedAt = s.Now().UTC()
	if trunk.CreatedAt.IsZero() {
		trunk.CreatedAt = trunk.UpdatedAt
	}
	return s.db.WithContext(ctx).Save(&trunk).Error
}

// SetTrunkState changes only the state, and only while the trunk is still in the state the caller
// saw: a dial that failed on old settings must not mark fresh ones as broken.
func (s *Store) SetTrunkState(ctx context.Context, seen telephony.Trunk, status telephony.TrunkStatus, message string) error {
	return s.db.WithContext(ctx).Model(&telephony.Trunk{}).
		Where("id = ? AND livekit_trunk_id = ? AND updated_at = ?", seen.ID, seen.LiveKitTrunkID, seen.UpdatedAt).
		Updates(map[string]any{"status": status, "error": message, "updated_at": s.Now().UTC()}).Error
}

func (s *Store) DeleteTrunk(ctx context.Context, id string) error {
	var used int64
	if err := s.db.WithContext(ctx).Model(&call.Call{}).Where("trunk_id = ?", id).Count(&used).Error; err != nil {
		return err
	}
	if used > 0 {
		return fmt.Errorf("%w: the trunk has calls; pause it instead", fault.ErrConflict)
	}
	return s.db.WithContext(ctx).Where("id = ?", id).Delete(&telephony.Trunk{}).Error
}
