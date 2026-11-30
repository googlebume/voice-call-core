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

func TestEmbeddedRealtimeVoicePrices(t *testing.T) {
	t.Setenv("AI_MODEL_PRICES", "")
	book, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	tests := []struct {
		name     string
		provider aimodel.Provider
		model    string
		want     aiusage.Price
	}{
		{"gpt-realtime-2.1", aimodel.ProviderOpenAI, "gpt-realtime-2.1", aiusage.Price{Input: 4, CachedInput: 0.4, InputAudio: 32, CachedInputAudio: 0.4, Output: 24, OutputAudio: 64}},
		{"gpt-realtime-2.1-mini", aimodel.ProviderOpenAI, "gpt-realtime-2.1-mini", aiusage.Price{Input: 0.6, CachedInput: 0.06, InputAudio: 10, CachedInputAudio: 0.3, Output: 2.4, OutputAudio: 20}},
		{"gpt-realtime", aimodel.ProviderOpenAI, "gpt-realtime", aiusage.Price{Input: 4, CachedInput: 0.4, InputAudio: 32, CachedInputAudio: 0.4, Output: 16, OutputAudio: 64}},
		{"gpt-realtime-1.5", aimodel.ProviderOpenAI, "gpt-realtime-1.5", aiusage.Price{Input: 4, CachedInput: 0.4, InputAudio: 32, CachedInputAudio: 0.4, Output: 16, OutputAudio: 64}},
		{"gpt-realtime snapshot", aimodel.ProviderOpenAI, "gpt-realtime-2025-08-28", aiusage.Price{Input: 4, CachedInput: 0.4, InputAudio: 32, CachedInputAudio: 0.4, Output: 16, OutputAudio: 64}},
		{"gpt-6-luna", aimodel.ProviderOpenAI, "gpt-6-luna", aiusage.Price{Input: 0.1, CachedInput: 0.01, Output: 0.5, WebSearchPerCall: 0.01, HasWebSearchPerCall: true}},
		{"gpt-live-1 per minute", aimodel.ProviderOpenAI, "gpt-live-1", aiusage.Price{AudioPerMinute: 0.05, HasAudioPerMinute: true}},
		{"gpt-5.6-luna live backend", aimodel.ProviderOpenAI, "gpt-5.6-luna", aiusage.Price{Input: 0.2, CachedInput: 0.02, Output: 1.2, WebSearchPerCall: 0.01, HasWebSearchPerCall: true}},
		{"gemini-3.8-live", aimodel.ProviderGemini, "gemini-3.8-live", aiusage.Price{Input: 0.75, InputAudio: 3, Output: 4.5, OutputAudio: 12}},
		{"gemini-3.8-live-extended-thinking", aimodel.ProviderGemini, "gemini-3.8-live-extended-thinking", aiusage.Price{Input: 0.75, InputAudio: 3, Output: 4.5, OutputAudio: 12}},
		{"gemini-3.1-flash-live-preview", aimodel.ProviderGemini, "gemini-3.1-flash-live-preview", aiusage.Price{Input: 0.75, InputAudio: 3, Output: 4.5, OutputAudio: 12}},
		{"gemini-2.5-flash-native-audio-preview-12-2025", aimodel.ProviderGemini, "gemini-2.5-flash-native-audio-preview-12-2025", aiusage.Price{Input: 0.5, InputAudio: 3, Output: 2, OutputAudio: 12}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := book.PriceOf(tt.provider, tt.model)
			if !ok {
				t.Fatalf("no price for %s/%s", tt.provider, tt.model)
			}
			if got != tt.want {
				t.Fatalf("price = %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestParseAudioPerMinute(t *testing.T) {
	book, err := Parse([]byte(`[{"provider":"openai","model":"gpt-live-1","audio_per_minute":0.05},{"provider":"openai","model":"gpt-5-mini","input":0.25}]`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	live := book[aiusage.PriceKey{Provider: aimodel.ProviderOpenAI, Model: "gpt-live-1"}]
	if !live.HasAudioPerMinute || live.AudioPerMinute != 0.05 {
		t.Fatalf("gpt-live-1 = %+v, want 0.05 per minute", live)
	}
	if book[aiusage.PriceKey{Provider: aimodel.ProviderOpenAI, Model: "gpt-5-mini"}].HasAudioPerMinute {
		t.Fatal("a token-only price must not have a per-minute tariff")
	}
	if _, err := Parse([]byte(`[{"provider":"openai","model":"gpt-live-1","audio_per_minute":-1}]`)); err == nil {
		t.Fatal("expected error for a negative audio_per_minute")
	}
}

func TestParseWebSearchPerCall(t *testing.T) {
	book, err := Parse([]byte(`[{"provider":"openai","model":"gpt-5-mini","input":0.25,"web_search_per_call":0.01},{"provider":"openai","model":"gpt-4o-mini","input":0.15}]`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	mini := book[aiusage.PriceKey{Provider: aimodel.ProviderOpenAI, Model: "gpt-5-mini"}]
	if !mini.HasWebSearchPerCall || mini.WebSearchPerCall != 0.01 {
		t.Fatalf("gpt-5-mini = %+v, want 0.01 per web search call", mini)
	}
	if book[aiusage.PriceKey{Provider: aimodel.ProviderOpenAI, Model: "gpt-4o-mini"}].HasWebSearchPerCall {
		t.Fatal("a price without web_search_per_call must not have a web search tariff")
	}
	if _, err := Parse([]byte(`[{"provider":"openai","model":"gpt-5-mini","web_search_per_call":-0.01}]`)); err == nil {
		t.Fatal("expected error for a negative web_search_per_call")
	}
}

func TestEmbeddedCourseGenerationDefaultHasWebSearchPrice(t *testing.T) {
	t.Setenv("AI_MODEL_PRICES", "")
	book, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	price, ok := book.PriceOf(aimodel.ProviderOpenAI, "gpt-5-mini")
	if !ok || !price.HasWebSearchPerCall || price.WebSearchPerCall != 0.01 {
		t.Fatalf("gpt-5-mini = %+v, %v; want 0.01 USD per web search call", price, ok)
	}
}

func TestParseAliases(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		wantErr bool
	}{
		{"alias shares price", `[{"provider":"gemini","model":"gemini-3.8-live","input":3,"output":12,"aliases":["gemini-3.8-live-latest"]}]`, false},
		{"alias collides with row", `[{"provider":"openai","model":"gpt-4o","input":1,"output":1,"aliases":["gpt-4o-x"]},{"provider":"openai","model":"gpt-4o-x","input":2,"output":2}]`, true},
		{"invalid alias", `[{"provider":"openai","model":"gpt-4o","input":1,"output":1,"aliases":[""]}]`, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			book, err := Parse([]byte(tt.raw))
			if (err != nil) != tt.wantErr {
				t.Fatalf("Parse err = %v, wantErr %v", err, tt.wantErr)
			}
			if tt.wantErr {
				return
			}
			alias, ok := book.PriceOf(aimodel.ProviderGemini, "gemini-3.8-live-latest")
			if !ok || alias.Input != 3 {
				t.Fatalf("alias price = %+v, %v", alias, ok)
			}
		})
	}
}
