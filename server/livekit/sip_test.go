package livekit

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	lkproto "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

type fakeSIPServer struct {
	mu       sync.Mutex
	calls    []string
	handlers map[string]func(body []byte) (proto.Message, *twirpFailure)
}

type twirpFailure struct {
	status int
	code   string
	msg    string
	meta   map[string]string
	delay  time.Duration
}

func newFakeSIPServer(t *testing.T, handlers map[string]func(body []byte) (proto.Message, *twirpFailure)) (*fakeSIPServer, *httptest.Server) {
	t.Helper()
	fake := &fakeSIPServer{handlers: handlers}
	server := httptest.NewServer(http.HandlerFunc(fake.serve))
	t.Cleanup(server.Close)
	return fake, server
}

func (f *fakeSIPServer) serve(w http.ResponseWriter, r *http.Request) {
	method := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	f.mu.Lock()
	f.calls = append(f.calls, method)
	handler := f.handlers[method]
	f.mu.Unlock()
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	body, err := io.ReadAll(r.Body)
	if err != nil || handler == nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	response, failure := handler(body)
	if failure != nil {
		if failure.delay > 0 {
			select {
			case <-time.After(failure.delay):
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(failure.status)
		payload, _ := json.Marshal(map[string]any{"code": failure.code, "msg": failure.msg, "meta": failure.meta})
		_, _ = w.Write(payload)
		return
	}
	raw, err := proto.Marshal(response)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/protobuf")
	_, _ = w.Write(raw)
}

func (f *fakeSIPServer) methods() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func testSIPConfig(url string) Config {
	return Config{
		URL:                  "ws://unused",
		APIKey:               "key",
		APISecret:            "secret-secret-secret",
		EgressAPIURL:         url,
		EgressRequestTimeout: 5 * time.Second,
	}
}

func trunkInput(id string) OutboundTrunkInput {
	return OutboundTrunkInput{
		TrunkID:      id,
		Name:         "voice-agent",
		Address:      "sip.example.com:5060",
		Transport:    SIPTransportUDP,
		AuthUsername: "user",
		AuthPassword: "s3cret-pass",
		Numbers:      []string{"+380501112233"},
	}
}

func TestEnsureOutboundTrunkCreatesWhenIDIsEmpty(t *testing.T) {
	var got *lkproto.CreateSIPOutboundTrunkRequest
	fake, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
		"CreateSIPOutboundTrunk": func(body []byte) (proto.Message, *twirpFailure) {
			got = &lkproto.CreateSIPOutboundTrunkRequest{}
			if err := proto.Unmarshal(body, got); err != nil {
				return nil, &twirpFailure{status: 400, code: "malformed", msg: err.Error()}
			}
			return &lkproto.SIPOutboundTrunkInfo{SipTrunkId: "ST_new"}, nil
		},
	})
	client := NewSIPClient(testSIPConfig(server.URL))

	id, err := client.EnsureOutboundTrunk(context.Background(), trunkInput(""))
	if err != nil {
		t.Fatalf("EnsureOutboundTrunk: %v", err)
	}
	if id != "ST_new" {
		t.Fatalf("trunk id = %q, want ST_new", id)
	}
	if methods := fake.methods(); len(methods) != 1 || methods[0] != "CreateSIPOutboundTrunk" {
		t.Fatalf("methods = %v, want one create", methods)
	}
	trunk := got.GetTrunk()
	if trunk.GetAddress() != "sip.example.com:5060" || trunk.GetTransport() != lkproto.SIPTransport_SIP_TRANSPORT_UDP {
		t.Fatalf("trunk = %+v", trunk)
	}
	if trunk.GetMedia().GetEncryption() != lkproto.SIPMediaEncryption_SIP_MEDIA_ENCRYPT_DISABLE {
		t.Fatalf("encryption = %v, want disable", trunk.GetMedia().GetEncryption())
	}
	if len(trunk.GetNumbers()) != 1 || trunk.GetNumbers()[0] != "+380501112233" {
		t.Fatalf("numbers = %v", trunk.GetNumbers())
	}
}

