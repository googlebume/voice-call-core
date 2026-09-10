package pricing

import (
	"testing"

	"github.com/todo/sales-trainer/libs/aimodel"
	"github.com/todo/sales-trainer/training/internal/domain/aiusage"
)

func TestParseCachedInputAudioDefaultsToZero(t *testing.T) {
	book, err := Parse([]byte(`[
		{"provider":"openai","model":"gpt-realtime-2","input":4,"cached_input":0.4,"output":24,"input_audio":32,"output_audio":64}
	]`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	price := book[aiusage.PriceKey{Provider: aimodel.ProviderOpenAI, Model: "gpt-realtime-2"}]
	if price.CachedInputAudio != 0 {
		t.Fatalf("CachedInputAudio = %v, want 0 when absent from JSON", price.CachedInputAudio)
	}
}

func TestParseCachedInputAudioField(t *testing.T) {
	book, err := Parse([]byte(`[
		{"provider":"openai","model":"gpt-realtime-2","input":4,"cached_input":0.4,"cached_input_audio":0.5,"output":24,"input_audio":32,"output_audio":64}
	]`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	price := book[aiusage.PriceKey{Provider: aimodel.ProviderOpenAI, Model: "gpt-realtime-2"}]
	if price.CachedInputAudio != 0.5 {
		t.Fatalf("CachedInputAudio = %v, want 0.5", price.CachedInputAudio)
	}
}

func TestParseInvalidJSON(t *testing.T) {
	if _, err := Parse([]byte(`{not-json`)); err == nil {
		t.Fatal("expected parse error")
	}
}

func TestLoadEnvOverrideReplacesBook(t *testing.T) {
	t.Setenv("AI_MODEL_PRICES", `[{"provider":"openai","model":"env-only-model","input":9,"cached_input":0,"output":9,"input_audio":0,"output_audio":0}]`)
	book, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if _, ok := book[aiusage.PriceKey{Provider: aimodel.ProviderOpenAI, Model: "env-only-model"}]; !ok {
		t.Fatal("env override must replace embedded book")
	}
	if _, ok := book[aiusage.PriceKey{Provider: aimodel.ProviderOpenAI, Model: "gpt-5-mini"}]; ok {
		t.Fatal("env override must not keep embedded models")
	}
}
