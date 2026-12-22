package voices

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/fault"
)

func TestFamilyOf(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		provider aimodel.Provider
		model    string
		want     Family
	}{
		{"openai realtime", aimodel.ProviderOpenAI, "gpt-realtime-2.1", FamilyOpenAIRealtime},
		{"openai legacy realtime", aimodel.ProviderOpenAI, "gpt-4o-realtime-preview", FamilyOpenAIRealtime},
		{"openai live", aimodel.ProviderOpenAI, "gpt-live-1", FamilyOpenAILive},
		{"openai live case and space", aimodel.ProviderOpenAI, "  GPT-Live-1-mini ", FamilyOpenAILive},
		{"gemini", aimodel.ProviderGemini, "gemini-live-2.5-flash", FamilyGeminiLive},
		{"gemini named like gpt-live", aimodel.ProviderGemini, "gpt-live-1", FamilyGeminiLive},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got, err := FamilyOf(tt.provider, tt.model)
			if err != nil || got != tt.want {
				t.Fatalf("FamilyOf(%q, %q) = %q, %v; want %q", tt.provider, tt.model, got, err, tt.want)
			}
		})
	}

	if _, err := FamilyOf("anthropic", "x"); !errors.Is(err, fault.ErrValidation) {
		t.Fatalf("FamilyOf(unknown provider) err = %v", err)
	}
}

func TestVoicesForModel(t *testing.T) {
	t.Parallel()

	live := VoicesForModel(aimodel.ProviderOpenAI, "gpt-live-1")
	if want := []Voice{Marin, Cedar, Beacon, Cinder, Stone, Vesper}; !slices.Equal(live, want) {
		t.Fatalf("live voices = %v, want %v", live, want)
	}
	realtime := VoicesForModel(aimodel.ProviderOpenAI, "gpt-realtime-2.1")
	if want := []Voice{Alloy, Ash, Ballad, Coral, Echo, Sage, Shimmer, Verse, Marin, Cedar}; !slices.Equal(realtime, want) {
		t.Fatalf("realtime voices = %v, want %v", realtime, want)
	}
	gemini := VoicesForModel(aimodel.ProviderGemini, "gemini-live")
	if !slices.Equal(gemini, ByProvider(aimodel.ProviderGemini)) {
		t.Fatalf("gemini voices = %v", gemini)
	}
}

func TestEveryVoiceBelongsToAFamilyOfItsProvider(t *testing.T) {
	t.Parallel()

	for _, voice := range All() {
		provider, _ := ProviderOf(voice)
		found := false
		for family, voices := range familyVoices {
			if !slices.Contains(voices, voice) {
				continue
			}
			found = true
			if (family == FamilyGeminiLive) != (provider == aimodel.ProviderGemini) {
				t.Fatalf("voice %q of %q sits in family %q", voice, provider, family)
			}
		}
		if !found {
			t.Fatalf("voice %q belongs to no family", voice)
		}
	}
}

func TestAvailable(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name   string
		models VoiceModels
		want   []Voice
	}{
		{"nothing configured", VoiceModels{}, []Voice{}},
		{"live only", VoiceModels{OpenAI: "gpt-live-1"}, []Voice{Marin, Cedar, Beacon, Cinder, Stone, Vesper}},
		{"gemini only", VoiceModels{Gemini: "gemini-live"}, ByProvider(aimodel.ProviderGemini)},
		{
			"realtime and gemini",
			VoiceModels{OpenAI: "gpt-realtime-2.1", Gemini: "gemini-live"},
			append([]Voice{Alloy, Ash, Ballad, Coral, Echo, Sage, Shimmer, Verse, Marin, Cedar}, ByProvider(aimodel.ProviderGemini)...),
		},
		{"blank model is not configured", VoiceModels{OpenAI: "  "}, []Voice{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := Available(tt.models); !slices.Equal(got, tt.want) {
				t.Fatalf("Available(%+v) = %v, want %v", tt.models, got, tt.want)
			}
		})
	}
}

func TestCompatibleVoice(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		voice       Voice
		model       string
		want        Voice
		substituted bool
	}{
		{"supported realtime voice stays", Alloy, "gpt-realtime-2.1", Alloy, false},
		{"shared voice stays on live", Marin, "gpt-live-1", Marin, false},
		{"neutral realtime voice on live takes a neutral live voice", Alloy, "gpt-live-1", Beacon, true},
		{"feminine realtime voice on live becomes marin", Coral, "gpt-live-1", Marin, true},
		{"masculine realtime voice on live becomes cedar", Ash, "gpt-live-1", Cedar, true},
		{"neutral live voice on realtime takes a neutral realtime voice", Stone, "gpt-realtime-2.1", Alloy, true},
		{"gemini voice is never substituted", Kore, "gemini-live", Kore, false},
		{"empty model leaves the voice", Alloy, "", Alloy, false},
		{"unknown voice is left alone", Voice("nova"), "gpt-live-1", Voice("nova"), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got, substituted := CompatibleVoice(tt.voice, tt.model)
			if got != tt.want || substituted != tt.substituted {
				t.Fatalf("CompatibleVoice(%q, %q) = %q, %v; want %q, %v", tt.voice, tt.model, got, substituted, tt.want, tt.substituted)
			}
			if tt.substituted && !SupportedBy(got, tt.model) {
				t.Fatalf("substitute %q is not supported by %q", got, tt.model)
			}
		})
	}
}

func TestEnsureAvailableListsVoices(t *testing.T) {
	t.Parallel()

	available := Available(VoiceModels{OpenAI: "gpt-live-1"})
	if err := EnsureAvailable("marin", available); err != nil {
		t.Fatalf("EnsureAvailable(marin): %v", err)
	}
	err := EnsureAvailable("alloy", available)
	if !errors.Is(err, fault.ErrValidation) {
		t.Fatalf("EnsureAvailable(alloy) err = %v, want validation", err)
	}
	if !strings.Contains(err.Error(), "marin, cedar, beacon, cinder, stone, vesper") {
		t.Fatalf("error does not list available voices: %v", err)
	}
	if err := EnsureAvailable("alloy", nil); err == nil || !strings.Contains(err.Error(), "available voices: none") {
		t.Fatalf("EnsureAvailable(no voices) err = %v", err)
	}
}
