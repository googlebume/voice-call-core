package realtimevoice

import (
	"errors"
	"testing"

	"github.com/todo/sales-trainer/libs/aimodel"
	"github.com/todo/sales-trainer/libs/ddd"
)

func TestParseAcceptsEverySupportedVoice(t *testing.T) {
	t.Parallel()

	for _, voice := range All() {
		parsed, err := Parse(voice.String())
		if err != nil {
			t.Fatalf("Parse(%q): %v", voice, err)
		}
		if parsed != voice {
			t.Fatalf("Parse(%q) = %q", voice, parsed)
		}
	}
}

func TestParseTrimsSpace(t *testing.T) {
	t.Parallel()

	parsed, err := Parse("  marin  ")
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if parsed != Marin {
		t.Fatalf("parsed = %q", parsed)
	}
}

func TestParseRejectsUnknownVoice(t *testing.T) {
	t.Parallel()

	for _, value := range []string{"", "nova", "MARIN", "marin2"} {
		if _, err := Parse(value); !errors.Is(err, ddd.ErrValidation) {
			t.Fatalf("Parse(%q) err = %v, want validation error", value, err)
		}
	}
}

func TestAllReturnsCopy(t *testing.T) {
	t.Parallel()

	first := All()
	first[0] = "mutated"
	if All()[0] != Alloy {
		t.Fatal("All() must not expose the package slice")
	}
}

func TestDefaultIsSupported(t *testing.T) {
	t.Parallel()

	if !IsValid(Default.String()) {
		t.Fatalf("default voice %q is not in the roster", Default)
	}
}

func TestDefaultIsOpenAI(t *testing.T) {
	t.Parallel()

	provider, err := ProviderOf(Default)
	if err != nil {
		t.Fatalf("ProviderOf(Default): %v", err)
	}
	if provider != aimodel.ProviderOpenAI {
		t.Fatalf("ProviderOf(Default) = %q, want openai", provider)
	}
}

func TestProviderOfMatchesCatalogSplit(t *testing.T) {
	t.Parallel()

	openaiVoices := []Voice{Alloy, Ash, Ballad, Coral, Echo, Sage, Shimmer, Verse, Marin, Cedar, Beacon, Cinder, Stone, Vesper}
	geminiVoices := []Voice{Zephyr, Kore, Leda, Aoede, Puck, Charon, Fenrir, Orus}

	for _, voice := range openaiVoices {
		provider, err := ProviderOf(voice)
		if err != nil {
			t.Fatalf("ProviderOf(%q): %v", voice, err)
		}
		if provider != aimodel.ProviderOpenAI {
			t.Fatalf("ProviderOf(%q) = %q, want openai", voice, provider)
		}
	}
	for _, voice := range geminiVoices {
		provider, err := ProviderOf(voice)
		if err != nil {
			t.Fatalf("ProviderOf(%q): %v", voice, err)
		}
		if provider != aimodel.ProviderGemini {
			t.Fatalf("ProviderOf(%q) = %q, want gemini", voice, provider)
		}
	}
}

func TestProviderOfRejectsUnknownVoice(t *testing.T) {
	t.Parallel()

	if _, err := ProviderOf("nova"); !errors.Is(err, ddd.ErrValidation) {
		t.Fatalf("ProviderOf(%q) err = %v, want validation error", "nova", err)
	}
}

func TestToneOfCoversEveryVoice(t *testing.T) {
	t.Parallel()

	for _, voice := range All() {
		if _, err := ToneOf(voice); err != nil {
			t.Fatalf("ToneOf(%q): %v", voice, err)
		}
	}
}

func TestToneOfRejectsUnknownVoice(t *testing.T) {
	t.Parallel()

	if _, err := ToneOf("nova"); !errors.Is(err, ddd.ErrValidation) {
		t.Fatalf("ToneOf(%q) err = %v, want validation error", "nova", err)
	}
}

func TestByProviderPartitionsTheCatalog(t *testing.T) {
	t.Parallel()

	openai := ByProvider(aimodel.ProviderOpenAI)
	gemini := ByProvider(aimodel.ProviderGemini)

	if len(openai)+len(gemini) != len(All()) {
		t.Fatalf("len(openai)+len(gemini) = %d, want %d", len(openai)+len(gemini), len(All()))
	}
	for _, voice := range openai {
		provider, err := ProviderOf(voice)
		if err != nil || provider != aimodel.ProviderOpenAI {
			t.Fatalf("ByProvider(openai) returned %q with provider %q", voice, provider)
		}
	}
	for _, voice := range gemini {
		provider, err := ProviderOf(voice)
		if err != nil || provider != aimodel.ProviderGemini {
			t.Fatalf("ByProvider(gemini) returned %q with provider %q", voice, provider)
		}
	}
}

// TestCatalogSizeMatchesTsContract - розбіжність між Go і TS каталогом голосів
// це баг (README, етап 01 §8): цей тест ловить дрейф довжини набору.
func TestCatalogSizeMatchesTsContract(t *testing.T) {
	t.Parallel()

	if len(All()) != AllVoicesCount {
		t.Fatalf("len(All()) = %d, want %d (packages/api-contracts/src/voice.ts REALTIME_VOICES)", len(All()), AllVoicesCount)
	}
}
