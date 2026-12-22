package secretbox_test

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"testing"

	"github.com/googlebume/voice-call-core/server/secretbox"
)

func newKey(t *testing.T) secretbox.Key {
	t.Helper()
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		t.Fatalf("rand: %v", err)
	}
	key, err := secretbox.ParseKey(base64.StdEncoding.EncodeToString(raw))
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	return key
}

func TestSealOpenRoundTrip(t *testing.T) {
	t.Parallel()
	key := newKey(t)
	plaintext := []byte("sip-password")

	first, err := key.Seal(plaintext)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	second, err := key.Seal(plaintext)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	if bytes.Equal(first, second) {
		t.Fatal("two seals of one text must differ")
	}
	if bytes.Contains(first, plaintext) {
		t.Fatal("sealed bytes contain the plaintext")
	}
	opened, err := key.Open(first)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if !bytes.Equal(opened, plaintext) {
		t.Fatalf("Open = %q, want %q", opened, plaintext)
	}
}

func TestOpenRejectsInvalidInput(t *testing.T) {
	t.Parallel()
	key := newKey(t)
	sealed, err := key.Seal([]byte("sip-password"))
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	tampered := bytes.Clone(sealed)
	tampered[len(tampered)-1] ^= 0xff

	testCases := []struct {
		name  string
		key   secretbox.Key
		input []byte
	}{
		{name: "another key", key: newKey(t), input: sealed},
		{name: "five bytes", key: key, input: []byte{1, 2, 3, 4, 5}},
		{name: "empty", key: key, input: nil},
		{name: "tampered", key: key, input: tampered},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			if _, err := testCase.key.Open(testCase.input); !errors.Is(err, secretbox.ErrCiphertext) {
				t.Fatalf("Open err = %v, want ErrCiphertext", err)
			}
		})
	}
}

func TestParseKey(t *testing.T) {
	t.Parallel()
	testCases := []struct {
		name    string
		encoded string
		want    error
	}{
		{name: "empty", encoded: "", want: secretbox.ErrKeyMissing},
		{name: "16 bytes", encoded: base64.StdEncoding.EncodeToString(make([]byte, 16)), want: secretbox.ErrKeyInvalid},
		{name: "33 bytes", encoded: base64.StdEncoding.EncodeToString(make([]byte, 33)), want: secretbox.ErrKeyInvalid},
		{name: "not base64", encoded: "%%%", want: secretbox.ErrKeyInvalid},
		{name: "32 bytes", encoded: base64.StdEncoding.EncodeToString(make([]byte, 32)), want: nil},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			if _, err := secretbox.ParseKey(testCase.encoded); !errors.Is(err, testCase.want) {
				t.Fatalf("ParseKey err = %v, want %v", err, testCase.want)
			}
		})
	}
}

func TestKeyFormattingHidesBytes(t *testing.T) {
	t.Parallel()
	raw := bytes.Repeat([]byte{0xab}, 32)
	key, err := secretbox.ParseKey(base64.StdEncoding.EncodeToString(raw))
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	for _, verb := range []string{"%v", "%s", "%+v", "%#v"} {
		if got := fmt.Sprintf(verb, key); got != "secretbox.Key{redacted}" {
			t.Fatalf("%s prints %q", verb, got)
		}
	}
}
