// Package session is the life of one voice session: who talks, with which model, how long, and
// what state it is in. It does no I/O; time always comes as a parameter.
package session

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/voices"
)

type (
	Profile      string
	Channel      string
	Status       string
	EndReason    string
	GreetingMode string
)

const (
	// ProfileAssistant answers the person and helps them.
	ProfileAssistant Profile = "assistant"
	// ProfileCounterpart plays the other side of a conversation: objects, may refuse and hang up.
	ProfileCounterpart Profile = "counterpart"
	// ProfileInterview asks questions until it knows enough; leaving ends the session at once.
	ProfileInterview Profile = "interview"

	ChannelBrowser Channel = "browser"
	ChannelPhone   Channel = "phone"
	// ChannelLineCheck is a short phone call that only proves the line works.
	ChannelLineCheck Channel = "line_check"

	StatusPending Status = "pending"
	StatusActive  Status = "active"
	StatusPaused  Status = "paused"
	StatusEnded   Status = "ended"
	StatusFailed  Status = "failed"

	EndUserHangup  EndReason = "user_hangup"
	EndAgentHangup EndReason = "agent_hangup"
	EndTimeout     EndReason = "timeout"
	EndError       EndReason = "error"

	GreetingAgentFirst GreetingMode = "agent_first"
	GreetingUserFirst  GreetingMode = "user_first"

	OutcomeTimeout = "timeout"

	externalIDMax       = 128
	participantNameMax  = 128
	systemPromptMax     = 200_000
	metadataEntriesMax  = 50
	metadataValueMax    = 1000
	outcomesMax         = 12
	outcomeDescMax      = 300
	DurationMinSeconds  = 30
	DurationMaxSeconds  = 4 * 3600
	defaultTemperature  = 0.8
	defaultVADSilenceMs = 500
	defaultVADPrefixMs  = 300
)

// Outcome is a way the agent may end the call; Description tells the model when.
type Outcome struct {
	ID          string `json:"id"`
	Description string `json:"description"`
}

var (
	outcomeID = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)
	localeID  = regexp.MustCompile(`^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$`)
	idChars   = regexp.MustCompile(`^[^\s\x00-\x1f]+$`)
)

// Voice is which model talks and how.
type Voice struct {
	Provider        aimodel.Provider `json:"provider,omitempty" gorm:"column:provider"`
	Model           string           `json:"model,omitempty" gorm:"column:model"`
	Voice           string           `json:"voice,omitempty" gorm:"column:voice"`
	TranscribeModel string           `json:"transcribe_model,omitempty" gorm:"column:transcribe_model"`
	// BackendModel is the text model GPT-Live thinks with; empty for every other model.
	BackendModel       string  `json:"backend_model,omitempty" gorm:"column:backend_model"`
	BackendEffort      string  `json:"backend_reasoning_effort,omitempty" gorm:"column:backend_effort"`
	Speed              float64 `json:"speed,omitempty" gorm:"column:speed"`
	Temperature        float64 `json:"temperature,omitempty" gorm:"column:temperature"`
	VADSilenceMs       int     `json:"vad_silence_ms,omitempty" gorm:"column:vad_silence_ms"`
	VADPrefixPaddingMs int     `json:"vad_prefix_padding_ms,omitempty" gorm:"column:vad_prefix_padding_ms"`
}

// VoiceDefaults are the models used when a session names none.
type VoiceDefaults struct {
	Provider         aimodel.Provider
	Models           map[aimodel.Provider]string
	TranscribeModels map[aimodel.Provider]string
	Voices           map[aimodel.Provider]string
	BackendModel     string
	BackendEffort    string
}

