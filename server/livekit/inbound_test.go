package livekit

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	lkproto "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

func TestEnsureInboundLine(t *testing.T) {
	missing := func([]byte) (proto.Message, *twirpFailure) {
		return nil, &twirpFailure{status: 404, code: "not_found", msg: "object cannot be found"}
	}
	var trunk lkproto.CreateSIPInboundTrunkRequest
	var rule lkproto.CreateSIPDispatchRuleRequest
	handlers := map[string]func([]byte) (proto.Message, *twirpFailure){
		"UpdateSIPInboundTrunk": missing, "UpdateSIPDispatchRule": missing,
		"ListSIPInboundTrunk": func([]byte) (proto.Message, *twirpFailure) { return &lkproto.ListSIPInboundTrunkResponse{}, nil },
		"ListSIPDispatchRule": func([]byte) (proto.Message, *twirpFailure) { return &lkproto.ListSIPDispatchRuleResponse{}, nil },
		"CreateSIPInboundTrunk": func(body []byte) (proto.Message, *twirpFailure) {
			return &lkproto.SIPInboundTrunkInfo{SipTrunkId: "ST_new"}, unmarshal(t, body, &trunk)
		},
		"CreateSIPDispatchRule": func(body []byte) (proto.Message, *twirpFailure) {
			return &lkproto.SIPDispatchRuleInfo{SipDispatchRuleId: "SDR_new"}, unmarshal(t, body, &rule)
		},
	}
	fake, server := newFakeSIPServer(t, handlers)
	client := NewSIPClient(testSIPConfig(server.URL))
	in := InboundLineInput{
		Line: InboundLineIDs{TrunkID: "ST_old", RuleID: "SDR_old"}, LineID: "office", Name: "agent-inbound-office", AgentName: "agent",
		Numbers: []string{"+380440000001"}, AllowedAddresses: []string{"203.0.113.7"}, AuthUsername: "u", AuthPassword: "p4ssw0rd", RingingTimeout: 30 * time.Second,
	}
	ids, err := client.EnsureInboundLine(context.Background(), in)
	if err != nil || ids != (InboundLineIDs{TrunkID: "ST_new", RuleID: "SDR_new"}) {
		t.Fatalf("lost line not made again: %+v %v", ids, err)
	}
	if trunk.Trunk.AuthPassword != "p4ssw0rd" || !slices.Equal(trunk.Trunk.Numbers, in.Numbers) || trunk.Trunk.RingingTimeout.AsDuration() != 30*time.Second {
		t.Fatalf("trunk %v", &trunk)
	}
	agent := rule.DispatchRule.RoomConfig.Agents[0]
	if agent.AgentName != "agent" || agent.Metadata != `{"inbound_line_id":"office"}` || !slices.Equal(rule.DispatchRule.TrunkIds, []string{"ST_new"}) {
		t.Fatalf("rule %v", &rule)
	}

	// The trunk exists in LiveKit, but its id was lost on the way to the database.
	handlers["ListSIPInboundTrunk"] = func([]byte) (proto.Message, *twirpFailure) {
		return &lkproto.ListSIPInboundTrunkResponse{Items: []*lkproto.SIPInboundTrunkInfo{{SipTrunkId: "ST_kept", Name: in.Name}}}, nil
	}
	handlers["UpdateSIPInboundTrunk"] = func([]byte) (proto.Message, *twirpFailure) { return &lkproto.SIPInboundTrunkInfo{}, nil }
	handlers["CreateSIPDispatchRule"] = func([]byte) (proto.Message, *twirpFailure) {
		return nil, &twirpFailure{status: 400, code: "invalid_argument", msg: "bad p4ssw0rd"}
	}
	fake.calls = nil
	in.Line = InboundLineIDs{}
	ids, err = client.EnsureInboundLine(context.Background(), in)
	if err == nil || ids.TrunkID != "ST_kept" || slices.Contains(fake.calls, "CreateSIPInboundTrunk") {
		t.Fatalf("%+v %v %v", ids, err, fake.calls)
	}
	if strings.Contains(err.Error(), "p4ssw0rd") {
		t.Fatalf("the password is in the error: %v", err)
	}
}

func TestDeleteInboundLineTwice(t *testing.T) {
	missing := func([]byte) (proto.Message, *twirpFailure) {
		return nil, &twirpFailure{status: 404, code: "not_found", msg: "gone"}
	}
	_, server := newFakeSIPServer(t, map[string]func([]byte) (proto.Message, *twirpFailure){"DeleteSIPTrunk": missing, "DeleteSIPDispatchRule": missing})
	if err := NewSIPClient(testSIPConfig(server.URL)).DeleteInboundLine(context.Background(), InboundLineIDs{TrunkID: "a", RuleID: "b"}); err != nil {
		t.Fatal(err)
	}
}

func unmarshal(t *testing.T, body []byte, into proto.Message) *twirpFailure {
	if err := proto.Unmarshal(body, into); err != nil {
		t.Error(err)
	}
	return nil
}
