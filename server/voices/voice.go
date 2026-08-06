package realtimevoice

import (
	"fmt"
	"slices"
	"strings"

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
)

const Default = Marin

var all = []Voice{Alloy, Ash, Ballad, Coral, Echo, Sage, Shimmer, Verse, Marin, Cedar}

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