// Resolve fills what is missing and makes the parts fit each other: a known voice decides the
// provider, and a voice the model cannot speak with is replaced by one of the same tone.
func (v Voice) Resolve(defaults VoiceDefaults) (Voice, error) {
	v.Voice = strings.TrimSpace(v.Voice)
	if v.Provider == "" {
		v.Provider = defaults.Provider
		if provider, err := voices.ProviderOf(voices.Voice(v.Voice)); err == nil {
			v.Provider = provider
		}
	}
	provider, err := aimodel.ParseProvider(string(v.Provider))
	if err != nil {
		return Voice{}, err
	}
	v.Provider = provider
	if v.Model == "" {
		v.Model = defaults.Models[provider]
	}
	if v.Model, err = aimodel.ValidateModelID(v.Model); err != nil {
		return Voice{}, fmt.Errorf("voice model of %s: %w", provider, err)
	}
	if v.Voice == "" {
		v.Voice = defaults.Voices[provider]
	}
	if aimodel.IsBuiltinProvider(string(provider)) {
		owner, err := voices.ProviderOf(voices.Voice(v.Voice))
		if err != nil {
			return Voice{}, err
		}
		if owner != provider {
			return Voice{}, fmt.Errorf("%w: voice %q belongs to %s, not to %s", fault.ErrValidation, v.Voice, owner, provider)
		}
		compatible, _ := voices.CompatibleVoice(voices.Voice(v.Voice), v.Model)
		v.Voice = compatible.String()
	} else if v.Voice == "" || utf8.RuneCountInString(v.Voice) > 128 {
		return Voice{}, fmt.Errorf("%w: a voice name of 1 to 128 characters is required", fault.ErrValidation)
	}
	if v.TranscribeModel == "" {
		v.TranscribeModel = defaults.TranscribeModels[provider]
	}
	if provider == aimodel.ProviderOpenAI && aimodel.IsGPTLiveModel(v.Model) {
		if v.BackendModel == "" {
			v.BackendModel, v.BackendEffort = defaults.BackendModel, defaults.BackendEffort
		}
		if v.BackendModel, err = aimodel.ValidateModelID(v.BackendModel); err != nil {
			return Voice{}, fmt.Errorf("GPT-Live needs backend_model: %w", err)
		}
		if v.BackendEffort != "" && !aimodel.IsValidReasoningEffort(v.BackendEffort) {
			return Voice{}, fmt.Errorf("%w: backend_reasoning_effort %q is unknown", fault.ErrValidation, v.BackendEffort)
		}
	} else {
		v.BackendModel, v.BackendEffort = "", ""
	}
	if v.Speed == 0 {
		v.Speed = voices.DefaultSpeed
	}
	if v.Speed, err = voices.ParseSpeed(v.Speed); err != nil {
		return Voice{}, err
	}
	if v.Temperature == 0 {
		v.Temperature = defaultTemperature
	}
	if v.Temperature < 0 || v.Temperature > 2 {
		return Voice{}, fmt.Errorf("%w: temperature must be between 0 and 2", fault.ErrValidation)
	}
	if v.VADSilenceMs == 0 {
		v.VADSilenceMs = defaultVADSilenceMs
	}
	if v.VADSilenceMs < 100 || v.VADSilenceMs > 2000 {
		return Voice{}, fmt.Errorf("%w: vad_silence_ms must be between 100 and 2000", fault.ErrValidation)
	}
	if v.VADPrefixPaddingMs == 0 {
		v.VADPrefixPaddingMs = defaultVADPrefixMs
	}
	if v.VADPrefixPaddingMs < 0 || v.VADPrefixPaddingMs > 2000 {
		return Voice{}, fmt.Errorf("%w: vad_prefix_padding_ms must be between 0 and 2000", fault.ErrValidation)
	}
	return v, nil
}

