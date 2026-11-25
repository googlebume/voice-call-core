package livekit

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/livekit/protocol/auth"
	lkproto "github.com/livekit/protocol/livekit"
)

type RecordingStatus string

const (
	RecordingStatusStarting RecordingStatus = "starting"
	RecordingStatusActive   RecordingStatus = "active"
	RecordingStatusEnding   RecordingStatus = "ending"
	RecordingStatusComplete RecordingStatus = "complete"
	RecordingStatusFailed   RecordingStatus = "failed"
	RecordingStatusAborted  RecordingStatus = "aborted"
)

var (
	ErrEgressDisabled      = errors.New("livekit egress disabled")
	ErrRecordingNotFound   = errors.New("livekit egress not found")
	ErrEgressUnavailable   = errors.New("livekit egress unavailable")
	ErrRecordingValidation = errors.New("invalid recording request")
)

type S3Target struct {
	AccessKey      string
	Secret         string
	Region         string
	Bucket         string
	Endpoint       string
	ForcePathStyle bool
}

type StartRecordingInput struct {
	Room string
	Key  string
	S3   S3Target
}

type RecordingHandle struct {
	EgressID string
	Key      string
}

type RecordingResult struct {
	EgressID   string
	Status     RecordingStatus
	Key        string
	DurationMs int64
	Bytes      int64
	Error      string
}

type EgressClient interface {
	StartRoomAudioRecording(ctx context.Context, in StartRecordingInput) (RecordingHandle, error)
	StopRecording(ctx context.Context, egressID string) error
	GetRecording(ctx context.Context, egressID string) (RecordingResult, error)
}

type NoopEgressClient struct{}

func NewNoopEgressClient() NoopEgressClient {
	return NoopEgressClient{}
}

func (NoopEgressClient) StartRoomAudioRecording(context.Context, StartRecordingInput) (RecordingHandle, error) {
	return RecordingHandle{}, ErrEgressDisabled
}

func (NoopEgressClient) StopRecording(context.Context, string) error {
	return nil
}

func (NoopEgressClient) GetRecording(context.Context, string) (RecordingResult, error) {
	return RecordingResult{}, ErrEgressDisabled
}

var _ EgressClient = NoopEgressClient{}

type authInjector struct {
	inner     *http.Client
	apiKey    string
	apiSecret string
	ttl       time.Duration
}

