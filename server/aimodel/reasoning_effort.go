package aimodel

import "slices"

var reasoningEfforts = []string{"none", "minimal", "low", "medium", "high", "xhigh", "max"}

func ReasoningEfforts() []string {
	return slices.Clone(reasoningEfforts)
}

func IsValidReasoningEffort(value string) bool {
	return slices.Contains(reasoningEfforts, value)
}
