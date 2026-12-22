package livekit

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"

	"github.com/google/uuid"
)

const roomPrefix = "call-"

// RoomName is unique per session; channel ("browser", "phone") is there for people reading logs.
func RoomName(channel string, sessionID uuid.UUID) string {
	return roomPrefix + sanitizeChannel(channel) + "-" + sessionID.String()
}

// SessionIDFromRoomName reverses RoomName.
func SessionIDFromRoomName(name string) (uuid.UUID, bool) {
	const idLen = 36
	if !strings.HasPrefix(name, roomPrefix) || len(name) < idLen+len(roomPrefix)+1 || name[len(name)-idLen-1] != '-' {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(name[len(name)-idLen:])
	if err != nil {
		return uuid.Nil, false
	}
	return id, true
}

// ParticipantIdentity hashes the user id: identities are visible to everyone in the room.
func ParticipantIdentity(userID string, sessionID uuid.UUID) string {
	sum := sha256.Sum256([]byte(userID))
	return fmt.Sprintf("user-%s-%s", hex.EncodeToString(sum[:4]), strings.ReplaceAll(sessionID.String(), "-", "")[:8])
}

func sanitizeChannel(channel string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(channel) {
		if r >= 'a' && r <= 'z' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "session"
	}
	return b.String()
}