func TestEnsureOutboundTrunkRecreatesWhenUpdateIsNotFound(t *testing.T) {
	fake, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
		"UpdateSIPOutboundTrunk": func([]byte) (proto.Message, *twirpFailure) {
			return nil, &twirpFailure{status: 404, code: "not_found", msg: "trunk not found"}
		},
		"CreateSIPOutboundTrunk": func([]byte) (proto.Message, *twirpFailure) {
			return &lkproto.SIPOutboundTrunkInfo{SipTrunkId: "ST_fresh"}, nil
		},
	})
	client := NewSIPClient(testSIPConfig(server.URL))

	id, err := client.EnsureOutboundTrunk(context.Background(), trunkInput("ST_old"))
	if err != nil {
		t.Fatalf("EnsureOutboundTrunk: %v", err)
	}
	if id != "ST_fresh" {
		t.Fatalf("trunk id = %q, want ST_fresh", id)
	}
	methods := fake.methods()
	if len(methods) != 2 || methods[0] != "UpdateSIPOutboundTrunk" || methods[1] != "CreateSIPOutboundTrunk" {
		t.Fatalf("methods = %v, want update then create", methods)
	}
}

func TestEnsureOutboundTrunkUpdatesExistingTrunk(t *testing.T) {
	var got *lkproto.UpdateSIPOutboundTrunkRequest
	fake, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
		"UpdateSIPOutboundTrunk": func(body []byte) (proto.Message, *twirpFailure) {
			got = &lkproto.UpdateSIPOutboundTrunkRequest{}
			if err := proto.Unmarshal(body, got); err != nil {
				return nil, &twirpFailure{status: 400, code: "malformed", msg: err.Error()}
			}
			return &lkproto.SIPOutboundTrunkInfo{SipTrunkId: "ST_old"}, nil
		},
	})
	client := NewSIPClient(testSIPConfig(server.URL))
	input := trunkInput("ST_old")
	input.Transport = SIPTransportTLS

	id, err := client.EnsureOutboundTrunk(context.Background(), input)
	if err != nil {
		t.Fatalf("EnsureOutboundTrunk: %v", err)
	}
	if id != "ST_old" || len(fake.methods()) != 1 {
		t.Fatalf("id = %q, methods = %v", id, fake.methods())
	}
	replace := got.GetReplace()
	if got.GetSipTrunkId() != "ST_old" || replace == nil {
		t.Fatalf("update request = %+v, want a full replace of ST_old", got)
	}
	if replace.GetMedia().GetEncryption() != lkproto.SIPMediaEncryption_SIP_MEDIA_ENCRYPT_REQUIRE {
		t.Fatalf("encryption = %v, want require for tls", replace.GetMedia().GetEncryption())
	}
}

func TestEnsureOutboundTrunkErrorNeverCarriesPassword(t *testing.T) {
	_, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
		"CreateSIPOutboundTrunk": func([]byte) (proto.Message, *twirpFailure) {
			return nil, &twirpFailure{status: 400, code: "invalid_argument", msg: "bad credentials s3cret-pass"}
		},
	})
	client := NewSIPClient(testSIPConfig(server.URL))

	_, err := client.EnsureOutboundTrunk(context.Background(), trunkInput(""))
	if !errors.Is(err, ErrSIPUnavailable) {
		t.Fatalf("err = %v, want ErrSIPUnavailable", err)
	}
	if strings.Contains(err.Error(), "s3cret-pass") {
		t.Fatalf("error leaks the password: %v", err)
	}
}

