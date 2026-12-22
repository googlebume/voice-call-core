package session

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/googlebume/voice-call-core/server/fault"
)

type Speaker string

const (
	SpeakerUser  Speaker = "user"
	SpeakerAgent Speaker = "agent"

	turnTextMax = 4000
)

type Turn struct {
	SessionID uuid.UUID `gorm:"primaryKey" json:"-"`
	TurnIndex int       `gorm:"primaryKey;autoIncrement:false" json:"turn_index"`
	Speaker   Speaker   `json:"speaker"`
	Text      string    `json:"text"`
	OffsetMs  int       `json:"offset_ms"`
	// DurationMs is computed by Transcript, not stored.
	DurationMs int `gorm:"-" json:"duration_ms"`
	// IsResumeReaction marks what the agent said when the person came back, so that it does not
	// say the same thing next time.
	IsResumeReaction bool      `json:"-"`
	CreatedAt        time.Time `json:"-"`
}

func (Turn) TableName() string { return "voice_core.turns" }

func NewTurn(turn Turn) (Turn, error) {
	if turn.TurnIndex < 0 || turn.OffsetMs < 0 {
		return Turn{}, fmt.Errorf("%w: turn_index and offset_ms must not be negative", fault.ErrValidation)
	}
	if turn.Speaker != SpeakerUser && turn.Speaker != SpeakerAgent {
		return Turn{}, fmt.Errorf("%w: speaker must be user or agent", fault.ErrValidation)
	}
	runes := []rune(strings.TrimSpace(turn.Text))
	if len(runes) == 0 {
		return Turn{}, fmt.Errorf("%w: turn text is required", fault.ErrValidation)
	}
	turn.Text = string(runes[:min(len(runes), turnTextMax)])
	return turn, nil
}

// Transcript orders the turns and works out how long each lasts: until the next turn that starts
// strictly later. Pieces of one phrase share an offset, so they also share a window: where the
// phrase breaks inside cannot be measured.
func Transcript(turns []Turn, total time.Duration) []Turn {
	result := slices.Clone(turns)
	slices.SortStableFunc(result, func(a, b Turn) int { return cmp.Compare(a.TurnIndex, b.TurnIndex) })
	last := map[Speaker]int{}
	for i := range result {
		// An earlier offset of the same speaker is recognition jitter. Of the other speaker it is
		// an interruption, and the interrupted turn keeps its own start.
		result[i].OffsetMs = max(result[i].OffsetMs, last[result[i].Speaker], 0)
		last[result[i].Speaker] = result[i].OffsetMs
	}
	for i := range result {
		next := -1
		for _, other := range result {
			if other.OffsetMs > result[i].OffsetMs && (next < 0 || other.OffsetMs < next) {
				next = other.OffsetMs
			}
		}
		if next < 0 {
			next = int(total.Milliseconds())
		}
		result[i].DurationMs = max(next-result[i].OffsetMs, 0)
	}
	return result
}
