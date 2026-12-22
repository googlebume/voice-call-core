package engine

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/telephony"
)

// InvalidFields says which fields of a form are wrong and why.
type InvalidFields map[string]string

func (f InvalidFields) Error() string {
	parts := make([]string, 0, len(f))
	for field, reason := range f {
		parts = append(parts, field+" "+reason)
	}
	return "invalid fields: " + strings.Join(parts, ", ")
}

func (InvalidFields) Unwrap() error { return fault.ErrValidation }

// SaveTrunk stores the settings and creates or updates the trunk in LiveKit. An empty password
// keeps the stored one. A LiveKit failure is not an error: it is the state of the trunk.
func (e *Engine) SaveTrunk(ctx context.Context, id string, settings telephony.Settings, password string) (*telephony.Trunk, error) {
	if !telephony.ValidTrunkID(id) {
		return nil, InvalidFields{"id": "invalid"}
	}
	settings = settings.WithDefaults()
	if fields := settings.Validate(password); len(fields) > 0 {
		return nil, InvalidFields(fields)
	}
	trunk, err := e.store.Trunk(ctx, id)
	if errors.Is(err, fault.ErrNotFound) {
		trunk, err = &telephony.Trunk{ID: id}, nil
	}
	if err != nil {
		return nil, err
	}
	trunk.Settings = settings
	if password != "" {
		if e.set.SecretKey == nil {
			return nil, fmt.Errorf("%w: set a secret key before saving a SIP password", fault.ErrValidation)
		}
		if trunk.PasswordSealed, err = e.set.SecretKey.Seal([]byte(password)); err != nil {
			return nil, fmt.Errorf("seal the password: %w", err)
		}
	} else if password, err = e.openPassword(trunk.PasswordSealed); err != nil {
		return nil, err
	}
	liveKitID, err := e.lk.SIP.EnsureOutboundTrunk(ctx, livekit.OutboundTrunkInput{
		TrunkID: trunk.LiveKitTrunkID, Name: e.set.AgentName + "-" + id,
		Address: settings.Host(), Transport: settings.Transport,
		AuthUsername: settings.Username, AuthPassword: password, Numbers: []string{settings.Dialed(settings.CallerNumber)},
	})
	if err != nil {
		trunk.Status, trunk.Error = telephony.TrunkError, "LiveKit did not accept the trunk"
		e.log.Warn("trunk not synced", "trunk_id", id, "error", err)
	} else {
		trunk.LiveKitTrunkID, trunk.Status, trunk.Error = liveKitID, telephony.TrunkReady, ""
	}
	if err := e.store.SaveTrunk(ctx, *trunk); err != nil {
		return nil, err
	}
	e.log.Info("trunk saved", "trunk_id", id, "status", trunk.Status, "caller", telephony.MaskNumber(settings.CallerNumber))
	e.Kick()
	return e.store.Trunk(ctx, id)
}

func (e *Engine) openPassword(sealed []byte) (string, error) {
	if len(sealed) == 0 {
		return "", nil
	}
	if e.set.SecretKey == nil {
		return "", fmt.Errorf("%w: the secret key is not set, the stored SIP password cannot be read", fault.ErrValidation)
	}
	plain, err := e.set.SecretKey.Open(sealed)
	if err != nil {
		return "", fmt.Errorf("%w: the stored SIP password does not open with this secret key, enter it again", fault.ErrValidation)
	}
	return string(plain), nil
}

// recoverTrunk brings a trunk back once LiveKit SIP answers. Only an outage of LiveKit heals by
// itself: after a refused password every further dial could get the account blocked.
func (e *Engine) recoverTrunk(ctx context.Context, trunk telephony.Trunk) {
	if trunk.Status != telephony.TrunkError || trunk.Error != telephony.ErrorPlatformUnavailable || e.now().Sub(trunk.UpdatedAt) < time.Minute {
		return
	}
	if err := e.lk.SIP.ProbeSIP(ctx, trunk.LiveKitTrunkID); err != nil {
		e.log.Info("LiveKit SIP is still unavailable", "trunk_id", trunk.ID, "error", err)
		return
	}
	if err := e.store.SetTrunkState(ctx, trunk, telephony.TrunkReady, ""); err != nil {
		e.log.Warn("trunk state not restored", "trunk_id", trunk.ID, "error", err)
	}
}
