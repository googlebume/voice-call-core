package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm/clause"

	"github.com/googlebume/voice-call-core/server/pricing"
	"github.com/googlebume/voice-call-core/server/session"
)

type usageRow struct {
	ID               int64 `gorm:"primaryKey;autoIncrement;->"`
	TenantID, UserID string
	SessionID        uuid.UUID
	pricing.Usage    `gorm:"embedded"`
	CostUSD          *float64 `gorm:"column:cost_usd"`
}

func (usageRow) TableName() string { return "voice_core.usage" }

// AppendUsage stores a report with the cost it had by today's prices.
func (s *Store) AppendUsage(ctx context.Context, owner *session.Session, usage pricing.Usage, cost *float64) error {
	row := usageRow{TenantID: owner.TenantID, UserID: owner.UserID, SessionID: owner.ID, Usage: usage, CostUSD: cost}
	return s.db.WithContext(ctx).Create(&row).Error
}

// UsageLine sums the reports of one model in one role.
type UsageLine struct {
	Role                   string  `json:"role"`
	Provider               string  `json:"provider"`
	Model                  string  `json:"model"`
	InputTextTokens        int64   `json:"input_text_tokens"`
	InputAudioTokens       int64   `json:"input_audio_tokens"`
	CachedInputTextTokens  int64   `json:"cached_input_text_tokens"`
	CachedInputAudioTokens int64   `json:"cached_input_audio_tokens"`
	OutputTextTokens       int64   `json:"output_text_tokens"`
	OutputAudioTokens      int64   `json:"output_audio_tokens"`
	BilledSeconds          float64 `json:"billed_seconds"`
	CostUSD                float64 `json:"cost_usd" gorm:"column:cost_usd"`
	// UnpricedReports counts reports the price book had no price for; CostUSD leaves them out.
	UnpricedReports int64 `json:"unpriced_reports"`
}

const usageSums = `
	SELECT role, provider, model,
		SUM(input_text_tokens) AS input_text_tokens, SUM(input_audio_tokens) AS input_audio_tokens,
		SUM(cached_input_text_tokens) AS cached_input_text_tokens, SUM(cached_input_audio_tokens) AS cached_input_audio_tokens,
		SUM(output_text_tokens) AS output_text_tokens, SUM(output_audio_tokens) AS output_audio_tokens,
		SUM(billed_seconds)::float8 AS billed_seconds, COALESCE(SUM(cost_usd), 0)::float8 AS cost_usd,
		COUNT(*) FILTER (WHERE cost_usd IS NULL) AS unpriced_reports
	FROM voice_core.usage WHERE `

const usageGroup = ` GROUP BY role, provider, model ORDER BY role, provider, model`

func (s *Store) SessionUsage(ctx context.Context, sessionID uuid.UUID) ([]UsageLine, error) {
	lines := []UsageLine{}
	err := s.db.WithContext(ctx).Raw(usageSums+`session_id = ?`+usageGroup, sessionID).Scan(&lines).Error
	return lines, err
}

func (s *Store) TenantUsage(ctx context.Context, tenantID string, from, to time.Time) ([]UsageLine, error) {
	lines := []UsageLine{}
	err := s.db.WithContext(ctx).Raw(usageSums+`tenant_id = ? AND occurred_at >= ? AND occurred_at < ?`+usageGroup,
		tenantID, from.UTC(), to.UTC()).Scan(&lines).Error
	return lines, err
}

// Seconds is talk time without pauses.
type Seconds struct{ Tenant, User int64 }

func (s *Store) SecondsUsed(ctx context.Context, tenantID, userID string, from, to, now time.Time) (Seconds, error) {
	var used Seconds
	err := s.db.WithContext(ctx).Raw(`
		WITH spans AS (
			SELECT user_id, GREATEST(0,
				EXTRACT(EPOCH FROM (COALESCE(ended_at, @now) - started_at))
				- paused_total_ms / 1000.0
				- COALESCE(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(ended_at, @now) - paused_at))), 0)) AS seconds
			FROM voice_core.sessions
			WHERE tenant_id = @tenant AND channel <> 'line_check' AND started_at >= @from AND started_at < @to
		)
		SELECT COALESCE(CEIL(SUM(seconds)), 0)::bigint AS tenant,
			COALESCE(CEIL(SUM(seconds) FILTER (WHERE user_id = @user)), 0)::bigint AS "user"
		FROM spans`,
		map[string]any{"tenant": tenantID, "user": userID, "from": from.UTC(), "to": to.UTC(), "now": now.UTC()}).Scan(&used).Error
	return used, err
}

// Limits of a tenant; nil means no limit. Without a period the calendar month in UTC counts.
type Limits struct {
	TenantID      string     `gorm:"primaryKey" json:"-"`
	MaxConcurrent *int       `json:"max_concurrent"`
	TenantMinutes *int       `json:"tenant_minutes"`
	UserMinutes   *int       `json:"user_minutes"`
	PeriodStart   *time.Time `json:"period_start"`
	PeriodEnd     *time.Time `json:"period_end"`
	UpdatedAt     time.Time  `json:"-"`
}

func (Limits) TableName() string { return "voice_core.tenant_limits" }

func (s *Store) TenantLimits(ctx context.Context, tenantID string) (Limits, error) {
	var rows []Limits
	if err := s.db.WithContext(ctx).Where("tenant_id = ?", tenantID).Limit(1).Find(&rows).Error; err != nil {
		return Limits{}, err
	}
	if len(rows) == 0 {
		return Limits{TenantID: tenantID}, nil
	}
	return rows[0], nil
}

func (s *Store) SaveTenantLimits(ctx context.Context, limits Limits) error {
	limits.UpdatedAt = s.Now().UTC()
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{UpdateAll: true}).Create(&limits).Error
}