// Session is one conversation. It outlives the agent's LiveKit job: a person may leave the room,
// the job ends, and the session waits for them until its deadline.
type Session struct {
	ID              uuid.UUID `gorm:"primaryKey"`
	TenantID        string
	UserID          string
	CallID          *uuid.UUID
	Profile         Profile
	Channel         Channel
	Status          Status
	ParticipantName string
	Locale          string
	FollowLanguage  bool
	Greeting        GreetingMode
	SystemPrompt    string
	PromptID        string
	Voice           Voice `gorm:"embedded"`
	Room            string
	Identity        string
	KnowledgeIDs    []string          `gorm:"serializer:json"`
	Outcomes        []Outcome         `gorm:"serializer:json"`
	Metadata        map[string]string `gorm:"serializer:json"`
	RecordingWanted bool

	// DurationLimitSeconds is what the person is told; HardLimitSeconds is when the server closes
	// the session. Closing decides the difference.
	DurationLimitSeconds int
	HardLimitSeconds     int
	Closing              Closing
	SoftMinSeconds       int
	SoftMaxSeconds       int

	StartedAt    *time.Time
	EndedAt      *time.Time
	EndReason    EndReason
	Outcome      string
	AgentReadyAt *time.Time

	// A pause freezes the deadline: the person pressed the button and stayed. Being away does not:
	// they left the room, and an abandoned session must not live forever.
	PausedAt      *time.Time
	PausedTotalMs int64
	AwaySince     *time.Time
	AwayTotalMs   int64
	ResumeCount   int
	LastResumedAt *time.Time

	EgressID            string
	RecordingStatus     RecordingStatus
	RecordingKey        string
	RecordingMime       string
	RecordingDurationMs int64
	RecordingBytes      int64
	RecordingError      string

	CreatedAt time.Time
	UpdatedAt time.Time
}

func (Session) TableName() string { return "voice_core.sessions" }

type Params struct {
	TenantID, UserID string
	CallID           *uuid.UUID
	Profile          Profile
	Channel          Channel
	ParticipantName  string
	Locale           string
	FollowLanguage   bool
	Greeting         GreetingMode
	SystemPrompt     string
	PromptID         string
	Voice            Voice // already resolved
	KnowledgeIDs     []string
	Outcomes         []Outcome
	Metadata         map[string]string
	RecordingWanted  bool
	DurationLimit    int
	Closing          Closing
	SoftMin, SoftMax int
	Now              time.Time
}

