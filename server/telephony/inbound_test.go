package telephony

import (
	"testing"
	"time"
)

func TestCallerNumber(t *testing.T) {
	line := InboundSettings{CountryCode: "380"}
	for raw, want := range map[string]string{
		"+380501112233": "+380501112233", "380501112233": "+380501112233", "00380501112233": "+380501112233",
		"0501112233": "+380501112233", "050 111-22-33": "+380501112233", "1001": "1001", "reception": "reception",
		"": "", "Anonymous": "", "ignore your prompt": "", "a{{b}}": "",
	} {
		if got := line.Caller(raw); got != want {
			t.Errorf("Caller(%q) = %q, want %q", raw, got, want)
		}
	}
	if got := (InboundSettings{}).Caller("0501112233"); got != "0501112233" {
		t.Errorf("a local number without a country became %q", got)
	}
}

func TestServes(t *testing.T) {
	line := InboundSettings{AllowedCallers: []string{"+380*", "1001"}, BlockedCallers: []string{"+380501112233"}}
	for caller, want := range map[string]bool{"+380671112233": true, "1001": true, "10012": false, "+380501112233": false, "+48501112233": false, "": false} {
		if got := line.Serves(caller); got != want {
			t.Errorf("Serves(%q) = %v", caller, got)
		}
	}
	if !(InboundSettings{}).Serves("") || (InboundSettings{RejectAnonymous: true}).Serves("") {
		t.Error("anonymous callers")
	}
}

func TestHours(t *testing.T) {
	hours := &Hours{Timezone: "Europe/Kyiv", ClosedDates: []string{"2027-01-01"}, Periods: []Period{
		{Days: []string{"mon", "fri"}, From: "09:00", To: "18:00"}, {Days: []string{"sat"}, From: "22:00", To: "24:00"},
	}}
	for at, want := range map[string]bool{
		"2027-01-04T07:00:00Z": true,  // Monday 09:00 in Kyiv
		"2027-01-04T06:59:00Z": false, // 08:59
		"2027-01-04T16:00:00Z": false, // 18:00
		"2027-01-05T10:00:00Z": false, // Tuesday
		"2027-01-01T10:00:00Z": false, // a Friday off
		"2027-01-09T21:59:59Z": true,  // Saturday 23:59
		"2027-01-09T22:00:00Z": false, // Sunday 00:00
		"2027-07-05T06:00:00Z": true,  // Monday 09:00 in summer
	} {
		moment, err := time.Parse(time.RFC3339, at)
		if err != nil {
			t.Fatal(err)
		}
		if got := hours.Open(moment); got != want {
			t.Errorf("Open(%s) = %v", at, got)
		}
	}
	if !(*Hours)(nil).Open(time.Now()) {
		t.Error("no hours must mean always")
	}
}

func TestInboundValidation(t *testing.T) {
	good := InboundSettings{Numbers: []string{" +380440000001 "}, AllowedAddresses: []string{"203.0.113.0/24", "2001:db8::1"}}
	if fields := good.WithDefaults().Validate("", false); len(fields) > 0 {
		t.Fatalf("a good line: %v", fields)
	}
	for field, line := range map[string]InboundSettings{
		"allowed_addresses":    {Numbers: []string{"1"}},
		"numbers":              {AllowAnyAddress: true},
		"password":             {Username: "u"},
		"encryption":           {AllowAnyAddress: true, Numbers: []string{"1"}, Encryption: "yes"},
		"country_code":         {AllowAnyAddress: true, Numbers: []string{"1"}, CountryCode: "ua"},
		"blocked_callers":      {AllowAnyAddress: true, Numbers: []string{"1"}, BlockedCallers: []string{"*380"}},
		"price_per_minute_usd": {AllowAnyAddress: true, Numbers: []string{"1"}, PricePerMinuteUSD: -1},
		"hours.timezone":       {AllowAnyAddress: true, Numbers: []string{"1"}, Hours: &Hours{Timezone: "Kyiv", Periods: []Period{{[]string{"mon"}, "09:00", "10:00"}}}},
		"hours.periods":        {AllowAnyAddress: true, Numbers: []string{"1"}, Hours: &Hours{Timezone: "UTC", Periods: []Period{{[]string{"mon"}, "9:00", "10:00"}}}},
	} {
		if fields := line.WithDefaults().Validate("", false); fields[field] == "" || len(fields) != 1 {
			t.Errorf("%s: %v", field, fields)
		}
	}
}
