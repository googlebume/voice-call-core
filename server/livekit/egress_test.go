package livekit

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	lkproto "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

func testEgressConfig(t *testing.T, baseURL string) Config {
	t.Helper()

	return Config{
		URL:                  "ws://localhost:7880",
		APIKey:               "devkey",
		APISecret:            "devsecretdevsecretdevsecretdevsecret",
		AgentName:            "sales-trainer-client",
		TokenTTL:             30 * time.Minute,
		RoomEmptyTimeout:     60 * time.Second,
		RoomDepartureTimeout: 60 * time.Second,
		RoomMaxParticipants:  3,
		EgressEnabled:        true,
		EgressAPIURL:         baseURL,
		EgressRequestTimeout: 5 * time.Second,
		EgressTokenTTL:       10 * time.Minute,
	}
}

func writeProto(t *testing.T, w http.ResponseWriter, message proto.Message) {
	t.Helper()

	payload, err := proto.Marshal(message)
	if err != nil {
		t.Fatalf("marshal response: %v", err)
	}
	w.Header().Set("Content-Type", "application/protobuf")
	w.WriteHeader(http.StatusOK)
	if _, err := w.Write(payload); err != nil {
		t.Fatalf("write response: %v", err)
	}
}

func TestStartRoomAudioRecordingSendsAudioOnlyS3Request(t *testing.T) {
	t.Parallel()

	var gotPath string
	var gotAuth string
	var gotRequest lkproto.RoomCompositeEgressRequest

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read body: %v", err)
			return
		}
		if err := proto.Unmarshal(body, &gotRequest); err != nil {
			t.Errorf("unmarshal request: %v", err)
			return
		}
		writeProto(t, w, &lkproto.EgressInfo{EgressId: "EG_123", Status: lkproto.EgressStatus_EGRESS_STARTING})
	}))
	defer ts.Close()

	client, err := NewEgressClient(testEgressConfig(t, ts.URL))
	if err != nil {
		t.Fatalf("NewEgressClient error: %v", err)
	}

	handle, err := client.StartRoomAudioRecording(context.Background(), StartRecordingInput{
		Room: "st-free-abc",
		Key:  "org/a/voice/recordings/2026/08/07/b/audio.ogg",
		S3: S3Target{
			AccessKey:      "ak",
			Secret:         "sk",
			Region:         "auto",
			Bucket:         "private-bucket",
			Endpoint:       "https://r2.example.com",
			ForcePathStyle: true,
		},
	})
	if err != nil {
		t.Fatalf("StartRoomAudioRecording error: %v", err)
	}

	if handle.EgressID != "EG_123" {
		t.Fatalf("EgressID = %q, want EG_123", handle.EgressID)
	}
	if !strings.HasSuffix(gotPath, "/twirp/livekit.Egress/StartRoomCompositeEgress") {
		t.Fatalf("path = %q", gotPath)
	}
	if !strings.HasPrefix(gotAuth, "Bearer ") {
		t.Fatalf("Authorization = %q, want bearer token", gotAuth)
	}
	if !gotRequest.GetAudioOnly() {
		t.Fatalf("AudioOnly = false, want true")
	}
	if gotRequest.GetRoomName() != "st-free-abc" {
		t.Fatalf("RoomName = %q", gotRequest.GetRoomName())
	}

	outputs := gotRequest.GetFileOutputs()
	if len(outputs) != 1 {
		t.Fatalf("FileOutputs = %d, want 1", len(outputs))
	}
	if outputs[0].GetFileType() != lkproto.EncodedFileType_OGG {
		t.Fatalf("FileType = %v, want OGG", outputs[0].GetFileType())
	}
	if outputs[0].GetFilepath() != "org/a/voice/recordings/2026/08/07/b/audio.ogg" {
		t.Fatalf("Filepath = %q", outputs[0].GetFilepath())
	}
	s3 := outputs[0].GetS3()
	if s3 == nil {
		t.Fatalf("S3 output is nil")
	}
	if s3.GetBucket() != "private-bucket" || s3.GetEndpoint() != "https://r2.example.com" || !s3.GetForcePathStyle() {
		t.Fatalf("unexpected s3 target: %+v", s3)
	}
}

func TestStartRoomAudioRecordingValidatesInput(t *testing.T) {
	t.Parallel()

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeProto(t, w, &lkproto.EgressInfo{EgressId: "EG_1"})
	}))
	defer ts.Close()

	client, err := NewEgressClient(testEgressConfig(t, ts.URL))
	if err != nil {
		t.Fatalf("NewEgressClient error: %v", err)
	}

	testCases := []struct {
		name string
		in   StartRecordingInput
	}{
		{name: "no room", in: StartRecordingInput{Key: "k", S3: S3Target{Bucket: "b"}}},
		{name: "no key", in: StartRecordingInput{Room: "r", S3: S3Target{Bucket: "b"}}},
		{name: "no bucket", in: StartRecordingInput{Room: "r", Key: "k"}},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			if _, err := client.StartRoomAudioRecording(context.Background(), tc.in); !errors.Is(err, ErrRecordingValidation) {
				t.Fatalf("error = %v, want ErrRecordingValidation", err)
			}
		})
	}
}

