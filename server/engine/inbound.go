package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
	"github.com/googlebume/voice-call-core/server/telephony"
)

const (
	// Variables every prompt of an inbound call may use. An unknown number is "unknown".
	VariableCaller = "CALLER_NUMBER"
	VariableCalled = "CALLED_NUMBER"

	routeTimeout = 4 * time.Second // the caller is listening to the ringing
	// A call ringing longer than this has lost its agent. LiveKit gives up after 2 minutes at most.
	ringingMax     = 3 * time.Minute
	lineRetryAfter = time.Minute
	sipCallIDMax   = 255
)

// InboundLineRequest is all a person sets up to receive calls.
type InboundLineRequest struct {
	telephony.InboundSettings
	// Password for Username. Empty keeps the stored one; no username removes it.
	Password string `json:"password"`
	// Session describes the talk. Without user_id the caller's number becomes one: phone:+380….
	Session SessionRequest `json:"session"`
	// AfterHoursSession answers outside Hours. Without it such calls are refused.
	AfterHoursSession *SessionRequest `json:"after_hours_session"`
}

// SaveInboundLine stores the line and sets LiveKit up for it. As with a trunk, a refusal of
// LiveKit is the state of the line and not an error; it is tried again every minute.
func (e *Engine) SaveInboundLine(ctx context.Context, id string, request InboundLineRequest) (*telephony.InboundLine, error) {
	if !telephony.ValidTrunkID(id) {
		return nil, InvalidFields{"id": "invalid"}
	}
	line, err := e.store.InboundLine(ctx, id)
	if errors.Is(err, fault.ErrNotFound) {
		line, err = &telephony.InboundLine{ID: id}, nil
	}
	if err != nil {
		return nil, err
	}
	settings := request.InboundSettings.WithDefaults()
	if fields := settings.Validate(request.Password, request.Password != "" || len(line.PasswordSealed) > 0); len(fields) > 0 {
		return nil, InvalidFields(fields)
	}
	lines, err := e.store.InboundLines(ctx)
	if err != nil {
		return nil, err
	}
	for _, other := range lines {
		for _, number := range settings.Numbers {
			for _, taken := range other.Settings.Numbers {
				if other.ID != id && telephony.SameNumber(number, taken) {
					return nil, InvalidFields{"numbers": fmt.Sprintf("%s belongs to line %s", number, other.ID)}
				}
			}
		}
	}
	line.Settings = settings
	if line.Session, err = e.inboundTemplate(ctx, request.Session); err != nil {
		return nil, fmt.Errorf("session: %w", err)
	}
	line.AfterHoursSession = nil
	if after := request.AfterHoursSession; after != nil {
		if settings.Hours == nil {
			return nil, InvalidFields{"after_hours_session": "needs hours"}
		}
		if after.TenantID == "" {
			after.TenantID = request.Session.TenantID
		}
		if line.AfterHoursSession, err = e.inboundTemplate(ctx, *after); err != nil {
			return nil, fmt.Errorf("after_hours_session: %w", err)
		}
	}
	if settings.Username == "" {
		line.PasswordSealed = nil
	} else if request.Password != "" {
		if e.set.SecretKey == nil {
			return nil, fmt.Errorf("%w: set a secret key before saving a SIP password", fault.ErrValidation)
		}
		if line.PasswordSealed, err = e.set.SecretKey.Seal([]byte(request.Password)); err != nil {
			return nil, fmt.Errorf("seal the password: %w", err)
		}
	}
	password, err := e.openPassword(line.PasswordSealed)
	if err != nil {
		return nil, err
	}
	// Saved before LiveKit is asked: calls may arrive the moment it agrees.
	line.Status, line.Error = telephony.TrunkError, "LiveKit has not been set up yet"
	if err := e.store.SaveInboundLine(ctx, line); err != nil {
		return nil, err
	}
	if err := e.syncInboundLine(ctx, line, password); err != nil {
		return nil, err
	}
	e.log.Info("inbound line saved", "line_id", id, "status", line.Status)
	return e.store.InboundLine(ctx, id)
}

// inboundTemplate checks the session of a line the way an incoming call will build it.
func (e *Engine) inboundTemplate(ctx context.Context, request SessionRequest) ([]byte, error) {
	raw, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	probe := prepareInbound(request, "+10000000000", "+10000000000")
	if e.inbound != nil {
		// The router may add variables or the whole prompt; that shows only during a call.
		probe.SystemPrompt, probe.PromptID = "check", ""
	}
	if err := validateOwner(probe); err != nil {
		return nil, err
	}
	id := uuid.New()
	_, err = e.build(ctx, probe, session.ChannelPhone, &id)
	return raw, err
}