func (a *authInjector) Do(req *http.Request) (*http.Response, error) {
	token, err := auth.NewAccessToken(a.apiKey, a.apiSecret).
		SetValidFor(a.ttl).
		SetVideoGrant(&auth.VideoGrant{RoomRecord: true}).
		ToJWT()
	if err != nil {
		return nil, fmt.Errorf("mint egress token: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	return a.inner.Do(req)
}

type LiveKitEgressClient struct {
	egress lkproto.Egress
}

func NewEgressClient(cfg Config) (*LiveKitEgressClient, error) {
	if !cfg.EgressEnabled {
		return nil, ErrEgressDisabled
	}
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("new livekit egress client: %w", err)
	}

	httpClient := &authInjector{
		inner:     &http.Client{Timeout: cfg.EgressRequestTimeout},
		apiKey:    cfg.APIKey,
		apiSecret: cfg.APISecret,
		ttl:       cfg.EgressTokenTTL,
	}

	return &LiveKitEgressClient{
		egress: lkproto.NewEgressProtobufClient(strings.TrimSuffix(cfg.EgressAPIURL, "/"), httpClient),
	}, nil
}

func (c *LiveKitEgressClient) StartRoomAudioRecording(ctx context.Context, in StartRecordingInput) (RecordingHandle, error) {
	if strings.TrimSpace(in.Room) == "" {
		return RecordingHandle{}, fmt.Errorf("%w: room is required", ErrRecordingValidation)
	}
	if strings.TrimSpace(in.Key) == "" {
		return RecordingHandle{}, fmt.Errorf("%w: key is required", ErrRecordingValidation)
	}
	if strings.TrimSpace(in.S3.Bucket) == "" {
		return RecordingHandle{}, fmt.Errorf("%w: s3 bucket is required", ErrRecordingValidation)
	}

	request := &lkproto.RoomCompositeEgressRequest{
		RoomName:  in.Room,
		AudioOnly: true,
		FileOutputs: []*lkproto.EncodedFileOutput{
			{
				FileType: lkproto.EncodedFileType_OGG,
				Filepath: in.Key,
				Output: &lkproto.EncodedFileOutput_S3{
					S3: &lkproto.S3Upload{
						AccessKey:      in.S3.AccessKey,
						Secret:         in.S3.Secret,
						Region:         in.S3.Region,
						Bucket:         in.S3.Bucket,
						Endpoint:       in.S3.Endpoint,
						ForcePathStyle: in.S3.ForcePathStyle,
					},
				},
			},
		},
	}

	info, err := c.egress.StartRoomCompositeEgress(ctx, request)
	if err != nil {
		return RecordingHandle{}, fmt.Errorf("start room composite egress: %w", errors.Join(ErrEgressUnavailable, err))
	}

	return RecordingHandle{EgressID: info.GetEgressId(), Key: in.Key}, nil
}

func (c *LiveKitEgressClient) StopRecording(ctx context.Context, egressID string) error {
	if strings.TrimSpace(egressID) == "" {
		return fmt.Errorf("%w: egress_id is required", ErrRecordingValidation)
	}

	if _, err := c.egress.StopEgress(ctx, &lkproto.StopEgressRequest{EgressId: egressID}); err != nil {
		if isEgressNotFound(err) {
			return fmt.Errorf("stop egress %s: %w", egressID, ErrRecordingNotFound)
		}
		return fmt.Errorf("stop egress %s: %w", egressID, errors.Join(ErrEgressUnavailable, err))
	}
	return nil
}

func (c *LiveKitEgressClient) GetRecording(ctx context.Context, egressID string) (RecordingResult, error) {
	if strings.TrimSpace(egressID) == "" {
		return RecordingResult{}, fmt.Errorf("%w: egress_id is required", ErrRecordingValidation)
	}

	list, err := c.egress.ListEgress(ctx, &lkproto.ListEgressRequest{EgressId: egressID})
	if err != nil {
		if isEgressNotFound(err) {
			return RecordingResult{}, fmt.Errorf("list egress %s: %w", egressID, ErrRecordingNotFound)
		}
		return RecordingResult{}, fmt.Errorf("list egress %s: %w", egressID, errors.Join(ErrEgressUnavailable, err))
	}
	if len(list.GetItems()) == 0 {
		return RecordingResult{}, fmt.Errorf("list egress %s: %w", egressID, ErrRecordingNotFound)
	}

	return RecordingResultFromInfo(list.GetItems()[0]), nil
}

func RecordingResultFromInfo(info *lkproto.EgressInfo) RecordingResult {
	result := RecordingResult{
		EgressID: info.GetEgressId(),
		Status:   MapEgressStatus(info.GetStatus()),
		Error:    info.GetError(),
	}

	if file := recordedFile(info); file != nil {
		result.Key = file.GetFilename()
		result.DurationMs = file.GetDuration() / int64(time.Millisecond)
		result.Bytes = file.GetSize()
	}

	return result
}

func recordedFile(info *lkproto.EgressInfo) *lkproto.FileInfo {
	if files := info.GetFileResults(); len(files) > 0 {
		return files[0]
	}
	return info.GetFile()
}

func MapEgressStatus(status lkproto.EgressStatus) RecordingStatus {
	switch status {
	case lkproto.EgressStatus_EGRESS_STARTING:
		return RecordingStatusStarting
	case lkproto.EgressStatus_EGRESS_ACTIVE:
		return RecordingStatusActive
	case lkproto.EgressStatus_EGRESS_ENDING:
		return RecordingStatusEnding
	case lkproto.EgressStatus_EGRESS_COMPLETE:
		return RecordingStatusComplete
	case lkproto.EgressStatus_EGRESS_ABORTED:
		return RecordingStatusAborted
	default:
		return RecordingStatusFailed
	}
}

func isEgressNotFound(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	// A phone call's room is deleted by the agent before the session ends, so the egress is
	// already ending or complete when StopEgress arrives; LiveKit answers that with a failed
	// precondition. The recording is fine in that case, it only needs to be followed.
	return strings.Contains(message, "egress does not exist") ||
		strings.Contains(message, "not_found") ||
		strings.Contains(message, "requested egress does not exist") ||
		strings.Contains(message, "cannot be stopped") ||
		strings.Contains(message, "egress is not active") ||
		strings.Contains(message, "failed_precondition")
}

var _ EgressClient = (*LiveKitEgressClient)(nil)
