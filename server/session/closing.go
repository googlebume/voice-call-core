package session

// Closing decides how a session reaches its time limit.
type Closing string

const (
	// ClosingCeiling: the limit is hard. The agent wraps up from 80% and says goodbye before it.
	ClosingCeiling Closing = "ceiling"
	// ClosingPlanned: the limit is a plan. After it the agent brings the talk to an end and gets
	// half of the plan, at most three minutes, to do so.
	ClosingPlanned Closing = "planned"
	// ClosingExact: the agent warns a minute before the limit and ends right on it.
	ClosingExact Closing = "exact"

	wrapUpFraction     = 0.8
	endByReserve       = 20
	maxOvertimeSeconds = 180
	exactWrapUpLead    = 60
)

func DefaultClosing(profile Profile, _ Channel) Closing {
	if profile == ProfileInterview {
		return ClosingExact
	}
	return ClosingCeiling
}

func (c Closing) valid() bool {
	return c == ClosingCeiling || c == ClosingPlanned || c == ClosingExact
}

// HardLimit is how many seconds of talk pass before the server closes the session itself.
func (c Closing) HardLimit(limit int) int {
	switch c {
	case ClosingPlanned:
		return limit + min(limit/2, maxOvertimeSeconds)
	case ClosingExact:
		// Room for the goodbye the agent starts on the limit.
		return limit + endByReserve
	default:
		return limit
	}
}

// Window tells the agent when to act, in seconds from its own start. Zero means never.
type Window struct {
	WrapUpAfter   int
	OvertimeAfter int
	EndBy         int
}

func (c Closing) Window(limit int) Window {
	if limit <= 0 {
		return Window{}
	}
	if c == ClosingExact {
		wrapUp := max(limit-exactWrapUpLead, 1)
		return Window{WrapUpAfter: wrapUp, EndBy: max(limit, wrapUp+1)}
	}
	wrapUp := max(int(float64(limit)*wrapUpFraction), 1)
	window := Window{WrapUpAfter: wrapUp, EndBy: max(c.HardLimit(limit)-endByReserve, wrapUp+1)}
	if c == ClosingPlanned {
		window.OvertimeAfter = limit
	}
	return window
}

// ShiftedBy moves the window for an agent that joins after elapsed seconds of talk.
func (w Window) ShiftedBy(elapsed int) Window {
	shift := func(value int) int {
		if value <= 0 || elapsed <= 0 {
			return value
		}
		return max(value-elapsed, 1)
	}
	return Window{WrapUpAfter: shift(w.WrapUpAfter), OvertimeAfter: shift(w.OvertimeAfter), EndBy: shift(w.EndBy)}
}
