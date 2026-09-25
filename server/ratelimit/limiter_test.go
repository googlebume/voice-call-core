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

func TestAllowNIsAllOrNothing(t *testing.T) {
	m := NewMemory(Config{Capacity: 5, RefillRate: time.Second, TTL: time.Minute})
	defer m.Close()

	if !m.AllowN("a", 3) {
		t.Fatalf("taking 3 of 5 tokens denied")
	}
	if m.AllowN("a", 3) {
		t.Fatalf("taking 3 of the remaining 2 tokens allowed")
	}
	if !m.AllowN("a", 2) {
		t.Fatalf("a denied AllowN must not consume tokens")
	}
	if m.AllowN("b", 6) {
		t.Fatalf("taking more tokens than capacity allowed")
	}
}

func TestRefillKeepsPartialPeriod(t *testing.T) {
	now := time.Date(2026, time.September, 16, 12, 0, 0, 0, time.UTC)
	m := NewMemory(Config{Capacity: 2, RefillRate: time.Second, TTL: time.Minute})
	defer m.Close()
	m.now = func() time.Time { return now }

	m.AllowN("a", 2)

	now = now.Add(1500 * time.Millisecond)
	if !m.Allow("a") {
		t.Fatalf("token refilled after 1.5s denied")
	}
	now = now.Add(500 * time.Millisecond)
	if !m.Allow("a") {
		t.Fatalf("second token denied at 2s: partial refill period was dropped")
	}
	if m.Allow("a") {
		t.Fatalf("third token allowed before its refill period")
	}
}

func TestRefillNeverExceedsCapacity(t *testing.T) {
	now := time.Date(2026, time.September, 16, 12, 0, 0, 0, time.UTC)
	m := NewMemory(Config{Capacity: 2, RefillRate: time.Second, TTL: time.Hour})
	defer m.Close()
	m.now = func() time.Time { return now }

	m.AllowN("a", 2)
	now = now.Add(time.Minute)

	if !m.AllowN("a", 2) {
		t.Fatalf("full bucket denied after long idle")
	}
	if m.Allow("a") {
		t.Fatalf("bucket refilled beyond capacity")
	}
}

func TestReserveReportsWaitUntilNextToken(t *testing.T) {
	now := time.Date(2026, time.September, 25, 12, 0, 0, 0, time.UTC)
	m := NewMemory(Config{Capacity: 1, RefillRate: time.Minute, TTL: time.Minute})
	defer m.Close()
	m.now = func() time.Time { return now }

	if ok, wait := m.Reserve("a"); !ok || wait != 0 {
		t.Fatalf("first reserve = (%v, %s), want (true, 0)", ok, wait)
	}
	now = now.Add(20 * time.Second)
	if ok, wait := m.Reserve("a"); ok || wait != 40*time.Second {
		t.Fatalf("reserve during refill = (%v, %s), want (false, 40s)", ok, wait)
	}
	now = now.Add(40 * time.Second)
	if ok, wait := m.Reserve("a"); !ok || wait != 0 {
		t.Fatalf("reserve after refill = (%v, %s), want (true, 0)", ok, wait)
	}
}
