package engine

import (
	"context"
	"fmt"
	"time"

	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/postgres"
)

type Action string

const (
	ActionTalk   Action = "talk"   // start a browser session
	ActionDial   Action = "dial"   // ring the user's phone; asked again before every dial
	ActionAnswer Action = "answer" // take a call from the user's phone
	ActionRecord Action = "record" // record the session that has just started
)

type Subject struct {
	TenantID, UserID string
	Phone            string // for ActionDial and ActionAnswer; empty when the caller hides it
	Metadata         map[string]string
}

// Limits of a tenant and one of its users; nil means no limit.
type Limits struct {
	MaxConcurrent int // 0: Settings.MaxConcurrent
	TenantMinutes *int
	UserMinutes   *int
	PeriodStart   time.Time
	PeriodEnd     time.Time
}

// Policy is where the host puts its plans, consents and feature flags.
type Policy interface {
	// Limits is asked before every session, every dial and every answer.
	Limits(ctx context.Context, tenantID, userID string) (Limits, error)
	// Authorize returns nil to allow. fault.ErrForbidden or a fault.Limit is a refusal; any other
	// error is an outage: a new session or an incoming call is refused, a dial is put off, a recording
	// is not made.
	Authorize(ctx context.Context, action Action, subject Subject) error
}

// StoredPolicy takes the limits from the tenant_limits table and allows every action.
type StoredPolicy struct {
	Store *postgres.Store
	Now   func() time.Time
}

func (p StoredPolicy) Limits(ctx context.Context, tenantID, _ string) (Limits, error) {
	row, err := p.Store.TenantLimits(ctx, tenantID)
	if err != nil {
		return Limits{}, err
	}
	now := time.Now
	if p.Now != nil {
		now = p.Now
	}
	at := now().UTC()
	limits := Limits{TenantMinutes: row.TenantMinutes, UserMinutes: row.UserMinutes}
	limits.PeriodStart = time.Date(at.Year(), at.Month(), 1, 0, 0, 0, 0, time.UTC)
	limits.PeriodEnd = limits.PeriodStart.AddDate(0, 1, 0)
	if row.MaxConcurrent != nil {
		limits.MaxConcurrent = *row.MaxConcurrent
	}
	if row.PeriodStart != nil && row.PeriodEnd != nil {
		limits.PeriodStart, limits.PeriodEnd = *row.PeriodStart, *row.PeriodEnd
		if !at.Before(*row.PeriodEnd) || at.Before(*row.PeriodStart) {
			// Nobody renewed the plan: its minutes do not carry over.
			zero := 0
			if limits.TenantMinutes != nil {
				limits.TenantMinutes = &zero
			}
			if limits.UserMinutes != nil {
				limits.UserMinutes = &zero
			}
		}
	}
	return limits, nil
}

func (StoredPolicy) Authorize(context.Context, Action, Subject) error { return nil }

// checkMinutes refuses when the period's minutes are spent. reserved is talk time other live
// calls may still use.
func (e *Engine) checkMinutes(ctx context.Context, limits Limits, tenantID, userID string, reserved int64) error {
	if limits.TenantMinutes == nil && limits.UserMinutes == nil {
		return nil
	}
	used, err := e.store.SecondsUsed(ctx, tenantID, userID, limits.PeriodStart, limits.PeriodEnd, e.now())
	if err != nil {
		return unavailable("minutes used", err)
	}
	if limits.TenantMinutes != nil && used.Tenant+reserved >= int64(*limits.TenantMinutes)*60 {
		return fault.NewLimit("tenant_minutes_exhausted", fmt.Sprintf("all %d minutes of the period are used", *limits.TenantMinutes))
	}
	if limits.UserMinutes != nil && used.User >= int64(*limits.UserMinutes)*60 {
		return fault.NewLimit("user_minutes_exhausted", fmt.Sprintf("all %d minutes of this user are used", *limits.UserMinutes))
	}
	return nil
}

func isRefusal(err error) bool {
	return fault.CodeOf(err) != "" || isAny(err, fault.ErrForbidden, fault.ErrValidation, fault.ErrNotFound)
}
