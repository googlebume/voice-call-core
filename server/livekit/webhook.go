package livekit

import (
	"fmt"
	"net/http"

	"github.com/livekit/protocol/auth"
	lkproto "github.com/livekit/protocol/livekit"
	lkwebhook "github.com/livekit/protocol/webhook"
)

const (
	WebhookEventEgressStarted   = lkwebhook.EventEgressStarted
	WebhookEventEgressUpdated   = lkwebhook.EventEgressUpdated
	WebhookEventEgressEnded     = lkwebhook.EventEgressEnded
	WebhookEventParticipantLeft = lkwebhook.EventParticipantLeft
)

type WebhookVerifier interface {
	Verify(r *http.Request) (*lkproto.WebhookEvent, error)
}

type LiveKitWebhookVerifier struct {
	provider auth.KeyProvider
}

func NewWebhookVerifier(cfg Config) (*LiveKitWebhookVerifier, error) {
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("new livekit webhook verifier: %w", err)
	}
	return &LiveKitWebhookVerifier{provider: auth.NewSimpleKeyProvider(cfg.APIKey, cfg.APISecret)}, nil
}

func (v *LiveKitWebhookVerifier) Verify(r *http.Request) (*lkproto.WebhookEvent, error) {
	event, err := lkwebhook.ReceiveWebhookEvent(r, v.provider)
	if err != nil {
		return nil, fmt.Errorf("verify livekit webhook: %w", err)
	}
	return event, nil
}

var _ WebhookVerifier = (*LiveKitWebhookVerifier)(nil)
