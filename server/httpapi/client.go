package httpapi

import (
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	lkproto "github.com/livekit/protocol/livekit"

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/engine"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/pricing"
	"github.com/googlebume/voice-call-core/server/session"
)

func (s *Server) clientState(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	row, err := s.engine.Session(r.Context(), "", id)
	if err != nil {
		return err
	}
	return ok(w, clientSessionView(row, s.engine.Timing(row)))
}

func (s *Server) clientToken(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	row, token, err := s.engine.Token(r.Context(), "", id)
	if err != nil {
		return err
	}
	return ok(w, object{"session": clientSessionView(row, s.engine.Timing(row)), "connection": connectionView(token)})
}

func (s *Server) clientPause(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	var body struct {
		Paused *bool `json:"paused"`
	}
	if err := readJSON(r, &body); err != nil {
		return err
	}
	if body.Paused == nil {
		return invalid("paused is required")
	}
	row, err := s.engine.SetPaused(r.Context(), "", id, *body.Paused)
	if err != nil {
		return err
	}
	return ok(w, clientSessionView(row, s.engine.Timing(row)))
}

func (s *Server) clientEnd(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	row, err := s.engine.End(r.Context(), "", id)
	if err != nil {
		return err
	}
	return ok(w, clientSessionView(row, s.engine.Timing(row)))
}

func (s *Server) clientQueue(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	started, err := s.engine.PollTicket(r.Context(), id)
	if err != nil {
		return err
	}
	s.writeStarted(w, started)
	return nil
}

func (s *Server) clientLeaveQueue(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	if err := s.engine.CancelTicket(r.Context(), id); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (s *Server) agentConfig(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	config, err := s.engine.AgentConfig(r.Context(), id)
	if err != nil {
		return err
	}
	return ok(w, agentConfigView(config))
}

func (s *Server) inboundCall(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		LineID    string `json:"line_id"`
		Room      string `json:"room"`
		Identity  string `json:"participant_identity"`
		From      string `json:"from"`
		To        string `json:"to"`
		SIPCallID string `json:"sip_call_id"`
	}
	if err := readReport(r, &body); err != nil {
		return err
	}
	row, reason, err := s.engine.AcceptInbound(r.Context(), engine.InboundArrival(body))
	if err != nil {
		return err
	}
	if row == nil {
		return ok(w, object{"accepted": false, "reason": reason})
	}
	return ok(w, object{"accepted": true, "session_id": row.ID})
}

type agentEventBody struct {
	Event      string    `json:"event"`
	OccurredAt time.Time `json:"occurred_at"`
	Turn       *struct {
		TurnIndex        *int   `json:"turn_index"`
		Speaker          string `json:"speaker"`
		Text             string `json:"text"`
		OffsetMs         int    `json:"offset_ms"`
		IsResumeReaction bool   `json:"is_resume_reaction"`
	} `json:"turn"`
	EndReason string `json:"end_reason"`
	Outcome   string `json:"outcome"`
	// Pointers: a counter that is missing is a mistake of the worker, not a zero.
	Usage *struct {
		Role                   string  `json:"role"`
		Provider               string  `json:"provider"`
		Model                  string  `json:"model"`
		InputTextTokens        *int64  `json:"input_text_tokens"`
		InputAudioTokens       *int64  `json:"input_audio_tokens"`
		CachedInputTextTokens  *int64  `json:"cached_input_text_tokens"`
		CachedInputAudioTokens *int64  `json:"cached_input_audio_tokens"`
		OutputTextTokens       *int64  `json:"output_text_tokens"`
		OutputAudioTokens      *int64  `json:"output_audio_tokens"`
		BilledSeconds          float64 `json:"billed_seconds"`
	} `json:"usage"`
}

func (s *Server) agentEvent(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var body agentEventBody
	if err := readReport(r, &body); err != nil {
		return err
	}
	event := engine.AgentEvent{Kind: body.Event, OccurredAt: body.OccurredAt, EndReason: session.EndReason(body.EndReason), Outcome: body.Outcome}
	if turn := body.Turn; turn != nil {
		if turn.TurnIndex == nil {
			return invalid("turn_index is required")
		}
		event.Turn = &session.Turn{
			TurnIndex: *turn.TurnIndex, Speaker: session.Speaker(turn.Speaker), Text: turn.Text,
			OffsetMs: turn.OffsetMs, IsResumeReaction: turn.IsResumeReaction,
		}
	}
	if usage := body.Usage; usage != nil {
		counters := []*int64{usage.InputTextTokens, usage.InputAudioTokens, usage.CachedInputTextTokens,
			usage.CachedInputAudioTokens, usage.OutputTextTokens, usage.OutputAudioTokens}
		for _, counter := range counters {
			if counter == nil {
				return invalid("all six token counters are required")
			}
		}
		event.Usage = &pricing.Usage{
			Role: aimodel.Role(usage.Role), Provider: aimodel.Provider(usage.Provider), Model: usage.Model,
			InputTextTokens: *counters[0], InputAudioTokens: *counters[1], CachedInputTextTokens: *counters[2],
			CachedInputAudioTokens: *counters[3], OutputTextTokens: *counters[4], OutputAudioTokens: *counters[5],
			BilledSeconds: usage.BilledSeconds,
		}
	}
	if err := s.engine.RecordAgentEvent(r.Context(), id, event); err != nil {
		return err
	}
	return ok(w, object{"ok": true})
}

func (s *Server) knowledgeLookup(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var body struct {
		Query string `json:"query"`
		TopK  int    `json:"top_k"`
	}
	if err := readReport(r, &body); err != nil {
		return err
	}
	fragments, status, err := s.engine.LookupKnowledge(r.Context(), id, body.Query, body.TopK)
	if err != nil {
		return err
	}
	return ok(w, object{"fragments": fragments, "status": status})
}

func (s *Server) liveKitWebhook(w http.ResponseWriter, r *http.Request) error {
	event, err := s.hooks.Verify(r)
	if err != nil {
		return errUnauthorized
	}
	switch event.GetEvent() {
	case livekit.WebhookEventEgressUpdated, livekit.WebhookEventEgressEnded:
		err := s.engine.EgressUpdated(r.Context(), livekit.RecordingResultFromInfo(event.GetEgressInfo()))
		// The project may record other rooms too.
		if err != nil && !errors.Is(err, fault.ErrNotFound) {
			return err
		}
	case livekit.WebhookEventParticipantLeft:
		if event.GetParticipant().GetKind() == lkproto.ParticipantInfo_AGENT {
			s.engine.AgentLeft(r.Context(), event.GetRoom().GetName())
		}
	}
	w.WriteHeader(http.StatusOK)
	return nil
}
