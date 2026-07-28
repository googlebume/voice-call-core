package ratelimit

import (
	"sync"
	"testing"
	"time"
)

func TestAllowAndReset(t *testing.T) {
	m := NewMemory(Config{Capacity: 2, RefillRate: time.Minute, TTL: time.Minute})
	defer m.Close()

	if !m.Allow("a") {
		t.Fatalf("first allow false")
	}
	if !m.Allow("a") {
		t.Fatalf("second allow false")
	}
	if m.Allow("a") {
		t.Fatalf("third allow true")
	}
	m.Reset("a")
	if !m.Allow("a") {
		t.Fatalf("allow after reset false")
	}
}

func TestParallelAllow(t *testing.T) {
	m := NewMemory(Config{Capacity: 100, RefillRate: time.Second, TTL: time.Minute})
	defer m.Close()

	wg := sync.WaitGroup{}
	wg.Add(50)
	for i := 0; i < 50; i++ {
		go func() {
			defer wg.Done()
			_ = m.Allow("same")
		}()
	}
	wg.Wait()
}
