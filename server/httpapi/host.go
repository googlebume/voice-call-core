package httpapi

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/engine"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/prompt"
	"github.com/googlebume/voice-call-core/server/session"
	"github.com/googlebume/voice-call-core/server/telephony"
	"github.com/googlebume/voice-call-core/server/voices"
)

// tenant decides whose data the caller works with: its own, or the one it names.
func (p Principal) tenant(named string) (string, error) {
	if p.TenantID == "" {
		if named == "" {
			return "", invalid("tenant_id is required")
		}
		return named, nil
	}
	if named != "" && named != p.TenantID {
		return "", fmt.Errorf("%w: this key belongs to another tenant", fault.ErrForbidden)
	}
	return p.TenantID, nil
}

func (p Principal) requireAll() error {
	if p.TenantID != "" {
		return fmt.Errorf("%w: this needs a key for all tenants", fault.ErrForbidden)
	}
	return nil
}

func (s *Server) createSession(w http.ResponseWriter, r *http.Request, p Principal) error {
	var request engine.SessionRequest
	if err := readJSON(r, &request); err != nil {
		return err
	}
	var err error
	if request.TenantID, err = p.tenant(request.TenantID); err != nil {
		return err
	}
	if err := allow(s.createRate, request.TenantID+"\n"+request.UserID); err != nil {
		return err
	}
	started, err := s.engine.CreateSession(r.Context(), request)
	if err != nil {
		return err
	}
	s.writeStarted(w, started)
	return nil
}

func (s *Server) writeStarted(w http.ResponseWriter, started engine.Started) {
	until := time.Now().Add(clientTokenTTL)
	if started.Session == nil {
		writeJSON(w, http.StatusAccepted, object{
			"status": "queued", "queue": ticketView(started.Ticket, started.Position, started.PollAfter),
			"client_token": s.clients.issue(kindTicket, started.Ticket.ID, until),
		})
		return
	}
	writeJSON(w, http.StatusCreated, object{
		"status": "ready", "session": clientSessionView(started.Session, s.engine.Timing(started.Session)),
		"connection": connectionView(started.Token), "client_token": s.clients.issue(kindSession, started.Session.ID, until),
	})
}

func (s *Server) listSessions(w http.ResponseWriter, r *http.Request, p Principal) error {
	query := r.URL.Query()
	tenant, err := p.tenant(query.Get("tenant_id"))
	if err != nil {
		return err
	}
	before, limit, err := paging(r)
	if err != nil {
		return err
	}
	rows, err := s.engine.Store().Sessions(r.Context(), postgres.SessionFilter{
		TenantID: tenant, UserID: query.Get("user_id"), Status: session.Status(query.Get("status")), Before: before, Limit: limit,
	})
	if err != nil {
		return err
	}
	views, next := make([]object, 0, len(rows)), ""
	for i := range rows {
		views = append(views, sessionView(&rows[i], s.engine.Timing(&rows[i])))
		next = cursor(rows[i].CreatedAt, rows[i].ID)
	}
	return ok(w, object{"sessions": views, "next": nextPage(next, len(rows), limit)})
}

func (s *Server) getSession(w http.ResponseWriter, r *http.Request, p Principal) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	report, err := s.engine.Report(r.Context(), p.TenantID, id)
	if err != nil {
		return err
	}
	return ok(w, reportView(report, s.engine.Timing(report.Session)))
}

func (s *Server) endSession(w http.ResponseWriter, r *http.Request, p Principal) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	row, err := s.engine.End(r.Context(), p.TenantID, id)
	if err != nil {
		return err
	}
	return ok(w, sessionView(row, s.engine.Timing(row)))
}

func (s *Server) tenantUsage(w http.ResponseWriter, r *http.Request, p Principal) error {
	query := r.URL.Query()
	tenant, err := p.tenant(query.Get("tenant_id"))
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	from, to := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC), now
	for name, target := range map[string]*time.Time{"from": &from, "to": &to} {
		if raw := query.Get(name); raw != "" {
			if *target, err = time.Parse(time.RFC3339, raw); err != nil {
				return invalid(name + " must be an RFC 3339 time")
			}
		}
	}
	lines, err := s.engine.Store().TenantUsage(r.Context(), tenant, from, to)
	if err != nil {
		return err
	}
	seconds, err := s.engine.Store().SecondsUsed(r.Context(), tenant, query.Get("user_id"), from, to, now)
	if err != nil {
		return err
	}
	cost, incomplete := 0.0, false
	for _, line := range lines {
		cost += line.CostUSD
		incomplete = incomplete || line.UnpricedReports > 0
	}
	return ok(w, object{
		"tenant_id": tenant, "from": from, "to": to, "talk_seconds": seconds.Tenant, "user_talk_seconds": seconds.User,
		"models": lines, "model_cost_usd": cost, "cost_incomplete": incomplete,
	})
}

