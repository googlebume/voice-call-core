package pricing

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"os"

	"github.com/todo/sales-trainer/libs/aimodel"
	"github.com/todo/sales-trainer/training/internal/domain/aiusage"
)

//go:embed prices.json
var embeddedPrices []byte

type row struct {
	Provider         string   `json:"provider"`
	Model            string   `json:"model"`
	Input            float64  `json:"input"`
	CachedInput      float64  `json:"cached_input"`
	InputAudio       float64  `json:"input_audio"`
	CachedInputAudio float64  `json:"cached_input_audio"`
	Output           float64  `json:"output"`
	OutputAudio      float64  `json:"output_audio"`
	AudioPerMinute   *float64 `json:"audio_per_minute"`    // USD/хв аудіо сесії; відсутнє - посекундного тарифу немає
	WebSearchPerCall *float64 `json:"web_search_per_call"` // USD за виклик web_search; відсутнє - тарифу пошуку немає
	Aliases          []string `json:"aliases"`
}

func Load() (aiusage.PriceBook, error) {
	raw := embeddedPrices
	if override := os.Getenv("AI_MODEL_PRICES"); override != "" {
		raw = []byte(override)
	}
	return Parse(raw)
}

func Parse(raw []byte) (aiusage.PriceBook, error) {
	var rows []row
	if err := json.Unmarshal(raw, &rows); err != nil {
		return nil, fmt.Errorf("parse AI model prices: %w", err)
	}
	book := make(aiusage.PriceBook, len(rows))
	for _, value := range rows {
		provider, err := aimodel.ParseProvider(value.Provider)
		if err != nil {
			return nil, fmt.Errorf("price provider: %w", err)
		}
		model, err := aimodel.ValidateModelID(value.Model)
		if err != nil {
			return nil, fmt.Errorf("price model: %w", err)
		}
		price := aiusage.Price{
			Input:            value.Input,
			CachedInput:      value.CachedInput,
			InputAudio:       value.InputAudio,
			CachedInputAudio: value.CachedInputAudio,
			Output:           value.Output,
			OutputAudio:      value.OutputAudio,
		}
		if value.AudioPerMinute != nil {
			price.AudioPerMinute = *value.AudioPerMinute
			price.HasAudioPerMinute = true
		}
		if value.WebSearchPerCall != nil {
			price.WebSearchPerCall = *value.WebSearchPerCall
			price.HasWebSearchPerCall = true
		}
		if price.Input < 0 || price.CachedInput < 0 || price.InputAudio < 0 ||
			price.CachedInputAudio < 0 || price.Output < 0 || price.OutputAudio < 0 || price.AudioPerMinute < 0 || price.WebSearchPerCall < 0 {
			return nil, fmt.Errorf("price for %s/%s must not be negative", provider, model)
		}
		for _, name := range append([]string{model}, value.Aliases...) {
			id, err := aimodel.ValidateModelID(name)
			if err != nil {
				return nil, fmt.Errorf("price model alias: %w", err)
			}
			key := aiusage.PriceKey{Provider: provider, Model: id}
			if _, exists := book[key]; exists {
				return nil, fmt.Errorf("duplicate price for %s/%s", provider, id)
			}
			book[key] = price
		}
	}
	return book, nil
}
