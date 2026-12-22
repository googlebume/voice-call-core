package voices

import (
	"errors"
	"math"
	"testing"

	"github.com/googlebume/voice-call-core/server/fault"
)

func TestParseSpeedAcceptsWholeRange(t *testing.T) {
	t.Parallel()

	for value := MinSpeed; value <= MaxSpeed+speedEpsilon; value += SpeedStep {
		parsed, err := ParseSpeed(value)
		if err != nil {
			t.Fatalf("ParseSpeed(%v): %v", value, err)
		}
		if math.Abs(parsed-value) > SpeedStep/2 {
			t.Fatalf("ParseSpeed(%v) = %v", value, parsed)
		}
	}
}

func TestParseSpeedRejectsOutOfRange(t *testing.T) {
	t.Parallel()

	for _, value := range []float64{0, 0.9, 1.51, 4} {
		if _, err := ParseSpeed(value); !errors.Is(err, fault.ErrValidation) {
			t.Fatalf("ParseSpeed(%v) error = %v", value, err)
		}
	}
}

func TestSpeedOrDefaultFallsBackForUnsetValues(t *testing.T) {
	t.Parallel()

	if got := SpeedOrDefault(0); got != DefaultSpeed {
		t.Fatalf("SpeedOrDefault(0) = %v", got)
	}
	if got := SpeedOrDefault(1.25); math.Abs(got-1.25) > speedEpsilon {
		t.Fatalf("SpeedOrDefault(1.25) = %v", got)
	}
}

func TestRoundSpeedSnapsToStep(t *testing.T) {
	t.Parallel()

	if got := RoundSpeed(1.234); math.Abs(got-1.25) > speedEpsilon {
		t.Fatalf("RoundSpeed(1.234) = %v", got)
	}
}
