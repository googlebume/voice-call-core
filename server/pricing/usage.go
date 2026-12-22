package pricing

import (
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/fault"
)

const (
	maxClockSkew = 5 * time.Minute
	perMillion   = 1_000_000
)

// Usage is one usage report of a model. The six token counters do not overlap: the audio and text
// input counters hold only what was not cached.
type Usage struct {
	Role     aimodel.Role
	Provider aimodel.Provider
	Model    string

	InputTextTokens        int64
	InputAudioTokens       int64
	CachedInputTextTokens  int64
	CachedInputAudioTokens int64
	OutputTextTokens       int64
	OutputAudioTokens      int64

	// BilledSeconds is audio the provider charges by the second (GPT-Live).
	BilledSeconds float64
	// WebSearchCalls are charged per call.
	WebSearchCalls int64

	OccurredAt time.Time
}

// Normalize validates the report and returns it as it should be stored: the cost is computed from
// the same rounded seconds, and a clock running ahead does not put usage into the next month.
func (u Usage) Normalize(now time.Time) (Usage, error) {
	var err error
	if u.Role, err = aimodel.ParseRole(string(u.Role)); err != nil {
		return Usage{}, err
	}
	if u.Provider, err = aimodel.ParseProvider(string(u.Provider)); err != nil {
		return Usage{}, err
	}
	if u.Model, err = aimodel.ValidateModelID(u.Model); err != nil {
		return Usage{}, err
	}
	for _, value := range []int64{
		u.InputTextTokens, u.InputAudioTokens, u.CachedInputTextTokens, u.CachedInputAudioTokens,
		u.OutputTextTokens, u.OutputAudioTokens, u.WebSearchCalls,
	} {
		if value < 0 {
			return Usage{}, fmt.Errorf("%w: usage counters must not be negative", fault.ErrValidation)
		}
	}
	if math.IsNaN(u.BilledSeconds) || math.IsInf(u.BilledSeconds, 0) || u.BilledSeconds < 0 {
		return Usage{}, fmt.Errorf("%w: billed_seconds must be a non-negative number", fault.ErrValidation)
	}
	if u.OccurredAt.IsZero() {
		return Usage{}, fmt.Errorf("%w: occurred_at is required", fault.ErrValidation)
	}
	u.BilledSeconds = math.Round(u.BilledSeconds*1000) / 1000
	u.OccurredAt = u.OccurredAt.UTC()
	if u.OccurredAt.After(now.Add(maxClockSkew)) {
		u.OccurredAt = now.UTC()
	}
	return u, nil
}

// Price is in USD: tokens per million, audio per minute, web search per call.
type Price struct {
	Input            float64
	CachedInput      float64
	InputAudio       float64
	CachedInputAudio float64
	Output           float64
	OutputAudio      float64

	AudioPerMinute      float64
	HasAudioPerMinute   bool
	WebSearchPerCall    float64
	HasWebSearchPerCall bool
}

type Key struct {
	Provider aimodel.Provider
	Model    string
}

type Book map[Key]Price

var snapshotSuffix = regexp.MustCompile(`-(\d{4}-\d{2}-\d{2}|\d{8}|\d{2}-\d{4}|\d{3})$`)

// PriceOf finds the price of a model. A dated snapshot takes the price of its base model unless
// the book holds a snapshot of that model with another price.
func (b Book) PriceOf(provider aimodel.Provider, model string) (Price, bool) {
	model = strings.TrimSpace(model)
	if price, ok := b[Key{Provider: provider, Model: model}]; ok {
		return price, true
	}
	loc := snapshotSuffix.FindStringIndex(model)
	if loc == nil {
		return Price{}, false
	}
	base := model[:loc[0]]
	price, ok := b[Key{Provider: provider, Model: base}]
	if !ok || b.hasDivergentSnapshot(provider, base, price) {
		return Price{}, false
	}
	return price, true
}

func (b Book) hasDivergentSnapshot(provider aimodel.Provider, base string, basePrice Price) bool {
	for key, price := range b {
		if key.Provider != provider || price == basePrice {
			continue
		}
		if loc := snapshotSuffix.FindStringIndex(key.Model); loc != nil && key.Model[:loc[0]] == base {
			return true
		}
	}
	return false
}

// CostOf returns the cost in USD. false means the book has no price for some part of the usage:
// show such usage as unpriced, never as free.
func (b Book) CostOf(u Usage) (float64, bool) {
	price, ok := b.PriceOf(u.Provider, u.Model)
	if !ok || (u.BilledSeconds > 0 && !price.HasAudioPerMinute) || (u.WebSearchCalls > 0 && !price.HasWebSearchPerCall) {
		return 0, false
	}
	tokens := float64(u.InputTextTokens)*price.Input +
		float64(u.CachedInputTextTokens)*price.CachedInput +
		float64(u.InputAudioTokens)*price.InputAudio +
		float64(u.CachedInputAudioTokens)*price.CachedInputAudio +
		float64(u.OutputTextTokens)*price.Output +
		float64(u.OutputAudioTokens)*price.OutputAudio
	return tokens/perMillion + u.BilledSeconds/60*price.AudioPerMinute + float64(u.WebSearchCalls)*price.WebSearchPerCall, true
}