func prepareInbound(request SessionRequest, caller, called string) SessionRequest {
	named := func(number, empty string) string {
		if number == "" {
			return empty
		}
		return number
	}
	if request.UserID == "" {
		request.UserID = "phone:" + named(caller, telephony.AnonymousCaller)
	}
	variables := map[string]string{VariableCaller: named(caller, "unknown"), VariableCalled: named(called, "unknown")}
	maps.Copy(variables, request.Variables)
	request.Variables = variables
	return request
}

func (e *Engine) syncInboundLine(ctx context.Context, line *telephony.InboundLine, password string) error {
	settings := line.Settings
	ids, err := e.lk.SIP.EnsureInboundLine(ctx, livekit.InboundLineInput{
		Line:   livekit.InboundLineIDs{TrunkID: line.LiveKitTrunkID, RuleID: line.LiveKitRuleID},
		LineID: line.ID, Name: e.set.AgentName + "-inbound-" + line.ID, AgentName: e.set.AgentName,
		Numbers: settings.Numbers, AllowedAddresses: settings.AllowedAddresses,
		AuthUsername: settings.Username, AuthPassword: password, Encryption: settings.Encryption,
		RingingTimeout: time.Duration(settings.RingingSeconds) * time.Second,
		// Only a last resort: every session has its own limit, and the server keeps it.
		MaxCallDuration: session.DurationMaxSeconds*time.Second + callMargin,
	})
	line.LiveKitTrunkID, line.LiveKitRuleID = ids.TrunkID, ids.RuleID
	line.Status, line.Error = telephony.TrunkReady, ""
	if err != nil {
		line.Status, line.Error = telephony.TrunkError, truncate(err.Error(), dialDetailMax)
		e.log.Warn("inbound line not synced", "line_id", line.ID, "error", err)
	}
	return e.store.SetInboundState(ctx, *line)
}

func (e *Engine) recoverInboundLines(ctx context.Context) {
	lines, err := e.store.InboundLines(ctx)
	if err != nil {
		e.log.Warn("inbound lines not listed", "error", err)
		return
	}
	for _, line := range lines {
		if line.Status == telephony.TrunkReady || e.now().Sub(line.UpdatedAt) < lineRetryAfter {
			continue
		}
		password, err := e.openPassword(line.PasswordSealed)
		if err == nil {
			err = e.syncInboundLine(ctx, &line, password)
		}
		if err != nil {
			e.log.Warn("inbound line not recovered", "line_id", line.ID, "error", err)
		}
	}
}

// DeleteInboundLine frees the number. Its past calls stay in the history.
func (e *Engine) DeleteInboundLine(ctx context.Context, id string) error {
	line, err := e.store.InboundLine(ctx, id)
	if err != nil {
		return err
	}
	busy, err := e.store.LiveInboundCalls(ctx, id)
	if err != nil {
		return err
	}
	if busy > 0 {
		return fmt.Errorf("%w: the line has live calls; pause it and delete it later", fault.ErrConflict)
	}
	if line.LiveKitTrunkID != "" || line.LiveKitRuleID != "" {
		if err := e.lk.SIP.DeleteInboundLine(ctx, livekit.InboundLineIDs{TrunkID: line.LiveKitTrunkID, RuleID: line.LiveKitRuleID}); err != nil {
			return unavailable("remove the line from LiveKit", err)
		}
	}
	return e.store.DeleteInboundLine(ctx, id)
}

// InboundCall is an incoming call as the host's router sees it.
type InboundCall struct {
	LineID string `json:"line_id"`
	// From is empty when the caller hides the number.
	From       string `json:"from"`
	To         string `json:"to"`
	SIPCallID  string `json:"sip_call_id"`
	AfterHours bool   `json:"after_hours"`
	// Session is what the line would answer with.
	Session SessionRequest `json:"session"`
}

// InboundRouter lets the host recognise the caller and choose the talk. It returns the session to
// hold, usually InboundCall.Session with changes. fault.ErrForbidden or a fault.Limit refuses the
// call, and so does an outage: the line cannot know whom it would let in.
type InboundRouter interface {
	Route(ctx context.Context, call InboundCall) (SessionRequest, error)
}

// InboundArrival is what the agent worker reports about the caller in its room.
type InboundArrival struct {
	LineID, Room, Identity, From, To, SIPCallID string
}

