package livekit

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/livekit/protocol/auth"
	lkproto "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

func writeTwirpError(t *testing.T, w http.ResponseWriter, status int, code string, msg string) {
	t.Helper()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if _, err := w.Write([]byte(`{"code":"` + code + `","msg":"` + msg + `"}`)); err != nil {
		t.Fatalf("write error: %v", err)
	}
}

func roomGrant(t *testing.T, header string) *auth.VideoGrant {
	t.Helper()
	token := strings.TrimPrefix(header, "Bearer ")
	verifier, err := auth.ParseAPIToken(token)
	if err != nil {
		t.Fatalf("parse token: %v", err)
	}
	_, claims, err := verifier.Verify("devsecretdevsecretdevsecretdevsecret")
	if err != nil {
		t.Fatalf("verify token: %v", err)
	}
	return claims.Video
}

func TestExistingRoomsListsOnlyTheAskedNames(t *testing.T) {
	t.Parallel()

	var gotPath string
	var gotGrant *auth.VideoGrant
	var gotRequest lkproto.ListRoomsRequest
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotGrant = roomGrant(t, r.Header.Get("Authorization"))
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read body: %v", err)
			return
		}
		if err := proto.Unmarshal(body, &gotRequest); err != nil {
			t.Errorf("unmarshal request: %v", err)
			return
		}
		writeProto(t, w, &lkproto.ListRoomsResponse{Rooms: []*lkproto.Room{{Name: "call-browser-a"}}})
	}))
	defer ts.Close()

	rooms, err := NewRoomService(testEgressConfig(t, ts.URL))
	if err != nil {
		t.Fatalf("NewRoomService error: %v", err)
	}
	existing, err := rooms.ExistingRooms(context.Background(), []string{"call-browser-a", "call-phone-b"})
	if err != nil {
		t.Fatalf("ExistingRooms error: %v", err)
	}

	if !strings.HasSuffix(gotPath, "/twirp/livekit.RoomService/ListRooms") {
		t.Fatalf("path = %q", gotPath)
	}
	if gotGrant == nil || !gotGrant.RoomList || gotGrant.RoomAdmin || gotGrant.RoomCreate {
		t.Fatalf("grant = %+v, want room list only", gotGrant)
	}
	if strings.Join(gotRequest.GetNames(), ",") != "call-browser-a,call-phone-b" {
		t.Fatalf("names = %v", gotRequest.GetNames())
	}
	if !existing["call-browser-a"] || existing["call-phone-b"] {
		t.Fatalf("existing = %v", existing)
	}
}

func TestExistingRoomsSkipsTheCallWithoutNames(t *testing.T) {
	t.Parallel()

	calls := 0
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		writeProto(t, w, &lkproto.ListRoomsResponse{})
	}))
	defer ts.Close()

	rooms, err := NewRoomService(testEgressConfig(t, ts.URL))
	if err != nil {
		t.Fatalf("NewRoomService error: %v", err)
	}
	existing, err := rooms.ExistingRooms(context.Background(), nil)
	if err != nil || len(existing) != 0 || calls != 0 {
		t.Fatalf("ExistingRooms(nil) = %v, %v; calls = %d", existing, err, calls)
	}
}

func TestExistingRoomsReportsAnOutage(t *testing.T) {
	t.Parallel()

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeTwirpError(t, w, http.StatusServiceUnavailable, "unavailable", "down")
	}))
	defer ts.Close()

	rooms, err := NewRoomService(testEgressConfig(t, ts.URL))
	if err != nil {
		t.Fatalf("NewRoomService error: %v", err)
	}
	existing, err := rooms.ExistingRooms(context.Background(), []string{"call-browser-a"})
	if !errors.Is(err, ErrRoomServiceUnavailable) || existing != nil {
		t.Fatalf("ExistingRooms() = %v, %v; want ErrRoomServiceUnavailable", existing, err)
	}
}

