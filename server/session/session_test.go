package session

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/fault"
)

var (
	t0       = time.Date(2026, 5, 10, 9, 0, 0, 0, time.UTC)
	defaults = VoiceDefaults{
		Provider:         aimodel.ProviderOpenAI,
		Models:           map[aimodel.Provider]string{aimodel.ProviderOpenAI: "gpt-realtime-2.1", aimodel.ProviderGemini: "gemini-3.8-live"},
		Voices:           map[aimodel.Provider]string{aimodel.ProviderOpenAI: "marin", aimodel.ProviderGemini: "Kore"},
		TranscribeModels: map[aimodel.Provider]string{aimodel.ProviderOpenAI: "gpt-4o-mini-transcribe"},
		BackendModel:     "gpt-5-mini", BackendEffort: "low",
	}
)

func params() Params {
	return Params{TenantID: "acme", UserID: "u1", SystemPrompt: "Help.", DurationLimit: 600, SoftMax: 300, Now: t0}
}

func TestClosingWindows(t *testing.T) {
	cases := []struct {
		closing Closing
		limit   int
		hard    int
		want    Window
	}{
		{ClosingCeiling, 600, 600, Window{480, 0, 580}},
		{ClosingPlanned, 600, 780, Window{480, 600, 760}},
		{ClosingPlanned, 120, 180, Window{96, 120, 160}},
		{ClosingExact, 600, 620, Window{540, 0, 600}},
	}
	for _, c := range cases {
		if got := c.closing.HardLimit(c.limit); got != c.hard {
			t.Errorf("%s %d: hard limit %d, want %d", c.closing, c.limit, got, c.hard)
		}
		if got := c.closing.Window(c.limit); got != c.want {
			t.Errorf("%s %d: window %+v, want %+v", c.closing, c.limit, got, c.want)
		}
	}
	// An agent that joins later than the wrap-up time must act at once; "never" stays never.
	if got := ClosingCeiling.Window(600).ShiftedBy(500); got != (Window{1, 0, 80}) {
		t.Errorf("shifted %+v", got)
	}
}

func TestNewRefuses(t *testing.T) {
	for name, change := range map[string]func(*Params){
		"tenant with a space": func(p *Params) { p.TenantID = "a b" },
		"no user":             func(p *Params) { p.UserID = "" },
		"no prompt":           func(p *Params) { p.SystemPrompt = " " },
		"huge prompt":         func(p *Params) { p.SystemPrompt = strings.Repeat("x", systemPromptMax+1) },
		"too short":           func(p *Params) { p.DurationLimit = 5 },
		"unknown profile":     func(p *Params) { p.Profile = "robot" },
		"unknown closing":     func(p *Params) { p.Closing = "never" },
		"phone without call":  func(p *Params) { p.Channel = ChannelPhone },
		"repeated outcome":    func(p *Params) { p.Outcomes = []Outcome{{ID: "won"}, {ID: "won"}} },
		"soft limits crossed": func(p *Params) { p.SoftMin = 500 },
		"locale":              func(p *Params) { p.Locale = "Ukrainian" },
	} {
		p := params()
		change(&p)
		if _, err := New(p); !errors.Is(err, fault.ErrValidation) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestClock(t *testing.T) {
	row, err := New(params())
	if err != nil {
		t.Fatal(err)
	}
	if row.IsExpired(t0.Add(time.Hour)) || row.Pause(t0) == nil {
		t.Fatal("a session that has not started has no clock to stop or run out")
	}
	at := func(minutes int) time.Time { return t0.Add(time.Duration(minutes) * time.Minute) }
	for _, err := range []error{row.MarkStarted(at(1)), row.MarkStarted(at(2)), row.Pause(at(3)), row.Pause(at(4)), row.Unpause(at(5))} {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := row.Elapsed(at(6)); got != 3*time.Minute {
		t.Fatalf("elapsed %v", got)
	}
	// Leaving during a pause starts the clock again.
	_ = row.Pause(at(6))
	_ = row.MarkAway(at(7))
	if got := row.Elapsed(at(9)); got != 5*time.Minute || row.Status != StatusPaused {
		t.Fatalf("elapsed while away %v, %s", got, row.Status)
	}
	_ = row.MarkReturned(at(9))
	_ = row.MarkReturned(at(10))
	if row.ResumeCount != 1 || row.AwayTotalMs != 120_000 || row.Status != StatusActive {
		t.Fatalf("return %+v", row)
	}
	if ended, err := row.End(EndUserHangup, "", at(11)); !ended || err != nil {
		t.Fatal(ended, err)
	}
	if ended, _ := row.End(EndAgentHangup, "won", at(12)); ended || row.Outcome != "won" || row.EndReason != EndUserHangup {
		t.Fatalf("second end %+v", row)
	}
	if err := row.MarkReturned(at(13)); !errors.Is(err, fault.ErrConflict) {
		t.Fatalf("return after the end: %v", err)
	}
}

func TestVoiceFitsTheModel(t *testing.T) {
	resolve := func(v Voice) Voice {
		t.Helper()
		got, err := v.Resolve(defaults)
		if err != nil {
			t.Fatalf("%+v: %v", v, err)
		}
		return got
	}
	if got := resolve(Voice{}); got.Provider != aimodel.ProviderOpenAI || got.Voice != "marin" || got.BackendModel != "" {
		t.Errorf("defaults %+v", got)
	}
	if got := resolve(Voice{Voice: "Kore"}); got.Provider != aimodel.ProviderGemini || got.Model != "gemini-3.8-live" {
		t.Errorf("a voice picks its provider: %+v", got)
	}
	if got := resolve(Voice{Model: "gpt-live-1"}); got.BackendModel != "gpt-5-mini" || got.BackendEffort != "low" {
		t.Errorf("GPT-Live needs a text model: %+v", got)
	}
	if got := resolve(Voice{Provider: "mycompany", Model: "m1", Voice: "anna"}); got.Provider != "mycompany" || got.Voice != "anna" {
		t.Errorf("a custom provider is left alone: %+v", got)
	}
}

func TestTranscriptIsOrdered(t *testing.T) {
	turns := []Turn{{TurnIndex: 1, OffsetMs: 5000, Text: "b"}, {TurnIndex: 0, OffsetMs: 1000, Text: "a"}}
	got := Transcript(turns, 10*time.Second)
	if len(got) != 2 || got[0].Text != "a" {
		t.Fatalf("%+v", got)
	}
}
