package realtimevoice

import (
	"fmt"
	"slices"
	"strings"

	"github.com/todo/sales-trainer/libs/aimodel"
	"github.com/todo/sales-trainer/libs/ddd"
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

	// Голоси лише GPT-Live (gpt-live-*); стать OpenAI не документує, тому тон нейтральний.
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

// Default лишається OpenAI-голосом - чистий стенд без налаштувань поводиться,
// як і до появи Gemini.
const Default = Marin

// Tone - стать голосу для групування у VoicePicker (README Р7).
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

// AllVoicesCount - кількість голосів у каталозі; той самий контракт, що й
// packages/api-contracts/src/voice.ts REALTIME_VOICES. Розбіжність - баг,
// зафіксовано TestCatalogSizeMatchesTsContract.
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
		return "", fmt.Errorf("%w: %q is not a supported realtime voice", ddd.ErrValidation, value)
	}
	return Voice(trimmed), nil
}

func (v Voice) String() string {
	return string(v)
}

// ProviderOf - провайдер realtime-сесії, у якій цей голос доступний. Саме він
// визначає, на якому провайдері піде розмова (README Р4).
func ProviderOf(voice Voice) (aimodel.Provider, error) {
	provider, ok := voiceProvider[voice]
	if !ok {
		return "", fmt.Errorf("%w: %q is not a supported realtime voice", ddd.ErrValidation, voice)
	}
	return provider, nil
}

func ToneOf(voice Voice) (Tone, error) {
	tone, ok := voiceTone[voice]
	if !ok {
		return "", fmt.Errorf("%w: %q is not a supported realtime voice", ddd.ErrValidation, voice)
	}
	return tone, nil
}

// ByProvider - голоси одного провайдера, у порядку каталогу.
func ByProvider(provider aimodel.Provider) []Voice {
	matched := make([]Voice, 0, len(all))
	for _, voice := range all {
		if voiceProvider[voice] == provider {
			matched = append(matched, voice)
		}
	}
	return matched
}