func TestDeleteRoom(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		respond func(t *testing.T, w http.ResponseWriter)
		wantErr error
	}{
		{
			name:    "deleted",
			respond: func(t *testing.T, w http.ResponseWriter) { writeProto(t, w, &lkproto.DeleteRoomResponse{}) },
		},
		{
			name: "already gone",
			respond: func(t *testing.T, w http.ResponseWriter) {
				writeTwirpError(t, w, http.StatusNotFound, "not_found", "requested room does not exist")
			},
			wantErr: ErrRoomNotFound,
		},
		{
			name: "outage",
			respond: func(t *testing.T, w http.ResponseWriter) {
				writeTwirpError(t, w, http.StatusInternalServerError, "internal", "boom")
			},
			wantErr: ErrRoomServiceUnavailable,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			var gotPath string
			var gotGrant *auth.VideoGrant
			var gotRequest lkproto.DeleteRoomRequest
			ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotPath = r.URL.Path
				gotGrant = roomGrant(t, r.Header.Get("Authorization"))
				body, err := io.ReadAll(r.Body)
				if err != nil {
					t.Errorf("read body: %v", err)
					return
				}
				if err := proto.Unmarshal(body, &gotRequest); err != nil {
					t.Errorf("unmarshal request: %v", err)
					return
				}
				tt.respond(t, w)
			}))
			defer ts.Close()

			rooms, err := NewRoomService(testEgressConfig(t, ts.URL))
			if err != nil {
				t.Fatalf("NewRoomService error: %v", err)
			}
			err = rooms.DeleteRoom(context.Background(), "call-browser-a")
			if tt.wantErr == nil && err != nil {
				t.Fatalf("DeleteRoom error: %v", err)
			}
			if tt.wantErr != nil && !errors.Is(err, tt.wantErr) {
				t.Fatalf("DeleteRoom error = %v, want %v", err, tt.wantErr)
			}
			if !strings.HasSuffix(gotPath, "/twirp/livekit.RoomService/DeleteRoom") || gotRequest.GetRoom() != "call-browser-a" {
				t.Fatalf("path = %q room = %q", gotPath, gotRequest.GetRoom())
			}
			if gotGrant == nil || !gotGrant.RoomCreate || gotGrant.Room != "call-browser-a" {
				t.Fatalf("grant = %+v, want room create for the room", gotGrant)
			}
		})
	}
}

func TestRoomHasAgent(t *testing.T) {
	t.Parallel()

	participants := func(kinds ...lkproto.ParticipantInfo_Kind) func(t *testing.T, w http.ResponseWriter) {
		return func(t *testing.T, w http.ResponseWriter) {
			response := &lkproto.ListParticipantsResponse{}
			for _, kind := range kinds {
				response.Participants = append(response.Participants, &lkproto.ParticipantInfo{Identity: kind.String(), Kind: kind})
			}
			writeProto(t, w, response)
		}
	}
	tests := []struct {
		name    string
		respond func(t *testing.T, w http.ResponseWriter)
		want    bool
		wantErr error
	}{
		{name: "agent present", respond: participants(lkproto.ParticipantInfo_SIP, lkproto.ParticipantInfo_AGENT), want: true},
		{name: "only the callee", respond: participants(lkproto.ParticipantInfo_SIP, lkproto.ParticipantInfo_EGRESS)},
		{name: "empty room", respond: participants()},
		{
			name: "room gone",
			respond: func(t *testing.T, w http.ResponseWriter) {
				writeTwirpError(t, w, http.StatusNotFound, "not_found", "requested room does not exist")
			},
			wantErr: ErrRoomNotFound,
		},
		{
			name: "outage",
			respond: func(t *testing.T, w http.ResponseWriter) {
				writeTwirpError(t, w, http.StatusInternalServerError, "internal", "boom")
			},
			wantErr: ErrRoomServiceUnavailable,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			var gotPath string
			var gotGrant *auth.VideoGrant
			var gotRequest lkproto.ListParticipantsRequest
			ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotPath = r.URL.Path
				gotGrant = roomGrant(t, r.Header.Get("Authorization"))
				body, err := io.ReadAll(r.Body)
				if err != nil {
					t.Errorf("read body: %v", err)
					return
				}
				if err := proto.Unmarshal(body, &gotRequest); err != nil {
					t.Errorf("unmarshal request: %v", err)
					return
				}
				tt.respond(t, w)
			}))
			defer ts.Close()

			rooms, err := NewRoomService(testEgressConfig(t, ts.URL))
			if err != nil {
				t.Fatalf("NewRoomService error: %v", err)
			}
			got, err := rooms.RoomHasAgent(context.Background(), "call-browser-a")
			if tt.wantErr == nil && err != nil {
				t.Fatalf("RoomHasAgent error: %v", err)
			}
			if tt.wantErr != nil && !errors.Is(err, tt.wantErr) {
				t.Fatalf("RoomHasAgent error = %v, want %v", err, tt.wantErr)
			}
			if got != tt.want {
				t.Fatalf("RoomHasAgent = %v, want %v", got, tt.want)
			}
			if !strings.HasSuffix(gotPath, "/twirp/livekit.RoomService/ListParticipants") || gotRequest.GetRoom() != "call-browser-a" {
				t.Fatalf("path = %q room = %q", gotPath, gotRequest.GetRoom())
			}
			if gotGrant == nil || !gotGrant.RoomAdmin || gotGrant.Room != "call-browser-a" || gotGrant.RoomCreate {
				t.Fatalf("grant = %+v, want room admin for the room", gotGrant)
			}
		})
	}
}
