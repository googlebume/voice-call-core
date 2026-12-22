package aimodel

import "testing"

func TestReasoningEffort(t *testing.T) {
	for _, value := range ReasoningEfforts() {
		if !IsValidReasoningEffort(value) {
			t.Errorf("%q must be valid", value)
		}
	}
	if IsValidReasoningEffort("extreme") || IsValidReasoningEffort("") {
		t.Error("unknown efforts must be rejected")
	}
}