func (s *Server) listVoices(w http.ResponseWriter, r *http.Request, _ Principal) error {
	provider, model := aimodel.Provider(r.URL.Query().Get("provider")), r.URL.Query().Get("model")
	list := voices.All()
	if provider != "" {
		list = voices.ByProvider(provider)
		if model != "" {
			list = voices.VoicesForModel(provider, model)
		}
	}
	views := make([]object, 0, len(list))
	for _, voice := range list {
		owner, err := voices.ProviderOf(voice)
		if err != nil {
			return err
		}
		tone, err := voices.ToneOf(voice)
		if err != nil {
			return err
		}
		views = append(views, object{"id": voice, "provider": owner, "tone": tone})
	}
	return ok(w, object{"voices": views})
}

func (s *Server) getLimits(w http.ResponseWriter, r *http.Request, p Principal) error {
	tenant, err := p.tenant(r.PathValue("tenant"))
	if err != nil {
		return err
	}
	limits, err := s.engine.Store().TenantLimits(r.Context(), tenant)
	if err != nil {
		return err
	}
	return ok(w, limits)
}

func (s *Server) putLimits(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	var limits postgres.Limits
	if err := readJSON(r, &limits); err != nil {
		return err
	}
	limits.TenantID = r.PathValue("tenant")
	if err := session.ValidateExternalID("tenant_id", limits.TenantID); err != nil {
		return err
	}
	for name, value := range map[string]*int{"max_concurrent": limits.MaxConcurrent, "tenant_minutes": limits.TenantMinutes, "user_minutes": limits.UserMinutes} {
		if value != nil && (*value < 0 || *value > 100_000_000 || (name == "max_concurrent" && *value == 0)) {
			return engine.InvalidFields{name: "out_of_range"}
		}
	}
	if (limits.PeriodStart == nil) != (limits.PeriodEnd == nil) || (limits.PeriodStart != nil && !limits.PeriodStart.Before(*limits.PeriodEnd)) {
		return invalid("give both period_start and period_end, in this order")
	}
	if err := s.engine.Store().SaveTenantLimits(r.Context(), limits); err != nil {
		return err
	}
	return ok(w, limits)
}

// promptOwner is the tenant of a prompt; an empty one is a prompt for all tenants.
func promptOwner(r *http.Request, p Principal) (string, string, error) {
	id, tenant := r.PathValue("prompt"), r.URL.Query().Get("tenant_id")
	if !prompt.ValidID(id) {
		return "", "", invalid("the prompt id may have letters, digits, dots, dashes and underscores")
	}
	if tenant == "" && p.TenantID == "" {
		return "", id, nil
	}
	tenant, err := p.tenant(tenant)
	return tenant, id, err
}

func (s *Server) getPrompt(w http.ResponseWriter, r *http.Request, p Principal) error {
	tenant, id, err := promptOwner(r, p)
	if err != nil {
		return err
	}
	row, err := s.engine.Store().Prompt(r.Context(), tenant, id)
	if err != nil {
		return err
	}
	return ok(w, row)
}

func (s *Server) putPrompt(w http.ResponseWriter, r *http.Request, p Principal) error {
	tenant, id, err := promptOwner(r, p)
	if err != nil {
		return err
	}
	var template prompt.Template
	if err := readJSON(r, &template); err != nil {
		return err
	}
	if strings.TrimSpace(template.Text) == "" || len(template.Text) > 200_000 {
		return engine.InvalidFields{"text": "must be 1 to 200000 bytes"}
	}
	row, err := s.engine.Store().SavePrompt(r.Context(), postgres.Prompt{TenantID: tenant, ID: id, Text: template.Text, Defaults: template.Defaults})
	if err != nil {
		return err
	}
	return ok(w, row)
}

func (s *Server) deletePrompt(w http.ResponseWriter, r *http.Request, p Principal) error {
	tenant, id, err := promptOwner(r, p)
	if err != nil {
		return err
	}
	if err := s.engine.Store().DeletePrompt(r.Context(), tenant, id); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (s *Server) createCalls(w http.ResponseWriter, r *http.Request, p Principal) error {
	var request engine.CallRequest
	if err := readJSON(r, &request); err != nil {
		return err
	}
	var err error
	if request.Session.TenantID, err = p.tenant(request.Session.TenantID); err != nil {
		return err
	}
	calls, err := s.engine.CreateCalls(r.Context(), request)
	if err != nil {
		return err
	}
	views := make([]object, 0, len(calls))
	for _, item := range calls {
		views = append(views, callView(item))
	}
	writeJSON(w, http.StatusCreated, object{"calls": views})
	return nil
}

func (s *Server) listCalls(w http.ResponseWriter, r *http.Request, p Principal) error {
	query := r.URL.Query()
	tenant, err := p.tenant(query.Get("tenant_id"))
	if err != nil {
		return err
	}
	before, limit, err := paging(r)
	if err != nil {
		return err
	}
	rows, err := s.engine.Store().Calls(r.Context(), postgres.CallFilter{
		TenantID: tenant, UserID: query.Get("user_id"), Status: call.Status(query.Get("status")),
		Direction: call.Direction(query.Get("direction")), Before: before, Limit: limit,
	})
	if err != nil {
		return err
	}
	views, next := make([]object, 0, len(rows)), ""
	for i := range rows {
		views = append(views, callView(&rows[i]))
		next = cursor(rows[i].CreatedAt, rows[i].ID)
	}
	return ok(w, object{"calls": views, "next": nextPage(next, len(rows), limit)})
}

func (s *Server) getCall(w http.ResponseWriter, r *http.Request, p Principal) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	row, dials, err := s.engine.Call(r.Context(), p.TenantID, id)
	if err != nil {
		return err
	}
	view := callView(row)
	view["dials"] = dials
	return ok(w, view)
}

