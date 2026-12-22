package livekit

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/livekit/protocol/auth"
	lkproto "github.com/livekit/protocol/livekit"
	"github.com/twitchtv/twirp"
	"google.golang.org/protobuf/types/known/durationpb"
)

var ErrSIPUnavailable = errors.New("livekit sip unavailable")

const (
	SIPTransportUDP = "udp"
	SIPTransportTCP = "tcp"
	SIPTransportTLS = "tls"

	sipStatusMetaKey  = "sip_status_code"
	sipRequestTimeout = 10 * time.Second
	sipProbeTimeout   = 5 * time.Second
	sipTokenTTL       = 10 * time.Minute
	sipRedacted       = "[redacted]"
)

var sipLastResponsePattern = regexp.MustCompile(`last response (\d{3})`)

type OutboundTrunkInput struct {
	TrunkID      string
	Name         string
	Address      string
	Transport    string
	AuthUsername string
	AuthPassword string
	Numbers      []string
}

type SIPCallInput struct {
	TrunkID             string
	CallTo              string
	FromNumber          string
	Room                string
	ParticipantIdentity string
	ParticipantName     string
	RingingTimeout      time.Duration
	MaxCallDuration     time.Duration
}

type SIPCallError struct {
	StatusCode          int
	Message             string
	PlatformUnavailable bool
	// RingingTimeout: LiveKit cancelled the INVITE itself after ringing_timeout (twirp code
	// "canceled", no SIP status) - the callee simply did not pick up.
	RingingTimeout bool
}

func (e *SIPCallError) Error() string {
	if e.StatusCode == 0 {
		return "sip call failed: " + e.Message
	}
	return "sip call failed with status " + strconv.Itoa(e.StatusCode) + ": " + e.Message
}

type SIPClient interface {
	EnsureOutboundTrunk(ctx context.Context, in OutboundTrunkInput) (string, error)
	CreateParticipant(ctx context.Context, in SIPCallInput) error
	ProbeSIP(ctx context.Context, trunkID string) error
	EnsureInboundLine(ctx context.Context, in InboundLineInput) (InboundLineIDs, error)
	DeleteInboundLine(ctx context.Context, ids InboundLineIDs) error
}

type NoopSIPClient struct{}

func (NoopSIPClient) EnsureOutboundTrunk(context.Context, OutboundTrunkInput) (string, error) {
	return "", ErrSIPUnavailable
}

func (NoopSIPClient) CreateParticipant(context.Context, SIPCallInput) error {
	return ErrSIPUnavailable
}

func (NoopSIPClient) ProbeSIP(context.Context, string) error {
	return ErrSIPUnavailable
}

func (NoopSIPClient) EnsureInboundLine(_ context.Context, in InboundLineInput) (InboundLineIDs, error) {
	return in.Line, ErrSIPUnavailable
}

func (NoopSIPClient) DeleteInboundLine(context.Context, InboundLineIDs) error {
	return ErrSIPUnavailable
}

var _ SIPClient = NoopSIPClient{}

type LiveKitSIPClient struct {
	baseURL        string
	apiKey         string
	apiSecret      string
	tokenTTL       time.Duration
	requestTimeout time.Duration
	transport      *http.Client
}

func NewSIPClient(cfg Config) SIPClient {
	if strings.TrimSpace(cfg.URL) == "" {
		return NoopSIPClient{}
	}
	baseURL := strings.TrimSuffix(cfg.EgressAPIURL, "/")
	if baseURL == "" {
		baseURL = httpFromWebSocketURL(cfg.URL)
	}
	if baseURL == "" {
		return NoopSIPClient{}
	}
	requestTimeout := cfg.EgressRequestTimeout
	if requestTimeout <= 0 {
		requestTimeout = sipRequestTimeout
	}
	return &LiveKitSIPClient{
		baseURL:        baseURL,
		apiKey:         cfg.APIKey,
		apiSecret:      cfg.APISecret,
		tokenTTL:       sipTokenTTL,
		requestTimeout: requestTimeout,
		transport:      &http.Client{},
	}
}

func (c *LiveKitSIPClient) EnsureOutboundTrunk(ctx context.Context, in OutboundTrunkInput) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, c.requestTimeout)
	defer cancel()

	transport, encryption, err := sipTransport(in.Transport)
	if err != nil {
		return "", err
	}
	info := &lkproto.SIPOutboundTrunkInfo{
		SipTrunkId:   in.TrunkID,
		Name:         in.Name,
		Address:      in.Address,
		Transport:    transport,
		Numbers:      append([]string(nil), in.Numbers...),
		AuthUsername: in.AuthUsername,
		AuthPassword: in.AuthPassword,
		Media:        &lkproto.SIPMediaConfig{Encryption: &encryption},
	}
	client := c.client()

	if in.TrunkID != "" {
		updated, updateErr := client.UpdateSIPOutboundTrunk(ctx, &lkproto.UpdateSIPOutboundTrunkRequest{
			SipTrunkId: in.TrunkID,
			Action:     &lkproto.UpdateSIPOutboundTrunkRequest_Replace{Replace: info},
		})
		if updateErr == nil {
			if id := updated.GetSipTrunkId(); id != "" {
				return id, nil
			}
			return in.TrunkID, nil
		}
		if !isSIPNotFound(updateErr) {
			return "", fmt.Errorf("%w: update outbound trunk: %s", ErrSIPUnavailable, redact(updateErr.Error(), in.AuthPassword))
		}
	}

	info.SipTrunkId = ""
	created, createErr := client.CreateSIPOutboundTrunk(ctx, &lkproto.CreateSIPOutboundTrunkRequest{Trunk: info})
	if createErr != nil {
		return "", fmt.Errorf("%w: create outbound trunk: %s", ErrSIPUnavailable, redact(createErr.Error(), in.AuthPassword))
	}
	if created.GetSipTrunkId() == "" {
		return "", fmt.Errorf("%w: create outbound trunk: empty trunk id", ErrSIPUnavailable)
	}
	return created.GetSipTrunkId(), nil
}