func TestGetRecordingMapsCompletedFile(t *testing.T) {
	t.Parallel()

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeProto(t, w, &lkproto.ListEgressResponse{
			Items: []*lkproto.EgressInfo{
				{
					EgressId: "EG_9",
					Status:   lkproto.EgressStatus_EGRESS_COMPLETE,
					FileResults: []*lkproto.FileInfo{
						{Filename: "org/a/audio.ogg", Duration: int64(90 * time.Second), Size: 4242},
					},
				},
			},
		})
	}))
	defer ts.Close()

	client, err := NewEgressClient(testEgressConfig(t, ts.URL))
	if err != nil {
		t.Fatalf("NewEgressClient error: %v", err)
	}

	result, err := client.GetRecording(context.Background(), "EG_9")
	if err != nil {
		t.Fatalf("GetRecording error: %v", err)
	}
	if result.Status != RecordingStatusComplete {
		t.Fatalf("Status = %q", result.Status)
	}
	if result.DurationMs != 90_000 {
		t.Fatalf("DurationMs = %d, want 90000", result.DurationMs)
	}
	if result.Bytes != 4242 {
		t.Fatalf("Bytes = %d", result.Bytes)
	}
	if result.Key != "org/a/audio.ogg" {
		t.Fatalf("Key = %q", result.Key)
	}
}

func TestGetRecordingMapsDeprecatedSingularFile(t *testing.T) {
	t.Parallel()

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeProto(t, w, &lkproto.ListEgressResponse{
			Items: []*lkproto.EgressInfo{
				{
					EgressId: "EG_10",
					Status:   lkproto.EgressStatus_EGRESS_COMPLETE,
					Result: &lkproto.EgressInfo_File{
						File: &lkproto.FileInfo{
							Filename: "org/a/audio.ogg",
							Duration: int64(22880 * time.Millisecond),
							Size:     347462,
						},
					},
				},
			},
		})
	}))
	defer ts.Close()

	client, err := NewEgressClient(testEgressConfig(t, ts.URL))
	if err != nil {
		t.Fatalf("NewEgressClient error: %v", err)
	}

	result, err := client.GetRecording(context.Background(), "EG_10")
	if err != nil {
		t.Fatalf("GetRecording error: %v", err)
	}
	if result.DurationMs != 22_880 {
		t.Fatalf("DurationMs = %d, want 22880", result.DurationMs)
	}
	if result.Bytes != 347_462 {
		t.Fatalf("Bytes = %d, want 347462", result.Bytes)
	}
	if result.Key != "org/a/audio.ogg" {
		t.Fatalf("Key = %q", result.Key)
	}
}

func TestGetRecordingReportsMissingEgress(t *testing.T) {
	t.Parallel()

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeProto(t, w, &lkproto.ListEgressResponse{})
	}))
	defer ts.Close()

	client, err := NewEgressClient(testEgressConfig(t, ts.URL))
	if err != nil {
		t.Fatalf("NewEgressClient error: %v", err)
	}

	if _, err := client.GetRecording(context.Background(), "EG_missing"); !errors.Is(err, ErrRecordingNotFound) {
		t.Fatalf("error = %v, want ErrRecordingNotFound", err)
	}
}

func TestNewEgressClientRefusesWhenDisabled(t *testing.T) {
	t.Parallel()

	cfg := testEgressConfig(t, "http://localhost:7880")
	cfg.EgressEnabled = false

	if _, err := NewEgressClient(cfg); !errors.Is(err, ErrEgressDisabled) {
		t.Fatalf("error = %v, want ErrEgressDisabled", err)
	}
}

func TestNoopEgressClientIsSafe(t *testing.T) {
	t.Parallel()

	client := NewNoopEgressClient()
	ctx := context.Background()

	if _, err := client.StartRoomAudioRecording(ctx, StartRecordingInput{}); !errors.Is(err, ErrEgressDisabled) {
		t.Fatalf("StartRoomAudioRecording error = %v", err)
	}
	if err := client.StopRecording(ctx, "EG_1"); err != nil {
		t.Fatalf("StopRecording error = %v, want nil", err)
	}
	if _, err := client.GetRecording(ctx, "EG_1"); !errors.Is(err, ErrEgressDisabled) {
		t.Fatalf("GetRecording error = %v", err)
	}
}

func TestMapEgressStatus(t *testing.T) {
	t.Parallel()

	testCases := map[lkproto.EgressStatus]RecordingStatus{
		lkproto.EgressStatus_EGRESS_STARTING:      RecordingStatusStarting,
		lkproto.EgressStatus_EGRESS_ACTIVE:        RecordingStatusActive,
		lkproto.EgressStatus_EGRESS_ENDING:        RecordingStatusEnding,
		lkproto.EgressStatus_EGRESS_COMPLETE:      RecordingStatusComplete,
		lkproto.EgressStatus_EGRESS_ABORTED:       RecordingStatusAborted,
		lkproto.EgressStatus_EGRESS_FAILED:        RecordingStatusFailed,
		lkproto.EgressStatus_EGRESS_LIMIT_REACHED: RecordingStatusFailed,
	}

	for status, want := range testCases {
		if got := MapEgressStatus(status); got != want {
			t.Fatalf("MapEgressStatus(%v) = %q, want %q", status, got, want)
		}
	}
}

func TestConfigDerivesEgressURLFromWebSocketURL(t *testing.T) {
	t.Parallel()

	if got := httpFromWebSocketURL("wss://livekit.example.com/"); got != "https://livekit.example.com" {
		t.Fatalf("httpFromWebSocketURL = %q", got)
	}
	if got := httpFromWebSocketURL("ws://localhost:7880"); got != "http://localhost:7880" {
		t.Fatalf("httpFromWebSocketURL = %q", got)
	}
	if got := httpFromWebSocketURL("http://localhost:7880"); got != "" {
		t.Fatalf("httpFromWebSocketURL = %q, want empty", got)
	}
}