func (s *Server) cancelCall(w http.ResponseWriter, r *http.Request, p Principal) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	row, err := s.engine.CancelCall(r.Context(), p.TenantID, id)
	if err != nil {
		return err
	}
	return ok(w, callView(row))
}

func (s *Server) rescheduleCall(w http.ResponseWriter, r *http.Request, p Principal) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var schedule call.Schedule
	if err := readJSON(r, &schedule); err != nil {
		return err
	}
	row, err := s.engine.RescheduleCall(r.Context(), p.TenantID, id, schedule)
	if err != nil {
		return err
	}
	return ok(w, callView(row))
}

func (s *Server) listTrunks(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	rows, err := s.engine.Store().Trunks(r.Context())
	if err != nil {
		return err
	}
	views := make([]object, 0, len(rows))
	for _, row := range rows {
		views = append(views, trunkView(row))
	}
	return ok(w, object{"trunks": views})
}

func (s *Server) getTrunk(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	row, err := s.engine.Store().Trunk(r.Context(), r.PathValue("trunk"))
	if err != nil {
		return err
	}
	return ok(w, trunkView(*row))
}

func (s *Server) putTrunk(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	var body struct {
		telephony.Settings
		Password string `json:"password"`
	}
	if err := readJSON(r, &body); err != nil {
		return err
	}
	row, err := s.engine.SaveTrunk(r.Context(), r.PathValue("trunk"), body.Settings, body.Password)
	if err != nil {
		return err
	}
	return ok(w, trunkView(*row))
}

func (s *Server) deleteTrunk(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	if err := s.engine.Store().DeleteTrunk(r.Context(), r.PathValue("trunk")); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (s *Server) checkTrunk(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	var body struct {
		TenantID string        `json:"tenant_id"`
		Phone    string        `json:"phone"`
		Voice    session.Voice `json:"voice"`
		Locale   string        `json:"locale"`
	}
	if err := readJSON(r, &body); err != nil {
		return err
	}
	if body.TenantID == "" {
		body.TenantID = "line-check"
	}
	row, err := s.engine.CheckLine(r.Context(), body.TenantID, r.PathValue("trunk"), body.Phone, body.Voice, body.Locale)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, callView(row))
	return nil
}

func (s *Server) listInboundLines(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	rows, err := s.engine.Store().InboundLines(r.Context())
	if err != nil {
		return err
	}
	views := make([]object, 0, len(rows))
	for _, row := range rows {
		views = append(views, inboundLineView(row))
	}
	return ok(w, object{"inbound_lines": views})
}

func (s *Server) getInboundLine(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	row, err := s.engine.Store().InboundLine(r.Context(), r.PathValue("line"))
	if err != nil {
		return err
	}
	return ok(w, inboundLineView(*row))
}

func (s *Server) putInboundLine(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	var request engine.InboundLineRequest
	if err := readJSON(r, &request); err != nil {
		return err
	}
	row, err := s.engine.SaveInboundLine(r.Context(), r.PathValue("line"), request)
	if err != nil {
		return err
	}
	return ok(w, inboundLineView(*row))
}

func (s *Server) deleteInboundLine(w http.ResponseWriter, r *http.Request, p Principal) error {
	if err := p.requireAll(); err != nil {
		return err
	}
	if err := s.engine.DeleteInboundLine(r.Context(), r.PathValue("line")); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func paging(r *http.Request) (*postgres.Cursor, int, error) {
	limit := 50
	if raw := r.URL.Query().Get("limit"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 200 {
			return nil, 0, invalid("limit must be between 1 and 200")
		}
		limit = value
	}
	raw := r.URL.Query().Get("after")
	if raw == "" {
		return nil, limit, nil
	}
	plain, err := base64.RawURLEncoding.DecodeString(raw)
	stamp, id, found := strings.Cut(string(plain), " ")
	at, timeErr := time.Parse(time.RFC3339Nano, stamp)
	parsed, idErr := uuid.Parse(id)
	if err != nil || !found || timeErr != nil || idErr != nil {
		return nil, 0, invalid("after is not a page mark of this API")
	}
	return &postgres.Cursor{CreatedAt: at, ID: parsed}, limit, nil
}

func cursor(at time.Time, id uuid.UUID) string {
	return base64.RawURLEncoding.EncodeToString([]byte(at.UTC().Format(time.RFC3339Nano) + " " + id.String()))
}

func nextPage(last string, count, limit int) any {
	if count < limit {
		return nil
	}
	return last
}
