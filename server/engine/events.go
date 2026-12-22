package engine

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/postgres"
)

const (
	// The lease must outlast a whole batch of timeouts, or another process would repeat it.
	eventLease   = 2 * time.Minute
	eventTimeout = 10 * time.Second
	eventBatch   = 10
	eventGiveUp  = 48 * time.Hour
	eventRetry   = 10 * time.Second
	eventMaxWait = time.Hour
)

// Event is what the host receives. Delivery is at least once and in no strict order: use ID to
// drop repeats.
type Event struct {
	ID         uuid.UUID
	Type       string
	TenantID   string
	OccurredAt time.Time
	// Report is set for every event that has a session.
	Report *Report
	// Call and Dials are set for the events of a phone call.
	Call  *call.Call
	Dials []call.Dial
}

// Sink receives events. An error means "try again later".
type Sink interface {
	Deliver(ctx context.Context, event Event) error
}

type SinkFunc func(ctx context.Context, event Event) error

func (f SinkFunc) Deliver(ctx context.Context, event Event) error { return f(ctx, event) }

func (e *Engine) deliverEvents(ctx context.Context) {
	if e.sink == nil {
		return
	}
	for ctx.Err() == nil {
		rows, err := e.store.ClaimEvents(ctx, e.now(), eventLease, eventBatch)
		if err != nil {
			e.log.Warn("events not claimed", "error", err)
			return
		}
		for _, row := range rows {
			e.deliver(ctx, row)
		}
		if len(rows) < eventBatch {
			return
		}
	}
}

func (e *Engine) deliver(ctx context.Context, row postgres.Event) {
	event, err := e.loadEvent(ctx, row)
	if err == nil {
		deliverCtx, cancel := context.WithTimeout(ctx, eventTimeout)
		err = e.sink.Deliver(deliverCtx, event)
		cancel()
	}
	// The row may be gone together with its session: there is nothing left to tell.
	if err == nil || errors.Is(err, fault.ErrNotFound) {
		if err := e.store.DeleteEvent(ctx, row.ID); err != nil {
			e.log.Warn("delivered event not deleted", "event_id", row.ID, "error", err)
		}
		return
	}
	if e.now().Sub(row.OccurredAt) > eventGiveUp {
		e.log.Error("event dropped after two days of attempts", "event_id", row.ID, "type", row.Type, "error", err)
		_ = e.store.DeleteEvent(ctx, row.ID)
		return
	}
	wait := min(eventRetry<<min(row.Attempts-1, 10), eventMaxWait)
	e.log.Warn("event not delivered", "event_id", row.ID, "type", row.Type, "attempts", row.Attempts, "retry_in", wait, "error", err)
	if err := e.store.DeferEvent(ctx, row.ID, e.now().Add(wait), truncate(err.Error(), dialDetailMax)); err != nil {
		e.log.Warn("event not deferred", "event_id", row.ID, "error", err)
	}
}

func (e *Engine) loadEvent(ctx context.Context, row postgres.Event) (Event, error) {
	event := Event{ID: row.ID, Type: row.Type, TenantID: row.TenantID, OccurredAt: row.OccurredAt}
	if row.SessionID != nil {
		report, err := e.Report(ctx, "", *row.SessionID)
		if err != nil {
			return Event{}, err
		}
		event.Report = &report
	}
	if row.CallID != nil {
		item, dials, err := e.Call(ctx, "", *row.CallID)
		if err != nil {
			return Event{}, err
		}
		event.Call, event.Dials = item, dials
	}
	return event, nil
}

// Webhook posts events as JSON. The signature lets the receiver check who sent them:
//
//	X-Voice-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">
type Webhook struct {
	URL    string
	Secret string
	Encode func(Event) any
	Client *http.Client
}

func (w Webhook) Deliver(ctx context.Context, event Event) error {
	body, err := json.Marshal(w.Encode(event))
	if err != nil {
		return fmt.Errorf("encode event: %w", err)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, w.URL, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("webhook request: %w", err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Voice-Event", event.Type)
	request.Header.Set("X-Voice-Event-Id", event.ID.String())
	request.Header.Set("X-Voice-Signature", Sign(w.Secret, time.Now(), body))
	client := w.Client
	if client == nil {
		client = http.DefaultClient
	}
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("webhook: %w", err)
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64<<10))
	if response.StatusCode/100 != 2 {
		return fmt.Errorf("webhook: HTTP %d", response.StatusCode)
	}
	return nil
}

func Sign(secret string, at time.Time, body []byte) string {
	stamp := strconv.FormatInt(at.Unix(), 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(stamp + "."))
	mac.Write(body)
	return "t=" + stamp + ",v1=" + hex.EncodeToString(mac.Sum(nil))
}

// HTTPKnowledge posts a KnowledgeQuery to the host and expects {"fragments": ["..."]}.
type HTTPKnowledge struct {
	URL    string
	Token  string
	Client *http.Client
}

func (h HTTPKnowledge) Search(ctx context.Context, query KnowledgeQuery) ([]string, error) {
	body, err := json.Marshal(query)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.URL, bytes.NewReader(body))
	if err != nil {
		return nil, err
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
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("knowledge service: HTTP %d", response.StatusCode)
	}
	var answer struct {
		Fragments []string `json:"fragments"`
	}
	err = json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&answer)
	return answer.Fragments, err
}
