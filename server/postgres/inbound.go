package postgres

import (
	"context"
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/session"
	"github.com/googlebume/voice-call-core/server/telephony"
)

// ErrLinesBusy: the inbound line already holds as many calls as it may.
var ErrLinesBusy = errors.New("all lines are busy")

func (s *Store) InboundLine(ctx context.Context, id string) (*telephony.InboundLine, error) {
	var row telephony.InboundLine
	if err := first(s.db.WithContext(ctx).Where("id = ?", id), &row); err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Store) InboundLines(ctx context.Context) ([]telephony.InboundLine, error) {
	var rows []telephony.InboundLine
	err := s.db.WithContext(ctx).Order("id").Find(&rows).Error
	return rows, err
}

func (s *Store) SaveInboundLine(ctx context.Context, line *telephony.InboundLine) error {
	if line.CreatedAt.IsZero() {
		line.CreatedAt = s.Now().UTC()
	}
	return s.db.WithContext(ctx).Save(line).Error
}

// SetInboundState saves what LiveKit answered. The ids are kept whatever the state; the state only
// while nobody has saved the line anew.
func (s *Store) SetInboundState(ctx context.Context, line telephony.InboundLine) error {
	return s.tx(ctx, func(tx *gorm.DB) error {
		var current telephony.InboundLine
		if err := first(tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", line.ID), &current); err != nil {
			return err
		}
		changes := map[string]any{"livekit_trunk_id": line.LiveKitTrunkID, "livekit_rule_id": line.LiveKitRuleID}
		if current.UpdatedAt.Equal(line.UpdatedAt) {
			changes["status"], changes["error"], changes["updated_at"] = line.Status, line.Error, s.Now().UTC()
		}
		return tx.Model(&telephony.InboundLine{}).Where("id = ?", line.ID).Updates(changes).Error
	})
}

func (s *Store) LiveInboundCalls(ctx context.Context, lineID string) (int64, error) {
	return liveInbound(s.db.WithContext(ctx), lineID)
}

func liveInbound(db *gorm.DB, lineID string) (int64, error) {
	var busy int64
	err := db.Model(&call.Call{}).Where("line_id = ? AND status IN ('ringing', 'in_call')", lineID).Count(&busy).Error
	return busy, err
}

func (s *Store) DeleteInboundLine(ctx context.Context, id string) error {
	return s.db.WithContext(ctx).Where("id = ?", id).Delete(&telephony.InboundLine{}).Error
}

// AddInboundCall saves a call with its session, or a refused call without one. The line is locked,
// so two calls cannot take its last free place. The agent may ask twice about one call: then the
// call that is already there comes back and nothing is saved.
func (s *Store) AddInboundCall(ctx context.Context, item *call.Call, row *session.Session, events []Event) (*call.Call, error) {
	var existing *call.Call
	err := s.tx(ctx, func(tx *gorm.DB) error {
		var line telephony.InboundLine
		if err := first(tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", *item.LineID), &line); err != nil {
			return err
		}
		var found call.Call
		err := first(tx.Where("sip_call_id = ?", *item.SIPCallID), &found)
		if err == nil {
			existing = &found
			return nil
		}
		if !errors.Is(err, fault.ErrNotFound) {
			return err
		}
		if row != nil {
			busy, err := liveInbound(tx, line.ID)
			if err != nil {
				return err
			}
			if int(busy) >= line.Settings.MaxLines {
				return ErrLinesBusy
			}
			if err := tx.Create(row).Error; err != nil {
				return err
			}
		}
		if err := tx.Create(item).Error; err != nil {
			return err
		}
		return enqueue(tx, events)
	})
	return existing, err
}
