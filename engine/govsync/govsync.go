// Package govsync mirrors Gjallarhorn lockdowns into Bifrost's own governance: when an agent
// is locked, its own virtual key is switched off (is_active=false) through Bifrost's API, and
// switched back on when the lockdown is lifted.
//
// This is an extra layer. Gjallarhorn's in-engine lockdown is what stops the agent; the sync
// makes the lockdown visible in Bifrost's dashboard and keeps it in force on a gateway that
// does not run Gjallarhorn. It never touches a key that is listed on more than one principal,
// and only ever touches keys of agents, so the people an agent works for keep their access.
//
// Calls to Bifrost run on one background worker, in order, with a short timeout, so a slow or
// unreachable Bifrost never slows a lockdown down.
package govsync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/shdra06/Gjallarhorn/engine/identity"
)

// DefaultTimeout bounds one sync (listing the keys and updating them).
const DefaultTimeout = 3 * time.Second

// Config turns the sync on. Leave it out (or set Enabled to false) to keep lockdowns inside
// Gjallarhorn only.
type Config struct {
	Enabled bool `json:"enabled"`
	// BaseURL is Bifrost's address as seen from the plugin, e.g. "http://127.0.0.1:8080".
	BaseURL string `json:"base_url"`
	// Username and Password are Bifrost's dashboard admin credentials, sent as HTTP basic
	// auth. Both may be "env:VAR". Leave them empty when Bifrost's dashboard auth is off.
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	// Timeout bounds one sync, e.g. "3s" (default 3s).
	Timeout string `json:"timeout,omitempty"`
}

// Action names what a sync did.
const (
	ActionDisable = "disable"
	ActionEnable  = "enable"
)

// Result is the outcome of one sync.
type Result struct {
	Principal string
	Action    string
	// Changed lists the IDs of the keys this sync switched; Unchanged the agent's keys it
	// found already in the wanted state (or, when enabling, keys that were off before the
	// lockdown and so stay off).
	Changed   []string
	Unchanged []string
	// NoKey is true when the agent has no virtual key of its own, so there was nothing to do.
	NoKey bool
	Err   error
}

// Summary is a short, human-readable form of the result.
func (r Result) Summary() string {
	switch {
	case r.Err != nil:
		return "failed: " + r.Err.Error()
	case r.NoKey:
		return "skipped: the agent has no virtual key of its own"
	case r.Action == ActionDisable && len(r.Changed) > 0:
		return "key off in Bifrost: " + strings.Join(r.Changed, ", ")
	case r.Action == ActionDisable && len(r.Unchanged) > 0:
		return "key already off in Bifrost: " + strings.Join(r.Unchanged, ", ")
	case r.Action == ActionEnable && len(r.Changed) > 0:
		return "key back on in Bifrost: " + strings.Join(r.Changed, ", ")
	case r.Action == ActionEnable:
		return "no key to switch back on"
	default:
		return "no matching key found in Bifrost"
	}
}

type job struct {
	principal string
	active    bool
	adopt     bool // treat keys found off as switched off by this syncer (after a restart)
	done      chan Result
}

// Syncer runs the sync. It is safe for concurrent use.
type Syncer struct {
	base     string
	user     string
	pass     string
	timeout  time.Duration
	retry    time.Duration // pause between attempts in LockWhenReady
	client   *http.Client
	own      map[string]map[string]bool // agent principal -> fingerprints of its own keys
	report   func(Result)
	jobs     chan job
	quit     chan struct{}
	stopOnce sync.Once
	wg       sync.WaitGroup

	mu        sync.Mutex
	status    map[string]string
	turnedOff map[string]map[string]bool // principal -> key IDs this syncer switched off
}

// resolve reads an "env:VAR" reference.
func resolve(v string) string {
	if strings.HasPrefix(v, "env:") {
		return os.Getenv(strings.TrimPrefix(v, "env:"))
	}
	return v
}

// New builds a syncer. principals is the plugin's principal list: it decides which keys
// belong to which agent. report, if not nil, is called (on the worker) after every sync.
func New(cfg Config, principals []identity.PrincipalConfig, report func(Result)) (*Syncer, error) {
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("governance_sync.base_url must be an http(s) URL like http://127.0.0.1:8080")
	}
	timeout := DefaultTimeout
	if cfg.Timeout != "" {
		d, err := time.ParseDuration(cfg.Timeout)
		if err != nil || d <= 0 || d > time.Minute {
			return nil, errors.New("governance_sync.timeout must be a duration between 0 and 1m, like \"3s\"")
		}
		timeout = d
	}
	user, pass := resolve(cfg.Username), resolve(cfg.Password)
	if (user == "") != (pass == "") {
		return nil, errors.New("governance_sync needs both username and password (or neither); is the environment variable set?")
	}
	own, err := ownKeys(principals)
	if err != nil {
		return nil, err
	}
	if report == nil {
		report = func(Result) {}
	}
	s := &Syncer{base: base, user: user, pass: pass, timeout: timeout, retry: 2 * time.Second,
		client: &http.Client{Timeout: timeout}, own: own, report: report,
		jobs: make(chan job, 256), quit: make(chan struct{}),
		status: map[string]string{}, turnedOff: map[string]map[string]bool{}}
	s.wg.Add(1)
	go s.run()
	return s, nil
}

