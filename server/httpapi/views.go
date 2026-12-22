package httpapi

import (
	"encoding/json"
	"time"

	"github.com/googlebume/voice-call-core/server/call"
	"github.com/googlebume/voice-call-core/server/engine"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/session"
	"github.com/googlebume/voice-call-core/server/telephony"
)

type object = map[string]any

func recordingView(row *session.Session) any {
	if row.RecordingStatus == session.RecordingNone {
		return nil
	}
	return object{
		"status": row.RecordingStatus, "key": row.RecordingKey, "mime": row.RecordingMime,
		"duration_ms": row.RecordingDurationMs, "bytes": row.RecordingBytes, "error": row.RecordingError,
	}
}

// sessionView leaves the system prompt out: it is the host's know-how and must not end up in logs
// or in a browser.
func sessionView(row *session.Session, timing engine.Timing) object {
	return object{
		"id": row.ID, "tenant_id": row.TenantID, "user_id": row.UserID, "call_id": row.CallID,
		"status": row.Status, "channel": row.Channel, "profile": row.Profile,
		"participant_name": row.ParticipantName, "locale": row.Locale, "prompt_id": row.PromptID,
		"voice": row.Voice, "metadata": row.Metadata,
		"duration_limit_seconds": row.DurationLimitSeconds, "closing": row.Closing,
		"started_at": row.StartedAt, "ended_at": row.EndedAt, "end_reason": row.EndReason, "outcome": row.Outcome,
		"recording": recordingView(row), "timing": timing, "created_at": row.CreatedAt,
	}
}

// clientSessionView is what a browser may know about its own session.
func clientSessionView(row *session.Session, timing engine.Timing) object {
	return object{
		"id": row.ID, "status": row.Status, "end_reason": row.EndReason, "outcome": row.Outcome,
		"duration_limit_seconds": row.DurationLimitSeconds, "started_at": row.StartedAt, "ended_at": row.EndedAt, "timing": timing,
	}
}

func connectionView(token *livekit.IssuedToken) object {
	return object{"url": token.URL, "token": token.Token, "room": token.Room, "identity": token.Identity, "expires_at": token.ExpiresAt}
}

func ticketView(ticket *postgres.Ticket, position int, pollAfter time.Duration) object {
	return object{"id": ticket.ID, "position": position, "poll_after_seconds": int(pollAfter.Seconds())}
}

func callView(row *call.Call) object {
	return object{
		"id": row.ID, "tenant_id": row.TenantID, "user_id": row.UserID, "direction": row.Direction, "trunk_id": row.TrunkID, "line_id": row.LineID, "kind": row.Kind,
		"phone": row.Phone, "called_number": row.CalledNumber, "status": row.Status, "failure_reason": row.FailureReason, "session_id": row.SessionID,
		"schedule": object{"kind": row.ScheduleKind, "window": row.Window}, "scheduled_at": row.ScheduledAt,
		"next_attempt_at": row.NextAttemptAt, "attempts_made": row.AttemptsMade, "max_attempts": row.MaxAttempts, "retry_minutes": row.RetryMinutes,
		"answered_at": row.AnsweredAt, "ended_at": row.EndedAt, "talk_seconds": row.TalkSeconds, "created_at": row.CreatedAt,
	}
}

func trunkView(row telephony.Trunk) object {
	return object{
		"id": row.ID, "settings": row.Settings, "has_password": len(row.PasswordSealed) > 0,
		"status": row.Status, "error": row.Error, "updated_at": row.UpdatedAt,
	}
}

func inboundLineView(row telephony.InboundLine) object {
	view := object{
		"id": row.ID, "settings": row.Settings, "has_password": len(row.PasswordSealed) > 0,
		"session": json.RawMessage(row.Session), "after_hours_session": nil,
		"status": row.Status, "error": row.Error, "updated_at": row.UpdatedAt,
	}
	if row.AfterHoursSession != nil {
		view["after_hours_session"] = json.RawMessage(row.AfterHoursSession)
	}
	return view
}

func reportView(report engine.Report, timing engine.Timing) object {
	view := sessionView(report.Session, timing)
	view["transcript"] = report.Turns
	view["usage"] = report.Usage
	view["cost_usd"] = report.CostUSD
	view["cost_incomplete"] = report.Unpriced
	return view
}

// EventEncoder shapes webhook bodies like the answers of this API.
func EventEncoder(timing func(*session.Session) engine.Timing) func(engine.Event) any {
	return func(event engine.Event) any {
		body := object{"id": event.ID, "type": event.Type, "tenant_id": event.TenantID, "occurred_at": event.OccurredAt}
		if event.Report != nil {
			body["session"] = reportView(*event.Report, timing(event.Report.Session))
		}
		if event.Call != nil {
			view := callView(event.Call)
			view["dials"] = event.Dials
			body["call"] = view
		}
		return body
	}
}

func agentConfigView(config engine.AgentConfig) object {
	row := config.Session
	outcomes := row.Outcomes
	if outcomes == nil {
		outcomes = []session.Outcome{}
	}
	metadata := row.Metadata
	if metadata == nil {
		metadata = map[string]string{}
	}
	return object{
		"session_id": row.ID, "profile": row.Profile, "channel": row.Channel, "call_direction": config.Direction,
		"locale": row.Locale, "follow_spoken_language": row.FollowLanguage, "system_prompt": row.SystemPrompt,
		"realtime_model": row.Voice.Model, "voice_provider": row.Voice.Provider, "transcribe_model": row.Voice.TranscribeModel,
		"realtime_voice": row.Voice.Voice, "temperature": row.Voice.Temperature, "speed": row.Voice.Speed,
		"vad_silence_ms": row.Voice.VADSilenceMs, "vad_prefix_padding_ms": row.Voice.VADPrefixPaddingMs,
		"live_backend_model": row.Voice.BackendModel, "live_backend_reasoning_effort": row.Voice.BackendEffort,
		"duration_limit_seconds": row.DurationLimitSeconds, "greeting_mode": row.Greeting,
		"kb_lookup_enabled": config.Knowledge, "kb_lookup_max_calls": config.KnowledgeCalls,
		"soft_min_seconds": row.SoftMinSeconds, "soft_max_seconds": row.SoftMaxSeconds,
		"wrap_up_after_seconds": config.Window.WrapUpAfter, "overtime_after_seconds": config.Window.OvertimeAfter, "end_by_seconds": config.Window.EndBy,
		"is_resume": row.ResumeCount > 0, "resume_count": row.ResumeCount, "away_seconds": row.AwayTotalMs / 1000,
		"turn_index_base": config.TurnIndexBase, "transcript_offset_base_ms": config.Elapsed.Milliseconds(),
		"remaining_seconds": int(config.Remaining.Seconds()), "absence_grace_seconds": int(config.AbsenceGrace.Seconds()),
		"history": config.History, "previous_resume_lines": config.ResumeLines, "outcomes": outcomes, "metadata": metadata,
	}
}
