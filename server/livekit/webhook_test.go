package livekit

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/livekit/protocol/auth"
	lkproto "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/encoding/protojson"
)

func testWebhookConfig() Config {
	return Config{
		URL:                  "ws://localhost:7880",
		APIKey:               "devkey",
		APISecret:            "devsecretdevsecretdevsecretdevsecret",
		AgentName:            "sales-trainer-client",
		TokenTTL:             30 * time.Minute,
		RoomEmptyTimeout:     60 * time.Second,
		RoomDepartureTimeout: 60 * time.Second,
		RoomMaxParticipants:  3,
		WebhookEnabled:       true,
	}
}

func signedWebhookRequest(t *testing.T, apiKey, apiSecret string, event *lkproto.WebhookEvent) *http.Request {
	t.Helper()

	payload, err := protojson.Marshal(event)
	if err != nil {
		t.Fatalf("marshal event: %v", err)
	}

	sum := sha256.Sum256(payload)
	token, err := auth.NewAccessToken(apiKey, apiSecret).
		SetValidFor(5 * time.Minute).
		SetSha256(base64.StdEncoding.EncodeToString(sum[:])).
		ToJWT()
	if err != nil {
		t.Fatalf("mint webhook token: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/webhooks/livekit", bytes.NewReader(payload))
	req.Header.Set("Authorization", token)
	req.Header.Set("Content-Type", "application/webhook+json")
	return req
}

func TestWebhookVerifierAcceptsSignedEvent(t *testing.T) {
	t.Parallel()

	cfg := testWebhookConfig()
	verifier, err := NewWebhookVerifier(cfg)
	if err != nil {
		t.Fatalf("NewWebhookVerifier error: %v", err)
	}

	event := &lkproto.WebhookEvent{
		Event:      WebhookEventEgressEnded,
		EgressInfo: &lkproto.EgressInfo{EgressId: "EG_7", Status: lkproto.EgressStatus_EGRESS_COMPLETE},
	}

	got, err := verifier.Verify(signedWebhookRequest(t, cfg.APIKey, cfg.APISecret, event))
	if err != nil {
		t.Fatalf("Verify error: %v", err)
	}
	if got.GetEvent() != WebhookEventEgressEnded {
		t.Fatalf("Event = %q", got.GetEvent())
	}
	if got.GetEgressInfo().GetEgressId() != "EG_7" {
		t.Fatalf("EgressId = %q", got.GetEgressInfo().GetEgressId())
	}
}

func TestWebhookVerifierRejectsForeignKey(t *testing.T) {
	t.Parallel()

	cfg := testWebhookConfig()
	verifier, err := NewWebhookVerifier(cfg)
	if err != nil {
		t.Fatalf("NewWebhookVerifier error: %v", err)
	}

	event := &lkproto.WebhookEvent{Event: WebhookEventEgressEnded}
	req := signedWebhookRequest(t, "otherkey", "othersecretothersecretothersecret", event)

	if _, err := verifier.Verify(req); err == nil {
		t.Fatalf("expected verification error for foreign key")
	}
}

func TestWebhookVerifierRejectsTamperedBody(t *testing.T) {
	t.Parallel()

	cfg := testWebhookConfig()
	verifier, err := NewWebhookVerifier(cfg)
	if err != nil {
		t.Fatalf("NewWebhookVerifier error: %v", err)
	}

	event := &lkproto.WebhookEvent{
		Event:      WebhookEventEgressEnded,
		EgressInfo: &lkproto.EgressInfo{EgressId: "EG_original"},
	}
	req := signedWebhookRequest(t, cfg.APIKey, cfg.APISecret, event)
	tampered := []byte(`{"event":"egress_ended","egressInfo":{"egressId":"EG_forged"}}`)
	req.Body = io.NopCloser(bytes.NewReader(tampered))

	if _, err := verifier.Verify(req); err == nil {
		t.Fatalf("expected verification error for tampered body")
	}
}

func TestWebhookVerifierRejectsMissingHeader(t *testing.T) {
	t.Parallel()

	cfg := testWebhookConfig()
	verifier, err := NewWebhookVerifier(cfg)
	if err != nil {
		t.Fatalf("NewWebhookVerifier error: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/webhooks/livekit", bytes.NewReader([]byte(`{}`)))

	if _, err := verifier.Verify(req); err == nil {
		t.Fatalf("expected verification error for missing authorization header")
	}
}
