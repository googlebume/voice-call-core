// Package httpapi puts the engine on HTTP. Three kinds of callers use it: the host's backend
// (/v1, API key), the browser (/v1/client, client token) and the agent worker (/internal/v1,
// shared secret). LiveKit calls /webhooks/livekit.
package httpapi

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"net/http"
	"runtime/debug"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/engine"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/ratelimit"
)

const (
	maxBody        = 2 << 20
	clientTokenTTL = 6 * time.Hour
)

type Options struct {
	Engine *engine.Engine
	// Auth signs in the host's backend; APIKeys is the ready-made one.
	Auth Authenticator
	// ClientSecret signs client tokens, InternalToken is shared with the agent worker. Both need
	// at least 32 characters.
	ClientSecret  string
	InternalToken string
	// Webhooks checks LiveKit's webhooks. Nil turns the endpoint off.
	Webhooks livekit.WebhookVerifier
	// Origins may call the client endpoints from a browser; "*" allows all.
	Origins []string
	Rates   Rates
	Logger  *slog.Logger
}

// Rates are requests per minute; zero means the default.
type Rates struct {
	API             int // 1200 per API key
	Client          int // 120 per client token
	SessionsPerUser int // 10 new sessions per user
}

type Server struct {
	engine  *engine.Engine
	auth    Authenticator
	clients clientTokens
	token   string
	hooks   livekit.WebhookVerifier
	origins []string
	log     *slog.Logger

	apiRate, clientRate, createRate *ratelimit.Memory
}

