package voices

import (
	"fmt"
	"slices"
	"strings"

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/fault"
)

type Voice string

const (
	Alloy   Voice = "alloy"
	Ash     Voice = "ash"
	Ballad  Voice = "ballad"
	Coral   Voice = "coral"
	Echo    Voice = "echo"
	Sage    Voice = "sage"
	Shimmer Voice = "shimmer"
	Verse   Voice = "verse"
	Marin   Voice = "marin"
	Cedar   Voice = "cedar"

	// GPT-Live only (gpt-live-*); OpenAI does not document their gender, so the tone is neutral.
	Beacon Voice = "beacon"
	Cinder Voice = "cinder"
	Stone  Voice = "stone"
	Vesper Voice = "vesper"

	Zephyr Voice = "Zephyr"
	Kore   Voice = "Kore"
	Leda   Voice = "Leda"
	Aoede  Voice = "Aoede"
	Puck   Voice = "Puck"
	Charon Voice = "Charon"
	Fenrir Voice = "Fenrir"
	Orus   Voice = "Orus"
)

// Default is used when a session names no voice.
const Default = Marin

// Tone groups voices for a picker and drives the fallback in CompatibleVoice.
type Tone string

const (
	ToneFeminine  Tone = "feminine"
	ToneMasculine Tone = "masculine"
	ToneNeutral   Tone = "neutral"
)

var all = []Voice{
	Alloy, Ash, Ballad, Coral, Echo, Sage, Shimmer, Verse, Marin, Cedar,
	Beacon, Cinder, Stone, Vesper,
	Zephyr, Kore, Leda, Aoede, Puck, Charon, Fenrir, Orus,
}

// AllVoicesCount is the catalog size.
const AllVoicesCount = 22

var voiceProvider = map[Voice]aimodel.Provider{
	Alloy:   aimodel.ProviderOpenAI,
	Ash:     aimodel.ProviderOpenAI,
	Ballad:  aimodel.ProviderOpenAI,
	Coral:   aimodel.ProviderOpenAI,
	Echo:    aimodel.ProviderOpenAI,
	Sage:    aimodel.ProviderOpenAI,
	Shimmer: aimodel.ProviderOpenAI,
	Verse:   aimodel.ProviderOpenAI,
	Marin:   aimodel.ProviderOpenAI,
	Cedar:   aimodel.ProviderOpenAI,
	Beacon:  aimodel.ProviderOpenAI,
	Cinder:  aimodel.ProviderOpenAI,
	Stone:   aimodel.ProviderOpenAI,
	Vesper:  aimodel.ProviderOpenAI,
	Zephyr:  aimodel.ProviderGemini,
	Kore:    aimodel.ProviderGemini,
	Leda:    aimodel.ProviderGemini,
	Aoede:   aimodel.ProviderGemini,
	Puck:    aimodel.ProviderGemini,
	Charon:  aimodel.ProviderGemini,
	Fenrir:  aimodel.ProviderGemini,
	Orus:    aimodel.ProviderGemini,
}

var voiceTone = map[Voice]Tone{
	Alloy:   ToneNeutral,
	Ash:     ToneMasculine,
	Ballad:  ToneMasculine,
	Coral:   ToneFeminine,
	Echo:    ToneMasculine,
	Sage:    ToneFeminine,
	Shimmer: ToneFeminine,
	Verse:   ToneMasculine,
	Marin:   ToneFeminine,
	Cedar:   ToneMasculine,
	Beacon:  ToneNeutral,
	Cinder:  ToneNeutral,
	Stone:   ToneNeutral,
	Vesper:  ToneNeutral,
	Zephyr:  ToneFeminine,
	Kore:    ToneFeminine,
	Leda:    ToneFeminine,
	Aoede:   ToneFeminine,
	Puck:    ToneMasculine,
	Charon:  ToneMasculine,
	Fenrir:  ToneMasculine,
	Orus:    ToneMasculine,
}

func All() []Voice {
	return slices.Clone(all)
}

func IsValid(value string) bool {
	return slices.Contains(all, Voice(strings.TrimSpace(value)))
}

func Parse(value string) (Voice, error) {
	trimmed := strings.TrimSpace(value)
	if !IsValid(trimmed) {
		return "", fmt.Errorf("%w: %q is not a supported realtime voice", fault.ErrValidation, value)
	}
	return Voice(trimmed), nil
}

func (v Voice) String() string {
	return string(v)
}

// ProviderOf returns the provider whose realtime sessions speak with this voice.
func ProviderOf(voice Voice) (aimodel.Provider, error) {
	provider, ok := voiceProvider[voice]
	if !ok {
		return "", fmt.Errorf("%w: %q is not a supported realtime voice", fault.ErrValidation, voice)
	}
	return provider, nil
}

func ToneOf(voice Voice) (Tone, error) {
	tone, ok := voiceTone[voice]
	if !ok {
		return "", fmt.Errorf("%w: %q is not a supported realtime voice", fault.ErrValidation, voice)
	}
	return tone, nil
}

// ByProvider lists the voices of one provider in catalog order.
func ByProvider(provider aimodel.Provider) []Voice {
	matched := make([]Voice, 0, len(all))
	for _, voice := range all {
		if voiceProvider[voice] == provider {
			matched = append(matched, voice)
		}
	}
	return matched
}
