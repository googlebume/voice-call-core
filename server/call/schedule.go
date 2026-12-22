package call

import (
	"math/rand/v2"
	"strings"
	"time"
)

type ScheduleKind string

const (
	ScheduleNow    ScheduleKind = "now"
	ScheduleExact  ScheduleKind = "exact"
	ScheduleWindow ScheduleKind = "window"

	windowDateLayout = "2006-01-02"
	windowTimeLayout = "15:04"
)

// Window is a span of days and hours; the moment inside it is picked at random.
type Window struct {
	DateFrom string `json:"date_from"`
	DateTo   string `json:"date_to"`
	TimeFrom string `json:"time_from"`
	TimeTo   string `json:"time_to"`
	Timezone string `json:"timezone"`
}

type Schedule struct {
	Kind        ScheduleKind `json:"kind,omitempty"`
	ScheduledAt *time.Time   `json:"scheduled_at,omitempty"`
	Window      *Window      `json:"window,omitempty"`
}

type interval struct {
	start time.Time
	end   time.Time
}

func ParseScheduleKind(value string) (ScheduleKind, bool) {
	switch kind := ScheduleKind(value); kind {
	case ScheduleNow, ScheduleExact, ScheduleWindow:
		return kind, true
	default:
		return "", false
	}
}

func ResolveSchedule(in Schedule, now time.Time, rnd *rand.Rand) (time.Time, error) {
	now = now.UTC()
	switch in.Kind {
	case ScheduleNow:
		return now, nil
	case ScheduleExact:
		return resolveExact(in.ScheduledAt, now)
	case ScheduleWindow:
		intervals, err := windowIntervals(in.Window, now)
		if err != nil {
			return time.Time{}, err
		}
		return pickInstant(intervals, rnd), nil
	default:
		return time.Time{}, &FieldError{Field: "schedule.kind", Reason: ReasonInvalid}
	}
}

func resolveExact(at *time.Time, now time.Time) (time.Time, error) {
	if at == nil {
		return time.Time{}, &FieldError{Field: "schedule.scheduled_at", Reason: ReasonRequired}
	}
	value := at.UTC()
	if value.Before(now.Add(-ExactPastTolerance)) {
		return time.Time{}, &FieldError{Field: "schedule.scheduled_at", Reason: ReasonPast}
	}
	if value.After(now.AddDate(0, 0, ExactDaysAheadMax)) {
		return time.Time{}, &FieldError{Field: "schedule.scheduled_at", Reason: ReasonOutOfRange}
	}
	if value.Before(now) {
		return now, nil
	}
	return value, nil
}

func windowIntervals(window *Window, now time.Time) ([]interval, error) {
	if window == nil {
		return nil, &FieldError{Field: "schedule.date_from", Reason: ReasonRequired}
	}
	timezone := strings.TrimSpace(window.Timezone)
	if timezone == "" {
		return nil, &FieldError{Field: "schedule.timezone", Reason: ReasonRequired}
	}
	if timezone == "Local" {
		return nil, &FieldError{Field: "schedule.timezone", Reason: ReasonInvalid}
	}
	location, err := time.LoadLocation(timezone)
	if err != nil {
		return nil, &FieldError{Field: "schedule.timezone", Reason: ReasonInvalid}
	}
	dateFrom, err := time.ParseInLocation(windowDateLayout, window.DateFrom, location)
	if err != nil {
		return nil, &FieldError{Field: "schedule.date_from", Reason: ReasonInvalid}
	}
	dateTo, err := time.ParseInLocation(windowDateLayout, window.DateTo, location)
	if err != nil {
		return nil, &FieldError{Field: "schedule.date_to", Reason: ReasonInvalid}
	}
	if dateTo.Before(dateFrom) {
		return nil, &FieldError{Field: "schedule.date_to", Reason: ReasonInvalid}
	}
	days := daysBetween(dateFrom, dateTo) + 1
	if days > WindowDaysMax {
		return nil, &FieldError{Field: "schedule.date_to", Reason: ReasonOutOfRange}
	}
	timeFrom, err := time.Parse(windowTimeLayout, window.TimeFrom)
	if err != nil {
		return nil, &FieldError{Field: "schedule.time_from", Reason: ReasonInvalid}
	}
	timeTo, err := time.Parse(windowTimeLayout, window.TimeTo)
	if err != nil {
		return nil, &FieldError{Field: "schedule.time_to", Reason: ReasonInvalid}
	}
	if !timeFrom.Before(timeTo) {
		return nil, &FieldError{Field: "schedule.time_to", Reason: ReasonInvalid}
	}
	if timeTo.Sub(timeFrom) < WindowMinutesMin*time.Minute {
		return nil, &FieldError{Field: "schedule.time_to", Reason: ReasonTooShort}
	}
	earliest := now.Add(WindowLead)
	intervals := make([]interval, 0, days)
	for day := 0; day < days; day++ {
		date := dateFrom.AddDate(0, 0, day)
		start := time.Date(date.Year(), date.Month(), date.Day(), timeFrom.Hour(), timeFrom.Minute(), 0, 0, location)
		end := time.Date(date.Year(), date.Month(), date.Day(), timeTo.Hour(), timeTo.Minute(), 0, 0, location)
		if start.Before(earliest) {
			start = earliest
		}
		if end.After(start) {
			intervals = append(intervals, interval{start: start.UTC(), end: end.UTC()})
		}
	}
	if len(intervals) == 0 {
		return nil, &FieldError{Field: "schedule.window_past", Reason: ReasonWindowPast}
	}
	return intervals, nil
}

func daysBetween(from time.Time, to time.Time) int {
	start := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, time.UTC)
	end := time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, time.UTC)
	return int(end.Sub(start) / (24 * time.Hour))
}

func pickInstant(intervals []interval, rnd *rand.Rand) time.Time {
	var total time.Duration
	for _, item := range intervals {
		total += item.end.Sub(item.start)
	}
	offset := time.Duration(rnd.Int64N(int64(total)))
	for _, item := range intervals {
		length := item.end.Sub(item.start)
		if offset < length {
			return item.start.Add(offset).Truncate(time.Minute)
		}
		offset -= length
	}
	return intervals[len(intervals)-1].start.Truncate(time.Minute)
}
