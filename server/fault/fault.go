// Package fault holds the error kinds every package of the core returns. Match them with errors.Is.
package fault

import "errors"

var (
	ErrNotFound    = errors.New("not found")
	ErrValidation  = errors.New("validation failed")
	ErrConflict    = errors.New("conflict")
	ErrForbidden   = errors.New("forbidden")
	ErrUnavailable = errors.New("temporarily unavailable")
)

// Limit is a refusal the caller can explain to a person: no minutes left, all lines busy, and so
// on. Code is stable and goes to the HTTP response as is.
type Limit struct {
	Code    string
	Message string
}

func (e *Limit) Error() string { return e.Code + ": " + e.Message }

func NewLimit(code, message string) error { return &Limit{Code: code, Message: message} }

// CodeOf returns the code of a Limit in the chain, or "".
func CodeOf(err error) string {
	var limit *Limit
	if errors.As(err, &limit) {
		return limit.Code
	}
	return ""
}
