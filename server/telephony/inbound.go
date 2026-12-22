package telephony

import (
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	EncryptionOff      = "disable"
	EncryptionOptional = "allow"
	EncryptionRequired = "require"

	// AnonymousCaller stands in the user id of a caller who hides the number.
	AnonymousCaller = "anonymous"

	clockLayout   = "15:04"
	dateLayout    = "2006-01-02"
	endOfDay      = "24:00"
	inboundRowMax = 1000
)

var (
	// A provider or a PBX may send an extension or a login instead of a number.
	sipUser      = regexp.MustCompile(`^\+?[A-Za-z0-9_.-]{1,64}$`)
	callerFilter = regexp.MustCompile(`^\+?[A-Za-z0-9_.-]{1,64}\*?$`)
	countryCode  = regexp.MustCompile(`^[1-9]\d{0,2}$`)
	digitsOnly   = regexp.MustCompile(`^\d+$`)
	separators   = strings.NewReplacer(" ", "", "-", "", "(", "", ")", "")

	weekdays = map[string]time.Weekday{
		"mon": time.Monday, "tue": time.Tuesday, "wed": time.Wednesday, "thu": time.Thursday,
		"fri": time.Friday, "sat": time.Saturday, "sun": time.Sunday,
	}
)

// InboundSettings say which calls a line takes. What the agent does with them is in the session.
type InboundSettings struct {
	Provider string `json:"provider"`
	// Numbers people dial to get here, as the provider sends them. Empty: every number that comes
	// from the addresses or with the password below.
	Numbers []string `json:"numbers" gorm:"serializer:json"`
	// AllowedAddresses are the provider's IPs or networks.
	AllowedAddresses []string `json:"allowed_addresses" gorm:"serializer:json"`
	// AllowAnyAddress takes calls from anywhere without a password. Whoever finds the SIP address
	// can then spend your minutes, so it has to be asked for.
	AllowAnyAddress bool   `json:"allow_any_address"`
	Username        string `json:"username" gorm:"column:auth_username"`
	Encryption      string `json:"encryption"`
	// CountryCode, for example 380, turns a local caller number (050…) into an international one.
	CountryCode       string  `json:"country_code"`
	MaxLines          int     `json:"max_lines"`
	RingingSeconds    int     `json:"ringing_seconds"`
	PricePerMinuteUSD float64 `json:"price_per_minute_usd"`
	// AllowedCallers, when set, are the only ones served; BlockedCallers never are. An entry is a
	// number or its beginning with a star: +380*.
	AllowedCallers  []string `json:"allowed_callers" gorm:"serializer:json"`
	BlockedCallers  []string `json:"blocked_callers" gorm:"serializer:json"`
	RejectAnonymous bool     `json:"reject_anonymous"`
	// Hours when the line works; nil means always.
	Hours  *Hours `json:"hours" gorm:"serializer:json"`
	Paused bool   `json:"paused"`
}

