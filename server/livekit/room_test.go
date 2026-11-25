package livekit

import (
	"regexp"
	"testing"

	"github.com/google/uuid"
)

var liveKitNamePattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

func TestRoomNameDeterministic(t *testing.T) {
	sessionID := uuid.MustParse("8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f")
	got1 := RoomName("free", sessionID)
	got2 := RoomName("free", sessionID)
	want := "st-free-8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f"
	if got1 != want {
		t.Fatalf("RoomName() = %q, want %q", got1, want)
	}
	if got1 != got2 {
		t.Fatalf("RoomName() not deterministic: %q != %q", got1, got2)
	}
	if !liveKitNamePattern.MatchString(got1) {
		t.Fatalf("RoomName() %q does not match LiveKit name pattern", got1)
	}
}

func TestParticipantIdentityDeterministic(t *testing.T) {
	userID := uuid.MustParse("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
	sessionID := uuid.MustParse("11111111-2222-3333-4444-555555555555")
	got1 := ParticipantIdentity(userID, sessionID)
	got2 := ParticipantIdentity(userID, sessionID)
	want := "mgr-aaaaaaaa-11111111"
	if got1 != want {
		t.Fatalf("ParticipantIdentity() = %q, want %q", got1, want)
	}
	if got1 != got2 {
		t.Fatalf("ParticipantIdentity() not deterministic: %q != %q", got1, got2)
	}
	if !liveKitNamePattern.MatchString(got1) {
		t.Fatalf("ParticipantIdentity() %q does not match LiveKit name pattern", got1)
	}
}

func TestRoomNameSanitizesMode(t *testing.T) {
	sessionID := uuid.MustParse("8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f")
	got := RoomName("Free Session!", sessionID)
	want := "st-freesession-8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f"
	if got != want {
		t.Fatalf("RoomName() = %q, want %q", got, want)
	}
}

func TestRoomNameEmptyMode(t *testing.T) {
	sessionID := uuid.MustParse("8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f")
	got := RoomName("!!!", sessionID)
	want := "st-sess-8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f"
	if got != want {
		t.Fatalf("RoomName() = %q, want %q", got, want)
	}
	gotEmpty := RoomName("", sessionID)
	if gotEmpty != want {
		t.Fatalf("RoomName(\"\") = %q, want %q", gotEmpty, want)
	}
}

func TestSessionIDFromRoomName(t *testing.T) {
	sessionID := uuid.MustParse("8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f")
	tests := []struct {
		name   string
		room   string
		wantOK bool
	}{
		{name: "free room", room: RoomName("free", sessionID), wantOK: true},
		{name: "course room", room: RoomName("course", sessionID), wantOK: true},
		{name: "foreign prefix", room: "line-" + sessionID.String()},
		{name: "no mode", room: "st-" + sessionID.String()},
		{name: "broken id", room: "st-free-8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6z"},
		{name: "empty", room: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := SessionIDFromRoomName(tt.room)
			if ok != tt.wantOK || (ok && got != sessionID) {
				t.Fatalf("SessionIDFromRoomName(%q) = %v, %v", tt.room, got, ok)
			}
		})
	}
}
