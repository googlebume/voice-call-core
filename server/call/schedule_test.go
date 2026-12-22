package call

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"testing"
	"time"

	"github.com/googlebume/voice-call-core/server/livekit"
)

func TestWindowStaysInsideTheHours(t *testing.T) {
	kyiv, err := time.LoadLocation("Europe/Kyiv")
	if err != nil {
		t.Fatal(err)
	}
	// The clocks change on 29 March 2026; the hours are those on the wall.
	now := time.Date(2026, 3, 28, 13, 0, 0, 0, time.UTC)
	window := &Window{DateFrom: "2026-03-28", DateTo: "2026-03-30", TimeFrom: "10:00", TimeTo: "18:00", Timezone: "Europe/Kyiv"}
	random := rand.New(rand.NewPCG(1, 2))
	days := map[int]bool{}
	for range 500 {
		at, err := ResolveSchedule(Schedule{Kind: ScheduleWindow, Window: window}, now, random)
		if err != nil {
			t.Fatal(err)
		}
		local := at.In(kyiv)
		if at.Before(now) || local.Hour() < 10 || local.Hour() >= 18 {
			t.Fatalf("picked %v", local)
		}
		days[local.Day()] = true
	}
	if len(days) != 3 {
		t.Fatalf("days %v", days)
	}
}

func TestScheduleRefuses(t *testing.T) {
	now := time.Date(2026, 5, 10, 9, 0, 0, 0, time.UTC)
	past, far := now.Add(-time.Hour), now.AddDate(0, 0, 90)
	good := Window{DateFrom: "2026-05-11", DateTo: "2026-05-12", TimeFrom: "10:00", TimeTo: "18:00", Timezone: "UTC"}
	window := func(change func(*Window)) Schedule {
		w := good
		change(&w)
		return Schedule{Kind: ScheduleWindow, Window: &w}
	}
	for field, schedule := range map[string]Schedule{
		"schedule.kind/invalid":              {Kind: "someday"},
		"schedule.scheduled_at/required":     {Kind: ScheduleExact},
		"schedule.scheduled_at/past":         {Kind: ScheduleExact, ScheduledAt: &past},
		"schedule.scheduled_at/out_of_range": {Kind: ScheduleExact, ScheduledAt: &far},
		"schedule.timezone/invalid":          window(func(w *Window) { w.Timezone = "Mars/Base" }),
		"schedule.date_to/invalid":           window(func(w *Window) { w.DateTo = "2026-05-01" }),
		"schedule.time_to/too_short":         window(func(w *Window) { w.TimeTo = "10:05" }),
		"schedule.window_past/window_past":   window(func(w *Window) { w.DateFrom, w.DateTo = "2026-05-01", "2026-05-02" }),
	} {
		_, err := ResolveSchedule(schedule, now, rand.New(rand.NewPCG(1, 2)))
		var wrong *FieldError
		if !errors.As(err, &wrong) || wrong.Field+"/"+wrong.Reason != field {
			t.Errorf("want %s, got %v", field, err)
		}
	}
}

func TestResultOf(t *testing.T) {
	for status, want := range map[int]DialResult{
		486: DialBusy, 600: DialBusy, 603: DialDeclined, 408: DialNoAnswer, 480: DialNoAnswer, 487: DialNoAnswer,
		404: DialInvalidNumber, 484: DialInvalidNumber, 401: DialAuthFailed, 403: DialAuthFailed, 407: DialAuthFailed, 503: DialLineError,
	} {
		got, code := ResultOf(fmt.Errorf("dial: %w", &livekit.SIPCallError{StatusCode: status}))
		if got != want || code == nil || *code != status {
			t.Errorf("%d: %s", status, got)
		}
	}
	if got, _ := ResultOf(context.DeadlineExceeded); got != DialNoAnswer {
		t.Errorf("deadline: %s", got)
	}
	if got, _ := ResultOf(errors.New("?")); got != DialLineError {
		t.Errorf("unknown: %s", got)
	}
}