func New(o Options) (*Server, error) {
	if o.Engine == nil || o.Auth == nil {
		return nil, errors.New("httpapi: an engine and an authenticator are required")
	}
	if len(o.ClientSecret) < minSecret || len(o.InternalToken) < minSecret {
		return nil, errors.New("httpapi: the client secret and the internal token need at least 32 characters")
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
	return &Server{
		engine: o.Engine, auth: o.Auth, clients: clientTokens{secret: []byte(o.ClientSecret)}, token: o.InternalToken,
		hooks: o.Webhooks, origins: o.Origins, log: o.Logger,
		apiRate: perMinute(o.Rates.API, 1200), clientRate: perMinute(o.Rates.Client, 120), createRate: perMinute(o.Rates.SessionsPerUser, 10),
	}, nil
}

func (s *Server) Close() {
	s.apiRate.Close()
	s.clientRate.Close()
	s.createRate.Close()
}

type handler func(w http.ResponseWriter, r *http.Request) error

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	api := func(pattern string, fn func(http.ResponseWriter, *http.Request, Principal) error) {
		mux.Handle(pattern, s.handle(func(w http.ResponseWriter, r *http.Request) error {
			caller, err := s.auth.Authenticate(r)
			if err != nil {
				return errUnauthorized
			}
			if err := allow(s.apiRate, caller.Name); err != nil {
				return err
			}
			return fn(w, r, caller)
		}))
	}
	api("POST /v1/sessions", s.createSession)
	api("GET /v1/sessions", s.listSessions)
	api("GET /v1/sessions/{id}", s.getSession)
	api("POST /v1/sessions/{id}/end", s.endSession)
	api("GET /v1/usage", s.tenantUsage)
	api("GET /v1/voices", s.listVoices)
	api("GET /v1/tenants/{tenant}/limits", s.getLimits)
	api("PUT /v1/tenants/{tenant}/limits", s.putLimits)
	api("GET /v1/prompts/{prompt}", s.getPrompt)
	api("PUT /v1/prompts/{prompt}", s.putPrompt)
	api("DELETE /v1/prompts/{prompt}", s.deletePrompt)
	api("POST /v1/calls", s.createCalls)
	api("GET /v1/calls", s.listCalls)
	api("GET /v1/calls/{id}", s.getCall)
	api("POST /v1/calls/{id}/cancel", s.cancelCall)
	api("POST /v1/calls/{id}/reschedule", s.rescheduleCall)
	api("GET /v1/trunks", s.listTrunks)
	api("GET /v1/trunks/{trunk}", s.getTrunk)
	api("PUT /v1/trunks/{trunk}", s.putTrunk)
	api("DELETE /v1/trunks/{trunk}", s.deleteTrunk)
	api("POST /v1/trunks/{trunk}/check", s.checkTrunk)
	api("GET /v1/inbound-lines", s.listInboundLines)
	api("GET /v1/inbound-lines/{line}", s.getInboundLine)
	api("PUT /v1/inbound-lines/{line}", s.putInboundLine)
	api("DELETE /v1/inbound-lines/{line}", s.deleteInboundLine)

	client := func(pattern, kind string, fn func(http.ResponseWriter, *http.Request, uuid.UUID) error) {
		mux.Handle(pattern, s.cors(s.handle(func(w http.ResponseWriter, r *http.Request) error {
			id, err := pathID(r)
			if err != nil || !s.clients.allows(bearer(r), kind, id, time.Now()) {
				return errUnauthorized
			}
			if err := allow(s.clientRate, kind+id.String()); err != nil {
				return err
			}
			return fn(w, r, id)
		})))
	}
	client("GET /v1/client/sessions/{id}", kindSession, s.clientState)
	client("POST /v1/client/sessions/{id}/token", kindSession, s.clientToken)
	client("POST /v1/client/sessions/{id}/pause", kindSession, s.clientPause)
	client("POST /v1/client/sessions/{id}/end", kindSession, s.clientEnd)
	client("GET /v1/client/queue/{id}", kindTicket, s.clientQueue)
	client("DELETE /v1/client/queue/{id}", kindTicket, s.clientLeaveQueue)
	mux.Handle("OPTIONS /v1/client/", s.cors(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })))

	internal := func(pattern string, fn handler) {
		mux.Handle(pattern, s.handle(func(w http.ResponseWriter, r *http.Request) error {
			if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Internal-Token")), []byte(s.token)) != 1 {
				return errUnauthorized
			}
			return fn(w, r)
		}))
	}
	internal("POST /internal/v1/inbound-calls", s.inboundCall)
	internal("GET /internal/v1/sessions/{id}/agent-config", s.agentConfig)
	internal("POST /internal/v1/sessions/{id}/events", s.agentEvent)
	internal("POST /internal/v1/sessions/{id}/kb-lookup", s.knowledgeLookup)

	if s.hooks != nil {
		mux.Handle("POST /webhooks/livekit", s.handle(s.liveKitWebhook))
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.Handle("GET /readyz", s.handle(func(w http.ResponseWriter, r *http.Request) error {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := s.engine.Store().Ping(ctx); err != nil {
			return errors.Join(fault.ErrUnavailable, err)
		}
		w.WriteHeader(http.StatusOK)
		return nil
	}))
	return mux
}

func (s *Server) handle(fn handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if value := recover(); value != nil {
				s.log.Error("request panicked", "path", r.URL.Path, "panic", value, "stack", string(debug.Stack()))
				s.fail(w, r, errors.New("internal error"))
			}
		}()
		r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		if err := fn(w, r); err != nil {
			s.fail(w, r, err)
		}
	})
}

func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && (slices.Contains(s.origins, origin) || slices.Contains(s.origins, "*")) {
			header := w.Header()
			header.Set("Access-Control-Allow-Origin", origin)
			header.Add("Vary", "Origin")
			header.Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
			header.Set("Access-Control-Allow-Methods", "GET, POST, DELETE")
			header.Set("Access-Control-Max-Age", "600")
		}
		next.ServeHTTP(w, r)
	})
}

type tooManyRequests struct{ wait time.Duration }

func (tooManyRequests) Error() string { return "too many requests, slow down" }