type InboundLine struct {
	ID             string          `gorm:"primaryKey"`
	Settings       InboundSettings `gorm:"embedded"`
	PasswordSealed []byte
	// Session is the request the host saved, without the caller. AfterHoursSession answers outside
	// Hours; without it such calls are refused.
	Session           []byte `gorm:"type:jsonb"`
	AfterHoursSession []byte `gorm:"type:jsonb"`
	LiveKitTrunkID    string `gorm:"column:livekit_trunk_id"`
	LiveKitRuleID     string `gorm:"column:livekit_rule_id"`
	Status            TrunkStatus
	Error             string
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

func (InboundLine) TableName() string { return "voice_core.inbound_lines" }

// Hours are weekly working hours. A night shift is two periods: until 24:00 and from 00:00.
type Hours struct {
	Timezone string   `json:"timezone"`
	Periods  []Period `json:"periods"`
	// ClosedDates are days off, like 2027-01-01.
	ClosedDates []string `json:"closed_dates,omitempty"`
}

type Period struct {
	Days []string `json:"days"`
	From string   `json:"from"`
	To   string   `json:"to"`
}

func (h *Hours) Open(at time.Time) bool {
	if h == nil {
		return true
	}
	location, err := time.LoadLocation(h.Timezone)
	if err != nil {
		return false
	}
	at = at.In(location)
	if slices.Contains(h.ClosedDates, at.Format(dateLayout)) {
		return false
	}
	clock := at.Format(clockLayout)
	return slices.ContainsFunc(h.Periods, func(p Period) bool {
		return p.From <= clock && clock < p.To &&
			slices.ContainsFunc(p.Days, func(day string) bool { return weekdays[day] == at.Weekday() })
	})
}

func (h *Hours) validate(fields map[string]string) {
	if _, err := time.LoadLocation(h.Timezone); err != nil || h.Timezone == "" || h.Timezone == "Local" {
		fields["hours.timezone"] = reasonInvalid
	}
	if len(h.Periods) == 0 {
		fields["hours.periods"] = reasonRequired
	} else if len(h.Periods) > 50 {
		fields["hours.periods"] = reasonTooLong
	}
	for _, p := range h.Periods {
		// The clock is compared as text, so 9:00 must be written 09:00.
		if !isClock(p.From) || (!isClock(p.To) && p.To != endOfDay) || p.From >= p.To {
			fields["hours.periods"] = reasonInvalid
		}
		if len(p.Days) == 0 || slices.ContainsFunc(p.Days, func(day string) bool { _, ok := weekdays[day]; return !ok }) {
			fields["hours.periods"] = reasonInvalid
		}
	}
	if len(h.ClosedDates) > inboundRowMax {
		fields["hours.closed_dates"] = reasonTooLong
	}
	for _, date := range h.ClosedDates {
		if _, err := time.Parse(dateLayout, date); err != nil {
			fields["hours.closed_dates"] = reasonInvalid
		}
	}
}

func isClock(value string) bool {
	_, err := time.Parse(clockLayout, value)
	return err == nil && len(value) == len(clockLayout)
}

func (s InboundSettings) WithDefaults() InboundSettings {
	s.Provider, s.Username, s.CountryCode = strings.TrimSpace(s.Provider), strings.TrimSpace(s.Username), strings.TrimPrefix(strings.TrimSpace(s.CountryCode), "+")
	s.Numbers, s.AllowedAddresses = trimmed(s.Numbers), trimmed(s.AllowedAddresses)
	s.AllowedCallers, s.BlockedCallers = trimmed(s.AllowedCallers), trimmed(s.BlockedCallers)
	if s.Encryption == "" {
		s.Encryption = EncryptionOff
	}
	if s.MaxLines == 0 {
		s.MaxLines = 10
	}
	if s.RingingSeconds == 0 {
		s.RingingSeconds = 30
	}
	return s
}

func trimmed(items []string) []string {
	result := []string{}
	for _, item := range items {
		if item = strings.TrimSpace(item); item != "" && !slices.Contains(result, item) {
			result = append(result, item)
		}
	}
	return result
}

// Validate returns what is wrong per field. hasPassword tells whether one is given or stored.
func (s InboundSettings) Validate(password string, hasPassword bool) map[string]string {
	fields := map[string]string{}
	matching := func(field string, items []string, valid func(string) bool) {
		if len(items) > inboundRowMax {
			fields[field] = reasonTooLong
		} else if slices.ContainsFunc(items, func(item string) bool { return !valid(item) }) {
			fields[field] = reasonInvalid
		}
	}
	matching("numbers", s.Numbers, sipUser.MatchString)
	matching("allowed_addresses", s.AllowedAddresses, isNetwork)
	matching("allowed_callers", s.AllowedCallers, callerFilter.MatchString)
	matching("blocked_callers", s.BlockedCallers, callerFilter.MatchString)
	if utf8.RuneCountInString(s.Provider) > 64 {
		fields["provider"] = reasonTooLong
	}
	if len(s.Username) > 128 {
		fields["username"] = reasonTooLong
	}
	switch {
	case len(password) > 256:
		fields["password"] = reasonTooLong
	case s.Username != "" && !hasPassword:
		fields["password"] = reasonRequired
	case s.Username == "" && password != "":
		fields["username"] = reasonRequired
	}
	if s.Username == "" && len(s.AllowedAddresses) == 0 {
		if !s.AllowAnyAddress {
			fields["allowed_addresses"] = reasonRequired
		} else if len(s.Numbers) == 0 {
			fields["numbers"] = reasonRequired
		}
	}
	if s.Encryption != EncryptionOff && s.Encryption != EncryptionOptional && s.Encryption != EncryptionRequired {
		fields["encryption"] = reasonInvalid
	}
	if s.CountryCode != "" && !countryCode.MatchString(s.CountryCode) {
		fields["country_code"] = reasonInvalid
	}
	if s.MaxLines < 1 || s.MaxLines > 1000 {
		fields["max_lines"] = reasonRange
	}
	if s.RingingSeconds < 10 || s.RingingSeconds > 120 {
		fields["ringing_seconds"] = reasonRange
	}
	if !(s.PricePerMinuteUSD >= 0 && s.PricePerMinuteUSD <= 1000) {
		fields["price_per_minute_usd"] = reasonRange
	}
	if s.Hours != nil {
		s.Hours.validate(fields)
	}
	return fields
}

func isNetwork(value string) bool {
	if _, err := netip.ParseAddr(value); err == nil {
		return true
	}
	_, err := netip.ParsePrefix(value)
	return err == nil
}

// Caller brings the number the provider sent to E.164 when it can. An extension stays as it is,
// and an empty answer means the caller is hidden. The value comes from outside and ends up in the
// prompt, so anything that does not look like a number or a login is dropped.
func (s InboundSettings) Caller(raw string) string {
	number := strings.TrimSpace(raw)
	if plain := separators.Replace(number); digitsOnly.MatchString(strings.TrimPrefix(plain, "+")) {
		number = plain
	}
	if !sipUser.MatchString(number) {
		return ""
	}
	switch strings.ToLower(number) {
	case AnonymousCaller, "unknown", "unavailable", "restricted", "private":
		return ""
	}
	if !digitsOnly.MatchString(number) {
		return number
	}
	candidate := "+" + number
	if rest, ok := strings.CutPrefix(number, "00"); ok {
		candidate = "+" + rest
	} else if rest, ok := strings.CutPrefix(number, "0"); ok && s.CountryCode != "" {
		candidate = "+" + s.CountryCode + rest
	}
	if IsE164(candidate) {
		return candidate
	}
	return number
}

// Serves tells whether the line takes calls from this caller.
func (s InboundSettings) Serves(caller string) bool {
	if caller == "" {
		return !s.RejectAnonymous && len(s.AllowedCallers) == 0
	}
	listed := func(list []string) bool {
		return slices.ContainsFunc(list, func(entry string) bool {
			if prefix, ok := strings.CutSuffix(entry, "*"); ok {
				return strings.HasPrefix(caller, prefix)
			}
			return entry == caller
		})
	}
	return !listed(s.BlockedCallers) && (len(s.AllowedCallers) == 0 || listed(s.AllowedCallers))
}

// SameNumber compares numbers the way LiveKit does: without the plus and the separators.
func SameNumber(a, b string) bool {
	plain := func(value string) string { return strings.TrimPrefix(separators.Replace(value), "+") }
	return plain(a) == plain(b)
}