// ownKeys maps each agent to the fingerprints of the keys listed on it and on no other
// principal. Humans, services and shared keys are never included.
func ownKeys(principals []identity.PrincipalConfig) (map[string]map[string]bool, error) {
	owners := map[string]map[string]bool{} // fingerprint -> principals listing it
	for _, p := range principals {
		for _, k := range p.VirtualKeys {
			fp, err := identity.KeyFingerprint(k)
			if err != nil {
				return nil, fmt.Errorf("governance_sync: principal %s: %w", p.ID, err)
			}
			if owners[fp] == nil {
				owners[fp] = map[string]bool{}
			}
			owners[fp][p.ID] = true
		}
	}
	out := map[string]map[string]bool{}
	for _, p := range principals {
		if p.Kind != identity.KindAgent {
			continue
		}
		set := map[string]bool{}
		for _, k := range p.VirtualKeys {
			fp, _ := identity.KeyFingerprint(k)
			if len(owners[fp]) == 1 {
				set[fp] = true
			}
		}
		out[p.ID] = set
	}
	return out, nil
}

// Covers reports whether principal is an agent the sync acts for.
func (s *Syncer) Covers(principal string) bool {
	_, ok := s.own[principal]
	return ok
}

// Status is the outcome of the latest sync for principal ("" if none).
func (s *Syncer) Status(principal string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.status[principal]
}

func (s *Syncer) setStatus(principal, v string) {
	s.mu.Lock()
	s.status[principal] = v
	s.mu.Unlock()
}

// Timeout is how long one sync may take.
func (s *Syncer) Timeout() time.Duration { return s.timeout }

// Lock queues switching off the agent's own keys. It never blocks.
func (s *Syncer) Lock(principal string) { s.enqueue(job{principal: principal}, 0) }

// LockWhenReady mirrors lockdowns that already exist (for example, loaded from the lockdown
// file after a restart). The plugin starts before Bifrost serves its API, so it waits in the
// background until the API answers, for at most within, then queues the syncs for the
// principals still wanted (still locked and enforced) at that point.
func (s *Syncer) LockWhenReady(principals []string, within time.Duration, wanted func(string) bool) {
	var todo []string
	for _, p := range principals {
		if s.Covers(p) {
			todo = append(todo, p)
		}
	}
	if len(todo) == 0 {
		return
	}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		deadline := time.Now().Add(within)
		for {
			ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
			_, err := s.list(ctx)
			cancel()
			if err == nil || !time.Now().Before(deadline) {
				break
			}
			select {
			case <-s.quit:
				return
			case <-time.After(s.retry):
			}
		}
		for _, p := range todo {
			if wanted == nil || wanted(p) {
				s.enqueue(job{principal: p, adopt: true}, 0)
			}
		}
	}()
}

// Unlock queues switching the agent's keys back on and waits up to wait for it to finish,
// so an agent unlocked through the control API can work again as soon as the call returns.
// Only keys this syncer switched off are switched back on.
func (s *Syncer) Unlock(principal string, wait time.Duration) {
	s.enqueue(job{principal: principal, active: true}, wait)
}

func (s *Syncer) enqueue(j job, wait time.Duration) {
	principal, active := j.principal, j.active
	keys, ok := s.own[principal]
	if !ok {
		return // not an agent: the lockdown stays inside Gjallarhorn
	}
	action := ActionDisable
	if active {
		action = ActionEnable
	}
	if len(keys) == 0 {
		r := Result{Principal: principal, Action: action, NoKey: true}
		s.setStatus(principal, r.Summary())
		s.report(r)
		return
	}
	if wait > 0 {
		j.done = make(chan Result, 1)
	}
	if active {
		s.setStatus(principal, "pending: switching the agent's key back on in Bifrost")
	} else {
		s.setStatus(principal, "pending: switching off the agent's key in Bifrost")
	}
	select {
	case s.jobs <- j:
	default:
		r := Result{Principal: principal, Action: action, Err: errors.New("too many syncs queued")}
		s.setStatus(principal, r.Summary())
		s.report(r)
		return
	}
	if j.done == nil {
		return
	}
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case <-j.done:
	case <-t.C:
	case <-s.quit:
	}
}