// fail turns an error into {"error": {"code", "message", ...}}. Unknown errors go to the log and
// not to the caller.
func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	status, code, message := http.StatusInternalServerError, "internal_error", "something went wrong"
	details := object{}
	var limit *fault.Limit
	var active *postgres.ActiveSessionError
	var fields engine.InvalidFields
	var field *call.FieldError
	var busy tooManyRequests
	var tooLarge *http.MaxBytesError
	switch {
	case errors.Is(err, errUnauthorized):
		status, code, message = http.StatusUnauthorized, "unauthorized", "the key or token is missing or wrong"
	case errors.As(err, &busy):
		status, code, message = http.StatusTooManyRequests, "rate_limited", busy.Error()
		w.Header().Set("Retry-After", strconv.Itoa(max(int(math.Ceil(busy.wait.Seconds())), 1)))
	case errors.As(err, &limit):
		status, code, message = limitStatus(limit.Code), limit.Code, limit.Message
	case errors.As(err, &active):
		status, code, message = http.StatusConflict, "active_session_exists", active.Error()
		details["session_id"], details["channel"] = active.SessionID, active.Channel
	case errors.As(err, &fields):
		status, code, message = http.StatusUnprocessableEntity, "validation_failed", "some fields are wrong"
		details["fields"] = fields
	case errors.As(err, &field):
		status, code, message = http.StatusUnprocessableEntity, "validation_failed", err.Error()
		details["fields"] = map[string]string{field.Field: field.Reason}
	case errors.As(err, &tooLarge):
		status, code, message = http.StatusRequestEntityTooLarge, "too_large", "the request is too large"
	case errors.Is(err, fault.ErrValidation):
		status, code, message = http.StatusUnprocessableEntity, "validation_failed", err.Error()
	case errors.Is(err, fault.ErrNotFound):
		status, code, message = http.StatusNotFound, "not_found", err.Error()
	case errors.Is(err, fault.ErrForbidden):
		status, code, message = http.StatusForbidden, "forbidden", err.Error()
	case errors.Is(err, fault.ErrConflict):
		status, code, message = http.StatusConflict, "conflict", err.Error()
	case errors.Is(err, fault.ErrUnavailable):
		status, code, message = http.StatusServiceUnavailable, "unavailable", "a service this needs does not answer, try again"
	}
	if status >= 500 {
		s.log.Error("request failed", "method", r.Method, "path", r.URL.Path, "status", status, "error", err)
	}
	details["code"], details["message"] = code, message
	writeJSON(w, status, object{"error": details})
}

func limitStatus(code string) int {
	switch code {
	case "tenant_minutes_exhausted", "user_minutes_exhausted":
		return http.StatusPaymentRequired
	case "session_ended":
		return http.StatusGone
	case "queue_full":
		return http.StatusTooManyRequests
	}
	return http.StatusConflict
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func ok(w http.ResponseWriter, body any) error {
	writeJSON(w, http.StatusOK, body)
	return nil
}

// readJSON refuses unknown fields: a typo in a limit must not pass as "no limit".
func readJSON(r *http.Request, into any) error { return decode(r, into, true) }

// readReport reads what the agent worker sends. A newer worker may know more fields than we do.
func readReport(r *http.Request, into any) error { return decode(r, into, false) }

func decode(r *http.Request, into any, strict bool) error {
	decoder := json.NewDecoder(r.Body)
	if strict {
		decoder.DisallowUnknownFields()
	}
	err := decoder.Decode(into)
	var tooLarge *http.MaxBytesError
	if err == nil && decoder.Decode(&struct{}{}) != io.EOF {
		err = errors.New("more than one JSON value")
	}
	if err != nil && !errors.As(err, &tooLarge) {
		return invalid("the body is not the expected JSON: " + err.Error())
	}
	return err
}

type invalidError string

func invalid(message string) error       { return invalidError(message) }
func (e invalidError) Error() string     { return string(e) }
func (e invalidError) Is(err error) bool { return err == fault.ErrValidation }

func pathID(r *http.Request) (uuid.UUID, error) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return uuid.Nil, fault.ErrNotFound
	}
	return id, nil
}

func perMinute(value, fallback int) *ratelimit.Memory {
	if value <= 0 {
		value = fallback
	}
	return ratelimit.NewMemory(ratelimit.Config{Capacity: value, RefillRate: time.Minute / time.Duration(value), TTL: 5 * time.Minute})
}

func allow(limiter *ratelimit.Memory, key string) error {
	if allowed, wait := limiter.Reserve(key); !allowed {
		return tooManyRequests{wait: wait}
	}
	return nil
}
