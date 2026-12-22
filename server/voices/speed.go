package voices

import (
	"fmt"
	"math"

	"github.com/googlebume/voice-call-core/server/fault"
)

const (
	MinSpeed     = 1.0
	MaxSpeed     = 1.5
	DefaultSpeed = 1.0
	SpeedStep    = 0.05
)

const speedEpsilon = 1e-9

func IsValidSpeed(value float64) bool {
	return value >= MinSpeed-speedEpsilon && value <= MaxSpeed+speedEpsilon
}

func ParseSpeed(value float64) (float64, error) {
	if !IsValidSpeed(value) {
		return 0, fmt.Errorf("%w: speed %v is outside %v..%v", fault.ErrValidation, value, MinSpeed, MaxSpeed)
	}
	return RoundSpeed(value), nil
}

func SpeedOrDefault(value float64) float64 {
	if !IsValidSpeed(value) {
		return DefaultSpeed
	}
	return RoundSpeed(value)
}

func RoundSpeed(value float64) float64 {
	return math.Round(value/SpeedStep) * SpeedStep
}