// Close stops the worker. Queued syncs that have not started are dropped.
func (s *Syncer) Close() {
	s.stopOnce.Do(func() { close(s.quit) })
	s.wg.Wait()
}

func (s *Syncer) run() {
	defer s.wg.Done()
	for {
		select {
		case <-s.quit:
			return
		case j := <-s.jobs:
			r := s.apply(j)
			s.setStatus(j.principal, r.Summary())
			if !j.active || r.Err != nil || len(r.Changed)+len(r.Unchanged) > 0 {
				s.report(r) // an unlock with nothing to restore is not worth a record
			}
			if j.done != nil {
				j.done <- r
			}
		}
	}
}

type virtualKey struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Value    string `json:"value"`
	IsActive *bool  `json:"is_active"`
}

func (k virtualKey) active() bool { return k.IsActive == nil || *k.IsActive }

func (s *Syncer) apply(j job) Result {
	r := Result{Principal: j.principal, Action: ActionDisable}
	if j.active {
		r.Action = ActionEnable
	}
	s.mu.Lock()
	nothingToRestore := j.active && len(s.turnedOff[j.principal]) == 0
	s.mu.Unlock()
	if nothingToRestore {
		// Only keys this syncer switched off are switched back on, so a key an admin turned
		// off in Bifrost stays off. No need to ask Bifrost anything.
		return r
	}
	ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
	defer cancel()
	keys, err := s.list(ctx)
	if err != nil {
		r.Err = err
		return r
	}
	own := s.own[j.principal]
	var errs []error
	for _, k := range keys {
		if k.ID == "" || !own[identity.Fingerprint(k.Value)] {
			continue
		}
		switch {
		case !j.active && !k.active():
			if j.adopt {
				// Mirroring a lockdown that survived a restart: the key is most likely off
				// because of it, so it comes back on with the unlock.
				s.mark(j.principal, k.ID, true)
			}
			r.Unchanged = append(r.Unchanged, k.ID)
			continue
		case j.active && !s.ours(j.principal, k.ID):
			r.Unchanged = append(r.Unchanged, k.ID)
			continue
		case j.active && k.active():
			s.mark(j.principal, k.ID, false)
			r.Unchanged = append(r.Unchanged, k.ID)
			continue
		}
		if err := s.setActive(ctx, k.ID, j.active); err != nil {
			errs = append(errs, err)
			continue
		}
		s.mark(j.principal, k.ID, !j.active)
		r.Changed = append(r.Changed, k.ID)
	}
	if j.active && len(errs) == 0 {
		s.mu.Lock()
		delete(s.turnedOff, j.principal)
		s.mu.Unlock()
	}
	sort.Strings(r.Changed)
	sort.Strings(r.Unchanged)
	r.Err = errors.Join(errs...)
	return r
}

func (s *Syncer) ours(principal, id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.turnedOff[principal][id]
}

// mark records whether this syncer has switched the key off.
func (s *Syncer) mark(principal, id string, off bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !off {
		delete(s.turnedOff[principal], id)
		return
	}
	if s.turnedOff[principal] == nil {
		s.turnedOff[principal] = map[string]bool{}
	}
	s.turnedOff[principal][id] = true
}

func (s *Syncer) do(ctx context.Context, method, path string, body any) ([]byte, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, s.base+path, rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if s.user != "" {
		req.SetBasicAuth(s.user, s.pass)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("bifrost %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		msg := strings.TrimSpace(string(data))
		if len(msg) > 200 {
			msg = msg[:200]
		}
		return nil, fmt.Errorf("bifrost %s %s: HTTP %d %s", method, path, resp.StatusCode, msg)
	}
	return data, nil
}

func (s *Syncer) list(ctx context.Context) ([]virtualKey, error) {
	data, err := s.do(ctx, http.MethodGet, "/api/governance/virtual-keys", nil)
	if err != nil {
		return nil, err
	}
	var out struct {
		VirtualKeys []virtualKey `json:"virtual_keys"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("bifrost: reading the virtual key list: %w", err)
	}
	return out.VirtualKeys, nil
}

func (s *Syncer) setActive(ctx context.Context, id string, active bool) error {
	_, err := s.do(ctx, http.MethodPut, "/api/governance/virtual-keys/"+url.PathEscape(id), map[string]bool{"is_active": active})
	return err
}
