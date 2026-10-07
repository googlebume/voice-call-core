package ratelimit

import (
	"strconv"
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

func TestMaxKeysBoundsBuckets(t *testing.T) {
	now := time.Date(2026, time.October, 7, 12, 0, 0, 0, time.UTC)
	m := NewMemory(Config{Capacity: 1, RefillRate: time.Hour, TTL: time.Hour, MaxKeys: 100})
	defer m.Close()
	m.now = func() time.Time { return now }

	for i := range 10_000 {
		now = now.Add(time.Millisecond)
		if !m.Allow("ip:" + strconv.Itoa(i)) {
			t.Fatalf("new key %d denied", i)
		}
		if got := bucketCount(m); got > 100 {
			t.Fatalf("buckets = %d after %d keys, want <= 100", got, i+1)
		}
	}
}

func TestMaxKeysEvictsOldestFirst(t *testing.T) {
	now := time.Date(2026, time.October, 7, 12, 0, 0, 0, time.UTC)
	m := NewMemory(Config{Capacity: 1, RefillRate: time.Hour, TTL: time.Hour, MaxKeys: 10})
	defer m.Close()
	m.now = func() time.Time { return now }

	for i := range 10 {
		now = now.Add(time.Second)
		m.Allow("k" + strconv.Itoa(i))
	}
	now = now.Add(time.Second)
	m.Allow("k0")
	now = now.Add(time.Second)
	m.Allow("fresh")

	if got := bucketCount(m); got != 10 {
		t.Fatalf("buckets = %d, want 10", got)
	}
	if m.Allow("k0") {
		t.Fatal("recently used key k0 was evicted")
	}
	if !m.Allow("k1") {
		t.Fatal("oldest key k1 was not evicted")
	}
}

func TestMaxKeysPrunesExpiredBeforeEvicting(t *testing.T) {
	now := time.Date(2026, time.October, 7, 12, 0, 0, 0, time.UTC)
	m := NewMemory(Config{Capacity: 1, RefillRate: time.Hour, TTL: time.Minute, MaxKeys: 4})
	defer m.Close()
	m.now = func() time.Time { return now }

	m.Allow("old1")
	m.Allow("old2")
	now = now.Add(2 * time.Minute)
	m.Allow("live1")
	m.Allow("live2")
	m.Allow("live3")

	if got := bucketCount(m); got != 3 {
		t.Fatalf("buckets = %d, want 3", got)
	}
	if m.Allow("live1") {
		t.Fatal("live key evicted while expired keys existed")
	}
}

func TestMaxKeysDefault(t *testing.T) {
	m := NewMemory(Config{})
	defer m.Close()
	if m.cfg.MaxKeys != 100_000 {
		t.Fatalf("MaxKeys = %d, want 100000", m.cfg.MaxKeys)
	}
}

func bucketCount(m *Memory) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.data)
}
