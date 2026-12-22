package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/prompt"
)

// Prompt is a stored template. An empty tenant is the text for every tenant without its own.
type Prompt struct {
	TenantID  string            `gorm:"primaryKey" json:"tenant_id"`
	ID        string            `gorm:"primaryKey" json:"id"`
	Text      string            `json:"text"`
	Defaults  map[string]string `gorm:"serializer:json" json:"defaults"`
	Version   int               `json:"version"`
	UpdatedAt time.Time         `json:"updated_at"`
}

func (Prompt) TableName() string { return "voice_core.prompts" }

func (s *Store) Prompt(ctx context.Context, tenantID, id string) (*Prompt, error) {
	var row Prompt
	if err := first(s.db.WithContext(ctx).Where("tenant_id = ? AND id = ?", tenantID, id), &row); err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Store) SavePrompt(ctx context.Context, row Prompt) (*Prompt, error) {
	if err := s.db.WithContext(ctx).Exec(`
		INSERT INTO voice_core.prompts (tenant_id, id, text, defaults, updated_at) VALUES (?, ?, ?, ?, now())
		ON CONFLICT (tenant_id, id) DO UPDATE SET text = EXCLUDED.text, defaults = EXCLUDED.defaults,
			version = voice_core.prompts.version + 1, updated_at = now()`,
		row.TenantID, row.ID, row.Text, jsonText(row.Defaults)).Error; err != nil {
		return nil, fmt.Errorf("save prompt: %w", err)
	}
	return s.Prompt(ctx, row.TenantID, row.ID)
}

func (s *Store) DeletePrompt(ctx context.Context, tenantID, id string) error {
	return s.db.WithContext(ctx).Where("tenant_id = ? AND id = ?", tenantID, id).Delete(&Prompt{}).Error
}

// Load makes the store a prompt.Source.
func (s *Store) Load(ctx context.Context, tenantID, id string) (prompt.Template, error) {
	for _, tenant := range []string{tenantID, ""} {
		row, err := s.Prompt(ctx, tenant, id)
		if errors.Is(err, fault.ErrNotFound) {
			continue
		}
		if err != nil {
			return prompt.Template{}, fmt.Errorf("%w: load prompt: %v", fault.ErrUnavailable, err)
		}
		return prompt.Template{Text: row.Text, Defaults: row.Defaults}, nil
	}
	return prompt.Template{}, fmt.Errorf("%w: prompt %q", fault.ErrNotFound, id)
}

var _ prompt.Source = (*Store)(nil)

func jsonText(value map[string]string) string {
	raw, _ := json.Marshal(value) // a map of strings always encodes
	return string(raw)
}
