package realtimevoice

import (
	"fmt"
	"slices"
	"strings"

	"github.com/todo/sales-trainer/libs/aimodel"
	"github.com/todo/sales-trainer/libs/ddd"
)

// Family - набір голосів, який розуміє конкретна голосова модель. Провайдер сам по собі
// цього не визначає: OpenAI Realtime і GPT-Live мають різні голоси.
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

// Голоси, якими заміняємо несумісний голос тієї ж статі: marin і cedar є в обох сім'ях OpenAI.
var preferredByTone = map[Tone]Voice{
	ToneFeminine:  Marin,
	ToneMasculine: Cedar,
}

// FamilyOf - сім'я голосів для пари провайдер/модель.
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
		return "", fmt.Errorf("%w: %q is not a supported voice provider", ddd.ErrValidation, provider)
	}
}

// VoicesForModel - голоси, які підтримує модель, у порядку каталогу.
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

// VoiceModels - ефективні голосові моделі організації (або платформи) по провайдерах.
// Порожня модель означає, що провайдер не налаштований і голосів не дає.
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

// Available - голоси, доступні з такими моделями, у порядку каталогу.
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

// SupportedBy - чи може модель свого провайдера говорити цим голосом.
func SupportedBy(voice Voice, model string) bool {
	provider, err := ProviderOf(voice)
	if err != nil {
		return false
	}
	return slices.Contains(VoicesForModel(provider, model), voice)
}

// CompatibleVoice повертає голос, яким модель реально може говорити: сам voice, якщо модель
// його підтримує, інакше детерміновану заміну тієї ж сім'ї й статі (marin для жіночого,
// cedar для чоловічого, далі перший того ж тону), а без такої - голос сім'ї за замовчуванням.
// Порожня модель або невідомий голос лишають voice без змін: вибрати нема з чого.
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

// EnsureAvailable перевіряє, що голос є серед доступних; помилка перелічує доступні голоси.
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
		ddd.ErrValidation, trimmed, list,
	)
}