func TestCreateParticipantMapsSIPStatus(t *testing.T) {
	tests := []struct {
		name    string
		failure *twirpFailure
		timeout time.Duration
		want    int
	}{
		{name: "metadata", failure: &twirpFailure{status: 500, code: "internal", msg: "call failed", meta: map[string]string{"sip_status_code": "486"}}, want: 486},
		{name: "message", failure: &twirpFailure{status: 500, code: "internal", msg: "sip call failed: last response 603 Decline"}, want: 603},
		{name: "unknown", failure: &twirpFailure{status: 500, code: "internal", msg: "media failure"}, want: 0},
		{name: "deadline", failure: &twirpFailure{status: 500, code: "internal", msg: "late", delay: time.Second}, timeout: 50 * time.Millisecond, want: 408},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got *lkproto.CreateSIPParticipantRequest
			_, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
				"CreateSIPParticipant": func(body []byte) (proto.Message, *twirpFailure) {
					got = &lkproto.CreateSIPParticipantRequest{}
					if err := proto.Unmarshal(body, got); err != nil {
						return nil, &twirpFailure{status: 400, code: "malformed", msg: err.Error()}
					}
					return nil, tt.failure
				},
			})
			client := NewSIPClient(testSIPConfig(server.URL))
			ctx := context.Background()
			if tt.timeout > 0 {
				var cancel context.CancelFunc
				ctx, cancel = context.WithTimeout(ctx, tt.timeout)
				defer cancel()
			}

			err := client.CreateParticipant(ctx, SIPCallInput{
				TrunkID: "ST_1", CallTo: "+380501112233", FromNumber: "+380441112233",
				Room: "free-room", ParticipantIdentity: "callee", ParticipantName: "Callee",
				RingingTimeout: 30 * time.Second, MaxCallDuration: 11 * time.Minute,
			})
			var callErr *SIPCallError
			if !errors.As(err, &callErr) {
				t.Fatalf("err = %v, want *SIPCallError", err)
			}
			if callErr.StatusCode != tt.want {
				t.Fatalf("status = %d, want %d", callErr.StatusCode, tt.want)
			}
			if tt.timeout == 0 {
				if !got.GetWaitUntilAnswered() || got.GetPlayDialtone() || got.GetKrispEnabled() {
					t.Fatalf("request flags = %+v", got)
				}
				if got.GetRingingTimeout().AsDuration() != 30*time.Second || got.GetMaxCallDuration().AsDuration() != 11*time.Minute {
					t.Fatalf("durations = %v %v", got.GetRingingTimeout(), got.GetMaxCallDuration())
				}
				if got.GetSipNumber() != "+380441112233" || got.GetSipCallTo() != "+380501112233" {
					t.Fatalf("numbers = %q %q", got.GetSipNumber(), got.GetSipCallTo())
				}
			}
		})
	}
}

func TestCreateParticipantSucceeds(t *testing.T) {
	_, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
		"CreateSIPParticipant": func([]byte) (proto.Message, *twirpFailure) {
			return &lkproto.SIPParticipantInfo{ParticipantId: "PA_1"}, nil
		},
	})
	client := NewSIPClient(testSIPConfig(server.URL))
	if err := client.CreateParticipant(context.Background(), SIPCallInput{TrunkID: "ST_1", CallTo: "+380501112233", Room: "r"}); err != nil {
		t.Fatalf("CreateParticipant: %v", err)
	}
}

func TestNewSIPClientWithoutURLIsNoop(t *testing.T) {
	client := NewSIPClient(Config{})
	if _, ok := client.(NoopSIPClient); !ok {
		t.Fatalf("client = %T, want NoopSIPClient", client)
	}
	if _, err := client.EnsureOutboundTrunk(context.Background(), trunkInput("")); !errors.Is(err, ErrSIPUnavailable) {
		t.Fatalf("EnsureOutboundTrunk err = %v", err)
	}
	if err := client.CreateParticipant(context.Background(), SIPCallInput{}); !errors.Is(err, ErrSIPUnavailable) {
		t.Fatalf("CreateParticipant err = %v", err)
	}
}

func TestSIPSourceCallsNoForbiddenMethod(t *testing.T) {
	source, err := os.ReadFile("sip.go")
	if err != nil {
		t.Fatalf("read sip.go: %v", err)
	}
	forbidden := []string{
		"CreateSIPInboundTrunk", "UpdateSIPInboundTrunk", "CreateSIPDispatchRule", "UpdateSIPDispatchRule",
		"DeleteSIPDispatchRule", "DeleteSIPTrunk", "ListSIPTrunk(", "ListSIPInboundTrunk",
		"ListSIPDispatchRule", "GetSIPInboundTrunk", "TransferSIPParticipant",
	}
	for _, name := range forbidden {
		if strings.Contains(string(source), name) {
			t.Fatalf("sip.go references the forbidden method %s", name)
		}
	}
	if count := strings.Count(string(source), ".ListSIPOutboundTrunk("); count != 1 {
		t.Fatalf("ListSIPOutboundTrunk calls = %d, want only the read-only probe", count)
	}
}

