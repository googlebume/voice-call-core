package voices

import (
	"fmt"
	"slices"
	"strings"

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/fault"
)

// Family is the voice set one kind of model understands. The provider alone does not decide it:
// OpenAI Realtime and GPT-Live have different voices.
type Family string

const (
	FamilyOpenAIRealtime Family = "openai_realtime"
	FamilyOpenAILive     Family = "openai_live"
	FamilyGeminiLive     Family = "gemini_live"
)

var familyVoices = map[Family][]Voice{
	FamilyOpenAIRealtime: {Alloy, Ash, Ballad, Coral, Echo, Sage, Shimmer, Verse, Marin, Cedar},
	FamilyOpenAILive:     {Beacon, Cedar, Cinder, Marin, Stone, Vesper},
	FamilyGeminiLive:     {Zephyr, Kore, Leda, Aoede, Puck, Charon, Fenrir, Orus},
}

// Replacements for an incompatible voice of the same tone: both OpenAI families have them.
var preferredByTone = map[Tone]Voice{
	ToneFeminine:  Marin,
	ToneMasculine: Cedar,
}

// FamilyOf returns the voice family of a provider and model pair.
func FamilyOf(provider aimodel.Provider, model string) (Family, error) {
	switch provider {
	case aimodel.ProviderOpenAI:
		if aimodel.IsGPTLiveModel(model) {
			return FamilyOpenAILive, nil
		}
		return FamilyOpenAIRealtime, nil
	case aimodel.ProviderGemini:
		return FamilyGeminiLive, nil
	default:
		return "", fmt.Errorf("%w: %q is not a supported voice provider", fault.ErrValidation, provider)
	}
}

// VoicesForModel lists the voices a model supports, in catalog order.
func VoicesForModel(provider aimodel.Provider, model string) []Voice {
	family, err := FamilyOf(provider, model)
	if err != nil {
		return nil
	}
	supported := familyVoices[family]
	out := make([]Voice, 0, len(supported))
	for _, voice := range all {
		if slices.Contains(supported, voice) {
			out = append(out, voice)
		}
	}
	return out
}

// VoiceModels are the voice models in use per provider; an empty model means the provider is not
// configured and gives no voices.
type VoiceModels struct {
	OpenAI string
	Gemini string
}

func (m VoiceModels) modelFor(provider aimodel.Provider) string {
	switch provider {
	case aimodel.ProviderOpenAI:
		return strings.TrimSpace(m.OpenAI)
	case aimodel.ProviderGemini:
		return strings.TrimSpace(m.Gemini)
	default:
		return ""
	}
}

// Available lists the voices these models can speak with, in catalog order.
func Available(models VoiceModels) []Voice {
	out := make([]Voice, 0, len(all))
	for _, voice := range all {
		provider := voiceProvider[voice]
		model := models.modelFor(provider)
		if model == "" {
			continue
		}
		if slices.Contains(VoicesForModel(provider, model), voice) {
			out = append(out, voice)
		}
	}
	return out
}

// SupportedBy reports whether a model of the voice's own provider can speak with it.
func SupportedBy(voice Voice, model string) bool {
	provider, err := ProviderOf(voice)
	if err != nil {
		return false
	}
	return slices.Contains(VoicesForModel(provider, model), voice)
}

// CompatibleVoice returns a voice the model can really speak with: the voice itself, else a fixed
// replacement of the same tone, else the family default. An empty model or an unknown voice leaves
// the voice as is.
func CompatibleVoice(voice Voice, model string) (Voice, bool) {
	provider, err := ProviderOf(voice)
	if err != nil || strings.TrimSpace(model) == "" {
		return voice, false
	}
	candidates := VoicesForModel(provider, model)
	if len(candidates) == 0 || slices.Contains(candidates, voice) {
		return voice, false
	}
	tone := voiceTone[voice]
	if preferred, ok := preferredByTone[tone]; ok && slices.Contains(candidates, preferred) {
		return preferred, true
	}
	for _, candidate := range candidates {
		if voiceTone[candidate] == tone {
			return candidate, true
		}
	}
	if slices.Contains(candidates, Default) {
		return Default, true
	}
	return candidates[0], true
}

// EnsureAvailable checks the voice against the available ones; the error lists them.
func EnsureAvailable(voice string, available []Voice) error {
	trimmed := strings.TrimSpace(voice)
	if slices.Contains(available, Voice(trimmed)) {
		return nil
	}
	names := make([]string, 0, len(available))
	for _, item := range available {
		names = append(names, item.String())
	}
	list := strings.Join(names, ", ")
	if list == "" {
		list = "none"
	}
	return fmt.Errorf(
		"%w: realtime_voice %q is not available for the selected voice models; available voices: %s",
		fault.ErrValidation, trimmed, list,
	)
}
