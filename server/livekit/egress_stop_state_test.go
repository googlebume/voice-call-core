package livekit

import (
	"errors"
	"testing"
)

func TestIsEgressNotFoundTreatsEndedEgressAsStopped(t *testing.T) {
	cases := map[string]bool{
		"twirp error not_found: egress does not exist":                                          true,
		"twirp error failed_precondition: egress with status EGRESS_COMPLETE cannot be stopped": true,
		"egress is not active":                        true,
		"twirp error unavailable: connection refused": false,
	}
	for message, want := range cases {
		if got := isEgressNotFound(errors.New(message)); got != want {
			t.Errorf("isEgressNotFound(%q) = %v, want %v", message, got, want)
		}
	}
}