// AcceptInbound decides on a ringing call. A nil session with a reason means the agent must hang
// up without answering. Asking again about the same call gives the same answer.
func (e *Engine) AcceptInbound(ctx context.Context, arrival InboundArrival) (*session.Session, call.FailureReason, error) {
	if arrival.SIPCallID == "" || len(arrival.SIPCallID) > sipCallIDMax || arrival.Room == "" || arrival.Identity == "" {
		return nil, "", fmt.Errorf("%w: room, participant_identity and sip_call_id are required", fault.ErrValidation)
	}
	line, err := e.store.InboundLine(ctx, arrival.LineID)
	if err != nil {
		return nil, "", err
	}
	caller, called := line.Settings.Caller(arrival.From), truncate(strings.TrimSpace(arrival.To), 64)
	for _, number := range line.Settings.Numbers {
		if telephony.SameNumber(number, called) {
			called = number // providers write the same number with and without the plus
		}
	}
	log := e.log.With("line_id", line.ID, "from", telephony.MaskNumber(caller), "sip_call_id", arrival.SIPCallID)
	open := line.Settings.Hours.Open(e.now())
	template := line.Session
	if !open && line.AfterHoursSession != nil {
		template = line.AfterHoursSession
	}
	var request SessionRequest
	if err := json.Unmarshal(template, &request); err != nil {
		return nil, "", fmt.Errorf("read the session of line %s: %w", line.ID, err)
	}
	request = prepareInbound(request, caller, called)

	save := func(row *session.Session, reason call.FailureReason) (*call.Call, error) {
		raw, err := json.Marshal(request)
		if err != nil {
			return nil, err
		}
		item, err := call.NewInbound(call.InboundParams{
			TenantID: request.TenantID, UserID: request.UserID, LineID: line.ID, SIPCallID: arrival.SIPCallID,
			Caller: caller, CalledNumber: called, LinePriceUSD: line.Settings.PricePerMinuteUSD, Request: raw, Now: e.now(),
		})
		if err != nil {
			return nil, err
		}
		if row == nil {
			if err := item.Fail(reason, e.now()); err != nil {
				return nil, err
			}
			return e.store.AddInboundCall(ctx, item, nil, e.event(EventCallFinished, item.TenantID, nil, &item.ID, 0))
		}
		item.SessionID, item.DurationLimitSeconds = &row.ID, row.DurationLimitSeconds
		row.CallID, row.Room, row.Identity = &item.ID, arrival.Room, arrival.Identity
		return e.store.AddInboundCall(ctx, item, row, nil)
	}
	again := func(item *call.Call) (*session.Session, call.FailureReason, error) {
		if item.SessionID == nil {
			return nil, item.FailureReason, nil
		}
		row, err := e.store.Session(ctx, *item.SessionID)
		if err != nil {
			return nil, "", err
		}
		if row.IsTerminal() || row.Room != arrival.Room {
			return nil, call.FailureInternalError, nil
		}
		return row, "", nil
	}
	refuse := func(reason call.FailureReason, cause error) (*session.Session, call.FailureReason, error) {
		log.Info("inbound call refused", "reason", reason, "error", cause)
		existing, err := save(nil, reason)
		if err != nil {
			return nil, "", err
		}
		if existing != nil {
			return again(existing)
		}
		return nil, reason, nil
	}

	switch {
	case line.Settings.Paused:
		return refuse(call.FailureLinePaused, nil)
	case !line.Settings.Serves(caller):
		return refuse(call.FailureCallerBlocked, nil)
	case !open && line.AfterHoursSession == nil:
		return refuse(call.FailureOutsideHours, nil)
	}
	if e.inbound != nil {
		routeCtx, cancel := context.WithTimeout(ctx, routeTimeout)
		routed, err := e.inbound.Route(routeCtx, InboundCall{
			LineID: line.ID, From: caller, To: called, SIPCallID: arrival.SIPCallID, AfterHours: !open, Session: request,
		})
		cancel()
		if err != nil {
			return refuse(refusalReason(err, call.FailureNotAllowed), err)
		}
		if err := validateOwner(routed); err != nil {
			return refuse(call.FailureRequestInvalid, err)
		}
		request = routed
	}
	subject := Subject{TenantID: request.TenantID, UserID: request.UserID, Phone: caller, Metadata: request.Metadata}
	if err := e.policy.Authorize(ctx, ActionAnswer, subject); err != nil {
		return refuse(refusalReason(err, call.FailureNotAllowed), err)
	}
	limits, err := e.policy.Limits(ctx, request.TenantID, request.UserID)
	if err != nil {
		return refuse(call.FailureInternalError, err)
	}
	if err := e.checkMinutes(ctx, limits, request.TenantID, request.UserID, 0); err != nil {
		return refuse(refusalReason(err, call.FailureMinutesExhausted), err)
	}
	probe := uuid.New() // the real call id is set together with the call
	row, err := e.build(ctx, request, session.ChannelPhone, &probe)
	if err != nil {
		return refuse(refusalReason(err, call.FailureRequestInvalid), err)
	}
	existing, err := save(row, "")
	switch {
	case errors.Is(err, postgres.ErrLinesBusy):
		return refuse(call.FailureLinesBusy, nil)
	case err != nil:
		return nil, "", err
	case existing != nil:
		return again(existing)
	}
	log.Info("inbound call accepted", "session_id", row.ID, "call_id", row.CallID, "tenant_id", row.TenantID)
	return row, "", nil
}