func TestCreateParticipantMarksPlatformFailures(t *testing.T) {
	tests := []struct {
		name    string
		failure *twirpFailure
		want    bool
	}{
		{name: "unavailable", failure: &twirpFailure{status: 503, code: "unavailable", msg: "no response from servers"}, want: true},
		{name: "internal", failure: &twirpFailure{status: 500, code: "internal", msg: "media failure"}, want: true},
		{name: "deadline code", failure: &twirpFailure{status: 504, code: "deadline_exceeded", msg: "sip service timeout"}, want: true},
		{name: "unavailable with sip status", failure: &twirpFailure{status: 503, code: "unavailable", msg: "call failed", meta: map[string]string{"sip_status_code": "503"}}, want: false},
		{name: "unavailable with last response", failure: &twirpFailure{status: 503, code: "unavailable", msg: "sip call failed: last response 486 Busy"}, want: false},
		{name: "invalid argument", failure: &twirpFailure{status: 400, code: "invalid_argument", msg: "bad trunk"}, want: false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
				"CreateSIPParticipant": func([]byte) (proto.Message, *twirpFailure) { return nil, tt.failure },
			})
			err := NewSIPClient(testSIPConfig(server.URL)).CreateParticipant(context.Background(), SIPCallInput{TrunkID: "ST_1", CallTo: "+380501112233", Room: "r"})
			var callErr *SIPCallError
			if !errors.As(err, &callErr) {
				t.Fatalf("err = %v, want *SIPCallError", err)
			}
			if callErr.PlatformUnavailable != tt.want {
				t.Fatalf("platform unavailable = %v, want %v (%v)", callErr.PlatformUnavailable, tt.want, err)
			}
		})
	}
}

// LiveKit reports an unanswered call (ringing_timeout) as twirp "canceled" without a SIP status.
func TestCreateParticipantMarksRingingTimeout(t *testing.T) {
	_, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
		"CreateSIPParticipant": func([]byte) (proto.Message, *twirpFailure) {
			return nil, &twirpFailure{status: 408, code: "canceled", msg: "sip request timeout"}
		},
	})
	err := NewSIPClient(testSIPConfig(server.URL)).CreateParticipant(context.Background(), SIPCallInput{TrunkID: "ST_1", CallTo: "+380501112233", Room: "r"})
	var callErr *SIPCallError
	if !errors.As(err, &callErr) {
		t.Fatalf("err = %v, want *SIPCallError", err)
	}
	if !callErr.RingingTimeout || callErr.PlatformUnavailable || callErr.StatusCode != 0 {
		t.Fatalf("got %+v, want a ringing timeout without SIP status", callErr)
	}
}

func TestCreateParticipantConnectionErrorIsPlatformFailure(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	server.Close()
	err := NewSIPClient(testSIPConfig(server.URL)).CreateParticipant(context.Background(), SIPCallInput{TrunkID: "ST_1", CallTo: "+380501112233", Room: "r"})
	var callErr *SIPCallError
	if !errors.As(err, &callErr) || !callErr.PlatformUnavailable || callErr.StatusCode != 0 {
		t.Fatalf("err = %#v", err)
	}
}

func TestProbeSIPListsOnlyOutboundTrunks(t *testing.T) {
	var got *lkproto.ListSIPOutboundTrunkRequest
	fake, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
		"ListSIPOutboundTrunk": func(body []byte) (proto.Message, *twirpFailure) {
			got = &lkproto.ListSIPOutboundTrunkRequest{}
			if err := proto.Unmarshal(body, got); err != nil {
				return nil, &twirpFailure{status: 400, code: "malformed", msg: err.Error()}
			}
			return &lkproto.ListSIPOutboundTrunkResponse{}, nil
		},
	})
	client := NewSIPClient(testSIPConfig(server.URL))
	if err := client.ProbeSIP(context.Background(), "ST_1"); err != nil {
		t.Fatalf("ProbeSIP: %v", err)
	}
	if methods := fake.methods(); len(methods) != 1 || methods[0] != "ListSIPOutboundTrunk" {
		t.Fatalf("methods = %v", methods)
	}
	if ids := got.GetTrunkIds(); len(ids) != 1 || ids[0] != "ST_1" {
		t.Fatalf("trunk ids = %v", ids)
	}
}

func TestProbeSIPReportsUnavailable(t *testing.T) {
	_, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){
		"ListSIPOutboundTrunk": func([]byte) (proto.Message, *twirpFailure) {
			return nil, &twirpFailure{status: 503, code: "unavailable", msg: "no response from servers"}
		},
	})
	if err := NewSIPClient(testSIPConfig(server.URL)).ProbeSIP(context.Background(), "ST_1"); !errors.Is(err, ErrSIPUnavailable) {
		t.Fatalf("err = %v, want ErrSIPUnavailable", err)
	}
	if err := (NoopSIPClient{}).ProbeSIP(context.Background(), "ST_1"); !errors.Is(err, ErrSIPUnavailable) {
		t.Fatalf("noop err = %v", err)
	}
}