func New(p Params) (*Session, error) {
	invalid := func(format string, args ...any) (*Session, error) {
		return nil, fmt.Errorf("%w: "+format, append([]any{fault.ErrValidation}, args...)...)
	}
	if err := ValidateExternalID("tenant_id", p.TenantID); err != nil {
		return nil, err
	}
	if err := ValidateExternalID("user_id", p.UserID); err != nil {
		return nil, err
	}
	p.Profile = orDefault(p.Profile, ProfileAssistant)
	p.Channel = orDefault(p.Channel, ChannelBrowser)
	p.Greeting = orDefault(p.Greeting, GreetingAgentFirst)
	p.Locale = orDefault(strings.TrimSpace(p.Locale), "en")
	if !slices.Contains([]Profile{ProfileAssistant, ProfileCounterpart, ProfileInterview}, p.Profile) {
		return invalid("profile must be assistant, counterpart or interview")
	}
	if !slices.Contains([]Channel{ChannelBrowser, ChannelPhone, ChannelLineCheck}, p.Channel) {
		return invalid("channel must be browser, phone or line_check")
	}
	if (p.CallID != nil) == (p.Channel == ChannelBrowser) {
		return invalid("a call id goes with a phone channel and only with it")
	}
	if p.Greeting != GreetingAgentFirst && p.Greeting != GreetingUserFirst {
		return invalid("greeting must be agent_first or user_first")
	}
	if !localeID.MatchString(p.Locale) {
		return invalid("locale %q is not a language tag", p.Locale)
	}
	if utf8.RuneCountInString(p.ParticipantName) > participantNameMax {
		return invalid("participant_name must be at most %d characters", participantNameMax)
	}
	if strings.TrimSpace(p.SystemPrompt) == "" {
		return invalid("a system prompt is required")
	}
	if len(p.SystemPrompt) > systemPromptMax {
		return invalid("the system prompt must be at most %d bytes", systemPromptMax)
	}
	if p.DurationLimit < DurationMinSeconds || p.DurationLimit > DurationMaxSeconds {
		return invalid("duration_limit_seconds must be between %d and %d", DurationMinSeconds, DurationMaxSeconds)
	}
	if p.SoftMin < 0 || p.SoftMax < p.SoftMin {
		return invalid("soft_max_seconds must not be less than soft_min_seconds")
	}
	if p.Closing == "" {
		p.Closing = DefaultClosing(p.Profile, p.Channel)
	}
	if !p.Closing.valid() {
		return invalid("closing must be ceiling, planned or exact")
	}
	if err := validateOutcomes(p.Outcomes); err != nil {
		return nil, err
	}
	if err := ValidateMetadata(p.Metadata); err != nil {
		return nil, err
	}
	if len(p.KnowledgeIDs) > 50 {
		return invalid("at most 50 knowledge ids are allowed")
	}
	if p.Now.IsZero() {
		return invalid("now is required")
	}
	now := p.Now.UTC()
	id := uuid.New()
	return &Session{
		ID: id, TenantID: p.TenantID, UserID: p.UserID, CallID: p.CallID,
		Profile: p.Profile, Channel: p.Channel, Status: StatusPending,
		ParticipantName: p.ParticipantName, Locale: p.Locale, FollowLanguage: p.FollowLanguage, Greeting: p.Greeting,
		SystemPrompt: p.SystemPrompt, PromptID: p.PromptID, Voice: p.Voice,
		Room: livekit.RoomName(string(p.Channel), id), Identity: livekit.ParticipantIdentity(p.UserID, id),
		KnowledgeIDs: slices.Clone(p.KnowledgeIDs), Outcomes: slices.Clone(p.Outcomes), Metadata: p.Metadata,
		RecordingWanted: p.RecordingWanted && p.Channel != ChannelLineCheck, RecordingStatus: RecordingNone,
		DurationLimitSeconds: p.DurationLimit, HardLimitSeconds: p.Closing.HardLimit(p.DurationLimit), Closing: p.Closing,
		SoftMinSeconds: p.SoftMin, SoftMaxSeconds: p.SoftMax,
		CreatedAt: now, UpdatedAt: now,
	}, nil
}

// ValidateExternalID checks an id that belongs to the host: any 1..128 characters without spaces.
func ValidateExternalID(field, value string) error {
	if len(value) > externalIDMax || !idChars.MatchString(value) {
		return fmt.Errorf("%w: %s must be 1 to %d characters without spaces", fault.ErrValidation, field, externalIDMax)
	}
	return nil
}

func ValidateMetadata(metadata map[string]string) error {
	if len(metadata) > metadataEntriesMax {
		return fmt.Errorf("%w: at most %d metadata entries are allowed", fault.ErrValidation, metadataEntriesMax)
	}
	for key, value := range metadata {
		if key == "" || len(key) > 64 || utf8.RuneCountInString(value) > metadataValueMax {
			return fmt.Errorf("%w: metadata entry %q is too long or has no name", fault.ErrValidation, key)
		}
	}
	return nil
}

func validateOutcomes(outcomes []Outcome) error {
	if len(outcomes) > outcomesMax {
		return fmt.Errorf("%w: at most %d outcomes are allowed", fault.ErrValidation, outcomesMax)
	}
	seen := map[string]bool{}
	for _, outcome := range outcomes {
		if !outcomeID.MatchString(outcome.ID) || seen[outcome.ID] {
			return fmt.Errorf("%w: outcome id %q is invalid or repeated", fault.ErrValidation, outcome.ID)
		}
		if utf8.RuneCountInString(outcome.Description) > outcomeDescMax {
			return fmt.Errorf("%w: the description of outcome %q is too long", fault.ErrValidation, outcome.ID)
		}
		seen[outcome.ID] = true
	}
	return nil
}

func orDefault[T comparable](value, fallback T) T {
	var zero T
	if value == zero {
		return fallback
	}
	return value
}
