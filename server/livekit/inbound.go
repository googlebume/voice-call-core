package livekit

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	lkproto "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/types/known/durationpb"
)

// InboundRoomPrefix starts the names of the rooms LiveKit makes for incoming calls.
const InboundRoomPrefix = roomPrefix + "inbound"

// InboundLineInput describes a line. In LiveKit it is a pair: a trunk that lets the call in and a
// dispatch rule that opens a room of its own for it and brings the agent there.
type InboundLineInput struct {
	Line             InboundLineIDs
	LineID           string
	Name             string
	AgentName        string
	Numbers          []string
	AllowedAddresses []string
	AuthUsername     string
	AuthPassword     string
	Encryption       string
	RingingTimeout   time.Duration
	MaxCallDuration  time.Duration
}

type InboundLineIDs struct{ TrunkID, RuleID string }

// InboundMetadata is what the agent job of an incoming call starts with. There is no session yet:
// the agent asks the server for one when it sees who is calling.
type InboundMetadata struct {
	LineID string `json:"inbound_line_id"`
}

// EnsureInboundLine creates or updates the pair. The ids are valid even next to an error, so that
// what has been created is not lost.
func (c *LiveKitSIPClient) EnsureInboundLine(ctx context.Context, in InboundLineInput) (InboundLineIDs, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*c.requestTimeout)
	defer cancel()
	ids := in.Line
	fail := func(what string, err error) (InboundLineIDs, error) {
		return ids, fmt.Errorf("%w: %s: %s", ErrSIPUnavailable, what, redact(err.Error(), in.AuthPassword))
	}
	encryption, err := mediaEncryption(in.Encryption)
	if err != nil {
		return ids, err
	}
	metadata, err := json.Marshal(InboundMetadata{LineID: in.LineID})
	if err != nil {
		return ids, err
	}
	client := c.client()

	trunk := &lkproto.SIPInboundTrunkInfo{
		Name: in.Name, Numbers: in.Numbers, AllowedAddresses: in.AllowedAddresses,
		AuthUsername: in.AuthUsername, AuthPassword: in.AuthPassword,
		RingingTimeout: durationpb.New(in.RingingTimeout), MaxCallDuration: durationpb.New(in.MaxCallDuration),
		Media: &lkproto.SIPMediaConfig{Encryption: &encryption},
	}
	saveTrunk := func(id string) error {
		trunk.SipTrunkId = id
		_, err := client.UpdateSIPInboundTrunk(ctx, &lkproto.UpdateSIPInboundTrunkRequest{
			SipTrunkId: id, Action: &lkproto.UpdateSIPInboundTrunkRequest_Replace{Replace: trunk},
		})
		return err
	}
	if ids.TrunkID != "" {
		if err := saveTrunk(ids.TrunkID); isMissing(err) {
			ids.TrunkID = ""
		} else if err != nil {
			return fail("update inbound trunk", err)
		}
	}
	if ids.TrunkID == "" {
		// A trunk whose id was never saved would hold its number forever, so look for it by name.
		listed, err := client.ListSIPInboundTrunk(ctx, &lkproto.ListSIPInboundTrunkRequest{})
		if err != nil {
			return fail("list inbound trunks", err)
		}
		for _, item := range listed.GetItems() {
			if item.GetName() == in.Name {
				ids.TrunkID = item.GetSipTrunkId()
			}
		}
		if ids.TrunkID != "" {
			if err := saveTrunk(ids.TrunkID); err != nil {
				return fail("update inbound trunk", err)
			}
		} else {
			trunk.SipTrunkId = ""
			created, err := client.CreateSIPInboundTrunk(ctx, &lkproto.CreateSIPInboundTrunkRequest{Trunk: trunk})
			if err != nil {
				return fail("create inbound trunk", err)
			}
			ids.TrunkID = created.GetSipTrunkId()
		}
	}

	rule := &lkproto.SIPDispatchRuleInfo{
		Name: in.Name, TrunkIds: []string{ids.TrunkID},
		Rule: &lkproto.SIPDispatchRule{Rule: &lkproto.SIPDispatchRule_DispatchRuleIndividual{
			DispatchRuleIndividual: &lkproto.SIPDispatchRuleIndividual{RoomPrefix: InboundRoomPrefix},
		}},
		RoomConfig: &lkproto.RoomConfiguration{Agents: []*lkproto.RoomAgentDispatch{{AgentName: in.AgentName, Metadata: string(metadata)}}},
	}
	saveRule := func(id string) error {
		rule.SipDispatchRuleId = id
		_, err := client.UpdateSIPDispatchRule(ctx, &lkproto.UpdateSIPDispatchRuleRequest{
			SipDispatchRuleId: id, Action: &lkproto.UpdateSIPDispatchRuleRequest_Replace{Replace: rule},
		})
		return err
	}
	if ids.RuleID != "" {
		if err := saveRule(ids.RuleID); err == nil {
			return ids, nil
		} else if !isMissing(err) {
			return fail("update dispatch rule", err)
		}
		ids.RuleID = ""
	}
	listed, err := client.ListSIPDispatchRule(ctx, &lkproto.ListSIPDispatchRuleRequest{})
	if err != nil {
		return fail("list dispatch rules", err)
	}
	for _, item := range listed.GetItems() {
		if item.GetName() == in.Name {
			ids.RuleID = item.GetSipDispatchRuleId()
		}
	}
	if ids.RuleID != "" {
		if err := saveRule(ids.RuleID); err != nil {
			return fail("update dispatch rule", err)
		}
		return ids, nil
	}
	rule.SipDispatchRuleId = ""
	created, err := client.CreateSIPDispatchRule(ctx, &lkproto.CreateSIPDispatchRuleRequest{DispatchRule: rule})
	if err != nil {
		return fail("create dispatch rule", err)
	}
	ids.RuleID = created.GetSipDispatchRuleId()
	return ids, nil
}

// DeleteInboundLine removes the pair; a part that is already gone is fine.
func (c *LiveKitSIPClient) DeleteInboundLine(ctx context.Context, ids InboundLineIDs) error {
	ctx, cancel := context.WithTimeout(ctx, c.requestTimeout)
	defer cancel()
	client := c.client()
	if ids.RuleID != "" {
		if _, err := client.DeleteSIPDispatchRule(ctx, &lkproto.DeleteSIPDispatchRuleRequest{SipDispatchRuleId: ids.RuleID}); err != nil && !isMissing(err) {
			return fmt.Errorf("%w: delete dispatch rule: %v", ErrSIPUnavailable, err)
		}
	}
	if ids.TrunkID != "" {
		if _, err := client.DeleteSIPTrunk(ctx, &lkproto.DeleteSIPTrunkRequest{SipTrunkId: ids.TrunkID}); err != nil && !isMissing(err) {
			return fmt.Errorf("%w: delete inbound trunk: %v", ErrSIPUnavailable, err)
		}
	}
	return nil
}

func isMissing(err error) bool { return err != nil && isSIPNotFound(err) }

func mediaEncryption(value string) (lkproto.SIPMediaEncryption, error) {
	switch value {
	case "", "disable":
		return lkproto.SIPMediaEncryption_SIP_MEDIA_ENCRYPT_DISABLE, nil
	case "allow":
		return lkproto.SIPMediaEncryption_SIP_MEDIA_ENCRYPT_ALLOW, nil
	case "require":
		return lkproto.SIPMediaEncryption_SIP_MEDIA_ENCRYPT_REQUIRE, nil
	}
	return 0, fmt.Errorf("%w: unsupported encryption %q", ErrSIPUnavailable, value)
}
