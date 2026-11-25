package secretbox

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
)

const (
	keySize   = 32
	nonceSize = 12
)

var (
	ErrKeyMissing = errors.New("secretbox: key is not configured")
	ErrKeyInvalid = errors.New("secretbox: key must be 32 bytes in base64")
	ErrCiphertext = errors.New("secretbox: ciphertext is not valid")
)

type Key [keySize]byte

func ParseKey(encoded string) (Key, error) {
	if encoded == "" {
		return Key{}, ErrKeyMissing
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(raw) != keySize {
		return Key{}, ErrKeyInvalid
	}
	var key Key
	copy(key[:], raw)
	return key, nil
}

func (k Key) Seal(plaintext []byte) ([]byte, error) {
	aead, err := k.aead()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, nonceSize, nonceSize+len(plaintext)+aead.Overhead())
	if _, err := rand.Read(nonce); err != nil {
		return nil, fmt.Errorf("secretbox: read nonce: %w", err)
	}
	return aead.Seal(nonce, nonce, plaintext, nil), nil
}

func (k Key) Open(sealed []byte) ([]byte, error) {
	aead, err := k.aead()
	if err != nil {
		return nil, err
	}
	if len(sealed) < nonceSize+aead.Overhead() {
		return nil, ErrCiphertext
	}
	plaintext, err := aead.Open(nil, sealed[:nonceSize], sealed[nonceSize:], nil)
	if err != nil {
		return nil, ErrCiphertext
	}
	return plaintext, nil
}

func (k Key) String() string {
	return "secretbox.Key{redacted}"
}

func (k Key) GoString() string {
	return k.String()
}

func (k Key) aead() (cipher.AEAD, error) {
	block, err := aes.NewCipher(k[:])
	if err != nil {
		return nil, fmt.Errorf("secretbox: cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("secretbox: gcm: %w", err)
	}
	return aead, nil
}
