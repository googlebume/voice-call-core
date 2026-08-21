package livekit

import (
	"errors"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/livekit/protocol/auth"
	lkproto "github.com/livekit/protocol/livekit"
	"github.com/todo/sales-trainer/libs/ddd"
)

func testIssuerConfig() Config {
	return Config{
		URL:                  "wss://example.livekit.cloud",
		APIKey:               "APItestkey123",
		APISecret:            "test-secret-at-least-16",
		AgentName:            "sales-trainer-client",
		TokenTTL:             30 * time.Minute,
		RoomEmptyTimeout:     60 * time.Second,
		RoomDepartureTimeout: 40 * time.Second,
		RoomMaxParticipants:  2,
	}
}

func TestIssuerIssue(t *testing.T) {
	issuer, err := NewIssuer(testIssuerConfig())
	if err != nil {
		t.Fatalf("NewIssuer() error = %v", err)
	}

	sessionID := uuid.MustParse("8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f")
	userID := uuid.MustParse("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
	now := time.Date(2026, 8, 5, 12, 0, 0, 0, time.UTC)

	issued, err := issuer.Issue(IssueTokenParams{
		SessionID:       sessionID,
		UserID:          userID,
		ParticipantName: "Test Manager",
		Mode:            "free",
		Model:           "gpt-realtime-2",
		Voice:           "marin",
		Now:             now,
	})
	if err != nil {
		t.Fatalf("Issue() error = %v", err)
	}
	if issued.URL != "wss://example.livekit.cloud" {
		t.Fatalf("URL = %q, want wss://example.livekit.cloud", issued.URL)
	}
	if issued.Room != RoomName("free", sessionID) {
		t.Fatalf("Room = %q, want %q", issued.Room, RoomName("free", sessionID))
	}
	if issued.Identity != ParticipantIdentity(userID, sessionID) {
		t.Fatalf("Identity = %q, want %q", issued.Identity, ParticipantIdentity(userID, sessionID))
	}
	if !issued.ExpiresAt.Equal(now.Add(30 * time.Minute)) {
		t.Fatalf("ExpiresAt = %v, want %v", issued.ExpiresAt, now.Add(30*time.Minute))
	}

	verifier, err := auth.ParseAPIToken(issued.Token)
	if err != nil {
		t.Fatalf("ParseAPIToken() error = %v", err)
	}
	_, grants, err := verifier.Verify(testIssuerConfig().APISecret)
	if err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
	if grants.Video == nil {
		t.Fatal("Video grant is nil")
	}
	v := grants.Video
	if !v.RoomJoin {
		t.Fatal("RoomJoin = false, want true")
	}
	if !v.GetCanPublish() {
		t.Fatal("CanPublish = false, want true")
	}
	if !v.GetCanSubscribe() {
		t.Fatal("CanSubscribe = false, want true")
	}
	if v.CanPublishData == nil || !*v.CanPublishData {
		t.Fatal("CanPublishData = false, want true")
	}
	if v.RoomCreate {
		t.Fatal("RoomCreate = true, want false")
	}
	if v.RoomAdmin {
		t.Fatal("RoomAdmin = true, want false")
	}
	if v.RoomList || v.RoomRecord || v.Hidden || v.Agent {
		t.Fatal("unexpected elevated video grants present")
	}
	if v.CanUpdateOwnMetadata != nil && *v.CanUpdateOwnMetadata {
		t.Fatal("CanUpdateOwnMetadata = true, want false/absent")
	}
}

func TestIssuerIssueEmbedsAgentDispatch(t *testing.T) {
	cfg := testIssuerConfig()
	issuer, err := NewIssuer(cfg)
	if err != nil {
		t.Fatalf("NewIssuer() error = %v", err)
	}

	sessionID := uuid.MustParse("8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f")
	userID := uuid.MustParse("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
	now := time.Date(2026, 8, 5, 12, 0, 0, 0, time.UTC)

	issued, err := issuer.Issue(IssueTokenParams{
		SessionID:       sessionID,
		UserID:          userID,
		ParticipantName: "Test Manager",
		Mode:            "free",
		Model:           "gpt-realtime-2",
		Voice:           "marin",
		Now:             now,
	})
	if err != nil {
		t.Fatalf("Issue() error = %v", err)
	}

	verifier, err := auth.ParseAPIToken(issued.Token)
	if err != nil {
		t.Fatalf("ParseAPIToken() error = %v", err)
	}
	_, grants, err := verifier.Verify(cfg.APISecret)
	if err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
	roomCfg := (*lkproto.RoomConfiguration)(grants.RoomConfig)
	if roomCfg == nil {
		t.Fatal("RoomConfig is nil")
	}
	if len(roomCfg.Agents) != 1 {
		t.Fatalf("Agents len = %d, want 1", len(roomCfg.Agents))
	}
	agent := roomCfg.Agents[0]
	if agent.AgentName != cfg.AgentName {
		t.Fatalf("AgentName = %q, want %q", agent.AgentName, cfg.AgentName)
	}
	meta, err := DecodeAgentDispatchMetadata(agent.Metadata)
	if err != nil {
		t.Fatalf("DecodeAgentDispatchMetadata() error = %v", err)
	}
	if meta.SessionID != sessionID.String() {
		t.Fatalf("metadata session_id = %q, want %q", meta.SessionID, sessionID.String())
	}
	if meta.Model != "gpt-realtime-2" {
		t.Fatalf("metadata model = %q, want gpt-realtime-2", meta.Model)
	}
	if meta.Voice != "marin" {
		t.Fatalf("metadata voice = %q, want marin", meta.Voice)
	}
	if roomCfg.EmptyTimeout != 60 {
		t.Fatalf("EmptyTimeout = %d, want 60", roomCfg.EmptyTimeout)
	}
	// LiveKit's own default is 20s, which deletes the room while a reloading browser is still on
	// its way back and takes the agent - and the call - down with it.
	if roomCfg.DepartureTimeout != 40 {
		t.Fatalf("DepartureTimeout = %d, want 40", roomCfg.DepartureTimeout)
	}
	if roomCfg.MaxParticipants != 2 {
		t.Fatalf("MaxParticipants = %d, want 2", roomCfg.MaxParticipants)
	}
}

func TestIssuerIssueDeterministicRoom(t *testing.T) {
	issuer, err := NewIssuer(testIssuerConfig())
	if err != nil {
		t.Fatalf("NewIssuer() error = %v", err)
	}

	sessionID := uuid.MustParse("8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f")
	userID := uuid.MustParse("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
	params := IssueTokenParams{
		SessionID:       sessionID,
		UserID:          userID,
		ParticipantName: "Test Manager",
		Mode:            "free",
		Model:           "gpt-realtime-2",
		Voice:           "marin",
		Now:             time.Date(2026, 8, 5, 12, 0, 0, 0, time.UTC),
	}

	a, err := issuer.Issue(params)
	if err != nil {
		t.Fatalf("Issue() first error = %v", err)
	}
	b, err := issuer.Issue(params)
	if err != nil {
		t.Fatalf("Issue() second error = %v", err)
	}
	if a.Room != b.Room {
		t.Fatalf("Room not deterministic: %q != %q", a.Room, b.Room)
	}
	if a.Identity != b.Identity {
		t.Fatalf("Identity not deterministic: %q != %q", a.Identity, b.Identity)
	}
}

func TestIssuerIssueRejectsBadParams(t *testing.T) {
	issuer, err := NewIssuer(testIssuerConfig())
	if err != nil {
		t.Fatalf("NewIssuer() error = %v", err)
	}

	_, err = issuer.Issue(IssueTokenParams{
		SessionID:       uuid.Nil,
		UserID:          uuid.MustParse("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
		ParticipantName: "Test Manager",
		Mode:            "free",
		Model:           "gpt-realtime-2",
		Voice:           "marin",
		Now:             time.Date(2026, 8, 5, 12, 0, 0, 0, time.UTC),
	})
	if err == nil {
		t.Fatal("Issue() error = nil, want validation error")
	}
	if !errors.Is(err, ddd.ErrValidation) {
		t.Fatalf("Issue() error = %v, want errors.Is(..., ddd.ErrValidation)", err)
	}
}

func TestNewIssuerRejectsEmptyAgentName(t *testing.T) {
	cfg := testIssuerConfig()
	cfg.AgentName = ""
	_, err := NewIssuer(cfg)
	if err == nil {
		t.Fatal("NewIssuer() error = nil, want validation error for empty agent name")
	}
	if !errors.Is(err, ddd.ErrValidation) {
		t.Fatalf("NewIssuer() error = %v, want errors.Is(..., ddd.ErrValidation)", err)
	}
}

func TestIssuerIssueTruncatesParticipantName(t *testing.T) {
	issuer, err := NewIssuer(testIssuerConfig())
	if err != nil {
		t.Fatalf("NewIssuer() error = %v", err)
	}

	longName := strings.Repeat("н", 80)
	issued, err := issuer.Issue(IssueTokenParams{
		SessionID:       uuid.MustParse("8f14e45f-ea3e-4c9a-9b2d-1a2b3c4d5e6f"),
		UserID:          uuid.MustParse("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
		ParticipantName: longName,
		Mode:            "free",
		Model:           "gpt-realtime-2",
		Voice:           "marin",
		Now:             time.Date(2026, 8, 5, 12, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("Issue() error = %v", err)
	}

	verifier, err := auth.ParseAPIToken(issued.Token)
	if err != nil {
		t.Fatalf("ParseAPIToken() error = %v", err)
	}
	_, grants, err := verifier.Verify(testIssuerConfig().APISecret)
	if err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
	if utf8.RuneCountInString(grants.Name) != 64 {
		t.Fatalf("participant name rune count = %d, want 64", utf8.RuneCountInString(grants.Name))
	}
}
