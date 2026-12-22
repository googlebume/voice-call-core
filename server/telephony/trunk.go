// Package telephony is the SIP side: the trunk a call goes out through and the numbers it dials.
package telephony

import (
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/googlebume/voice-call-core/server/livekit"
)

type (
	NumberFormat string
	TrunkStatus  string
)

const (
	DefaultTrunk = "default"

	NumberFormatE164     NumberFormat = "e164"
	NumberFormatNational NumberFormat = "national" // the same digits without "+"

	TrunkNotConfigured TrunkStatus = "not_configured"
	TrunkReady         TrunkStatus = "ready"
	TrunkError         TrunkStatus = "error"

	// ErrorPlatformUnavailable is the one trunk error the core clears by itself, once LiveKit SIP
	// answers again. The others wait for a person to save the trunk.
	ErrorPlatformUnavailable = "LiveKit SIP is unavailable"

	reasonRequired = "required"
	reasonInvalid  = "invalid"
	reasonTooLong  = "too_long"
	reasonRange    = "out_of_range"
)

var (
	trunkID  = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	hostname = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$`)
)

func ValidTrunkID(id string) bool { return trunkID.MatchString(id) }

// Settings are what a person fills in to connect a SIP provider.
type Settings struct {
	Provider       string       `json:"provider"`
	Address        string       `json:"address"`
	Port           int          `json:"port"`
	Transport      string       `json:"transport"`
	Username       string       `json:"username" gorm:"column:auth_username"`
	CallerNumber   string       `json:"caller_number"`
	FromUser       string       `json:"from_user"`
	NumberFormat   NumberFormat `json:"number_format"`
	MaxLines       int          `json:"max_lines"`
	RingingSeconds int          `json:"ringing_seconds"`
	// PricePerMinuteUSD is the provider's tariff; the cost of a call includes it.
	PricePerMinuteUSD float64 `json:"price_per_minute_usd"`
	Paused            bool    `json:"paused"`
}

type Trunk struct {
	ID             string   `gorm:"primaryKey"`
	Settings       Settings `gorm:"embedded"`
	PasswordSealed []byte
	LiveKitTrunkID string `gorm:"column:livekit_trunk_id"`
	Status         TrunkStatus
	Error          string
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

func (Trunk) TableName() string { return "voice_core.trunks" }

func (t Trunk) Ready() bool { return t.Status == TrunkReady && t.LiveKitTrunkID != "" }

func (s Settings) RingingTimeout() time.Duration {
	return time.Duration(s.RingingSeconds) * time.Second
}

func (s Settings) Host() string { return net.JoinHostPort(s.Address, strconv.Itoa(s.Port)) }

// Dialed is the number in the form the provider expects.
func (s Settings) Dialed(e164 string) string {
	if s.NumberFormat == NumberFormatNational {
		return strings.TrimPrefix(e164, "+")
	}
	return e164
}

func (s Settings) CallerID() string {
	if s.FromUser != "" {
		return s.FromUser
	}
	return s.Dialed(s.CallerNumber)
}

func (s Settings) WithDefaults() Settings {
	s.Provider, s.Address = strings.TrimSpace(s.Provider), strings.TrimSpace(s.Address)
	s.Username, s.CallerNumber = strings.TrimSpace(s.Username), strings.TrimSpace(s.CallerNumber)
	s.FromUser = strings.TrimSpace(s.FromUser)
	if s.Port == 0 {
		s.Port = 5060
	}
	if s.Transport == "" {
		s.Transport = livekit.SIPTransportUDP
	}
	if s.NumberFormat == "" {
		s.NumberFormat = NumberFormatE164
	}
	if s.MaxLines == 0 {
		s.MaxLines = 1
	}
	if s.RingingSeconds == 0 {
		s.RingingSeconds = 30
	}
	return s
}

// Validate returns what is wrong per field; nothing means the settings are fine.
func (s Settings) Validate(password string) map[string]string {
	fields := map[string]string{}
	text := func(field, value string, limit int, required bool) {
		switch {
		case required && value == "":
			fields[field] = reasonRequired
		case utf8.RuneCountInString(value) > limit:
			fields[field] = reasonTooLong
		}
	}
	between := func(field string, value, low, high int) {
		if value < low || value > high {
			fields[field] = reasonRange
		}
	}
	text("provider", s.Provider, 64, false)
	text("address", s.Address, 255, true)
	if fields["address"] == "" && net.ParseIP(s.Address) == nil && !hostname.MatchString(s.Address) {
		fields["address"] = reasonInvalid
	}
	between("port", s.Port, 1, 65535)
	if s.Transport != livekit.SIPTransportUDP && s.Transport != livekit.SIPTransportTCP && s.Transport != livekit.SIPTransportTLS {
		fields["transport"] = reasonInvalid
	}
	text("username", s.Username, 128, true)
	text("password", password, 256, false)
	text("caller_number", s.CallerNumber, 16, true)
	if fields["caller_number"] == "" && !IsE164(s.CallerNumber) {
		fields["caller_number"] = reasonInvalid
	}
	text("from_user", s.FromUser, 128, false)
	if s.NumberFormat != NumberFormatE164 && s.NumberFormat != NumberFormatNational {
		fields["number_format"] = reasonInvalid
	}
	between("max_lines", s.MaxLines, 1, 200)
	between("ringing_seconds", s.RingingSeconds, 10, 60)
	if !(s.PricePerMinuteUSD >= 0 && s.PricePerMinuteUSD <= 1000) {
		fields["price_per_minute_usd"] = reasonRange
	}
	return fields
}