func refusalReason(err error, refused call.FailureReason) call.FailureReason {
	if isRefusal(err) {
		return refused
	}
	return call.FailureInternalError
}

// answerInbound marks an inbound call as answered: the talk has started.
func (e *Engine) answerInbound(ctx context.Context, row *session.Session) error {
	item, err := e.store.Call(ctx, *row.CallID)
	if err != nil || item.Status != call.StatusRinging || row.StartedAt == nil {
		return err
	}
	_, err = e.store.UpdateCall(ctx, item.ID, func(item *call.Call) ([]postgres.Event, error) {
		if item.Status != call.StatusRinging {
			return nil, nil
		}
		return e.event(EventCallAnswered, item.TenantID, &row.ID, &item.ID, 0), item.Answer(row.ID, *row.StartedAt)
	})
	return err
}

// sweepRinging repairs inbound calls whose agent died before it answered.
func (e *Engine) sweepRinging(ctx context.Context) {
	calls, err := e.store.CallsIn(ctx, call.StatusRinging, e.now(), sweepBatch)
	if err != nil {
		e.log.Warn("ringing calls not listed", "error", err)
		return
	}
	for _, item := range calls {
		row, err := e.store.Session(ctx, *item.SessionID)
		switch {
		case err != nil:
		case row.IsTerminal():
			e.completeCall(ctx, item.ID, row)
		case row.StartedAt != nil:
			err = e.answerInbound(ctx, row)
		case e.now().Sub(item.CreatedAt) > ringingMax:
			e.endLost(ctx, row, session.EndError, "", "nobody answered it")
		}
		if err != nil {
			e.log.Warn("ringing call not checked", "call_id", item.ID, "error", err)
		}
	}
}

// HTTPInbound asks the host's service: it gets an InboundCall and answers {"reject": true} or
// {"session": {...}}. The session needs only the fields to change; variables and metadata are
// added to those of the line.
type HTTPInbound struct {
	URL    string
	Token  string
	Client *http.Client
}

func (h HTTPInbound) Route(ctx context.Context, call InboundCall) (SessionRequest, error) {
	body, err := json.Marshal(call)
	if err != nil {
		return SessionRequest{}, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.URL, bytes.NewReader(body))
	if err != nil {
		return SessionRequest{}, err
	}
	request.Header.Set("Content-Type", "application/json")
	if h.Token != "" {
		request.Header.Set("Authorization", "Bearer "+h.Token)
	}
	client := h.Client
	if client == nil {
		client = http.DefaultClient
	}
	response, err := client.Do(request)
	if err != nil {
		return SessionRequest{}, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return SessionRequest{}, fmt.Errorf("inbound service: HTTP %d", response.StatusCode)
	}
	var answer struct {
		Reject  bool            `json:"reject"`
		Session json.RawMessage `json:"session"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&answer); err != nil {
		return SessionRequest{}, fmt.Errorf("inbound service: %w", err)
	}
	if answer.Reject {
		return SessionRequest{}, fmt.Errorf("%w: the host refused the call", fault.ErrForbidden)
	}
	return overlay(call.Session, answer.Session)
}

func overlay(base SessionRequest, changes json.RawMessage) (SessionRequest, error) {
	if len(changes) == 0 || string(changes) == "null" {
		return base, nil
	}
	var prompt struct {
		SystemPrompt string `json:"system_prompt"`
		PromptID     string `json:"prompt_id"`
	}
	if err := json.Unmarshal(changes, &prompt); err != nil {
		return SessionRequest{}, fmt.Errorf("inbound service: %w", err)
	}
	// A new prompt takes the place of the old one, whichever way each of them is given.
	if prompt.SystemPrompt != "" || prompt.PromptID != "" {
		base.SystemPrompt, base.PromptID = "", ""
	}
	decoder := json.NewDecoder(bytes.NewReader(changes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&base); err != nil {
		return SessionRequest{}, fmt.Errorf("inbound service: %w", err)
	}
	return base, nil
}