func (c *LiveKitSIPClient) CreateParticipant(ctx context.Context, in SIPCallInput) error {
	request := &lkproto.CreateSIPParticipantRequest{
		SipTrunkId:          in.TrunkID,
		SipCallTo:           in.CallTo,
		SipNumber:           in.FromNumber,
		RoomName:            in.Room,
		ParticipantIdentity: in.ParticipantIdentity,
		ParticipantName:     in.ParticipantName,
		WaitUntilAnswered:   true,
		PlayDialtone:        false,
		KrispEnabled:        false,
	}
	if in.RingingTimeout > 0 {
		request.RingingTimeout = durationpb.New(in.RingingTimeout)
	}
	if in.MaxCallDuration > 0 {
		request.MaxCallDuration = durationpb.New(in.MaxCallDuration)
	}
	if _, err := c.client().CreateSIPParticipant(ctx, request); err != nil {
		return sipCallError(ctx, err)
	}
	return nil
}

func (c *LiveKitSIPClient) ProbeSIP(ctx context.Context, trunkID string) error {
	ctx, cancel := context.WithTimeout(ctx, sipProbeTimeout)
	defer cancel()
	request := &lkproto.ListSIPOutboundTrunkRequest{}
	if trunkID != "" {
		request.TrunkIds = []string{trunkID}
	}
	if _, err := c.client().ListSIPOutboundTrunk(ctx, request); err != nil {
		return fmt.Errorf("%w: list outbound trunks: %v", ErrSIPUnavailable, err)
	}
	return nil
}

func (c *LiveKitSIPClient) client() lkproto.SIP {
	return lkproto.NewSIPProtobufClient(c.baseURL, &sipAuthInjector{
		inner:     c.transport,
		apiKey:    c.apiKey,
		apiSecret: c.apiSecret,
		ttl:       c.tokenTTL,
	})
}

var _ SIPClient = (*LiveKitSIPClient)(nil)

type sipAuthInjector struct {
	inner     *http.Client
	apiKey    string
	apiSecret string
	ttl       time.Duration
}

func (a *sipAuthInjector) Do(req *http.Request) (*http.Response, error) {
	token, err := auth.NewAccessToken(a.apiKey, a.apiSecret).
		SetValidFor(a.ttl).
		SetSIPGrant(&auth.SIPGrant{Admin: true, Call: true}).
		ToJWT()
	if err != nil {
		return nil, fmt.Errorf("mint sip token: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	return a.inner.Do(req)
}

func sipTransport(value string) (lkproto.SIPTransport, lkproto.SIPMediaEncryption, error) {
	switch value {
	case SIPTransportUDP:
		return lkproto.SIPTransport_SIP_TRANSPORT_UDP, lkproto.SIPMediaEncryption_SIP_MEDIA_ENCRYPT_DISABLE, nil
	case SIPTransportTCP:
		return lkproto.SIPTransport_SIP_TRANSPORT_TCP, lkproto.SIPMediaEncryption_SIP_MEDIA_ENCRYPT_DISABLE, nil
	case SIPTransportTLS:
		return lkproto.SIPTransport_SIP_TRANSPORT_TLS, lkproto.SIPMediaEncryption_SIP_MEDIA_ENCRYPT_REQUIRE, nil
	default:
		return 0, 0, fmt.Errorf("%w: unsupported transport %q", ErrSIPUnavailable, value)
	}
}

func sipCallError(ctx context.Context, err error) *SIPCallError {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return &SIPCallError{StatusCode: 408, Message: "request timeout"}
	}
	message := err.Error()
	var twirpErr twirp.Error
	isTwirp := errors.As(err, &twirpErr)
	if isTwirp {
		if code, convErr := strconv.Atoi(strings.TrimSpace(twirpErr.Meta(sipStatusMetaKey))); convErr == nil && code > 0 {
			return &SIPCallError{StatusCode: code, Message: message}
		}
	}
	if match := sipLastResponsePattern.FindStringSubmatch(message); match != nil {
		if code, convErr := strconv.Atoi(match[1]); convErr == nil {
			return &SIPCallError{StatusCode: code, Message: message}
		}
	}
	return &SIPCallError{
		Message:             message,
		PlatformUnavailable: !isTwirp || platformErrorCode(twirpErr.Code()),
		RingingTimeout:      isTwirp && twirpErr.Code() == twirp.Canceled,
	}
}

func platformErrorCode(code twirp.ErrorCode) bool {
	switch code {
	case twirp.Unavailable, twirp.Internal, twirp.DeadlineExceeded:
		return true
	default:
		return false
	}
}

func isSIPNotFound(err error) bool {
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "not_found") || strings.Contains(message, "not found")
}

func redact(message string, secret string) string {
	if secret == "" {
		return message
	}
	return strings.ReplaceAll(message, secret, sipRedacted)
}
