// Package hirz reads the secrets of one Hirz environment. They are kept in
// memory and read again when they get old.
package hirz

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	mathrand "math/rand/v2"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"sync"
	"time"
)

// Error is what the server refused, or why it could not be reached (Status 0).
// Code never changes its meaning.
type Error struct {
	Status    int
	Code      string
	Message   string
	Details   map[string]any
	RequestID string
}

func (e *Error) Error() string { return e.Message }
func (e *Error) mayPass() bool { return e.Status == 0 || e.Status == 429 || e.Status >= 500 }

// TokenFunc gives a token. fresh is true when the last one was refused.
type TokenFunc func(ctx context.Context, fresh bool) (string, error)

// Options left empty come from HIRZ_URL, HIRZ_TOKEN, HIRZ_PROJECT, HIRZ_ENVIRONMENT and HIRZ_PATH.
type Options struct {
	URL, Token, Project, Environment, Path string
	// TokenFunc is used instead of Token when it is set.
	TokenFunc TokenFunc
	// Refresh is how old a value may get before it is read again. One minute when zero.
	Refresh time.Duration
	// Stale is how long the last values are used while the server is down. One day when zero, never when negative.
	Stale time.Duration
	// Timeout of one request. Ten seconds when zero.
	Timeout time.Duration
}

type held struct {
	values map[string]string
	hidden map[string]bool
	etag   string
	readAt time.Time
}

// Client may be shared between goroutines. While the server is down the last
// values are used. When access is taken away they are forgotten at once.
type Client struct {
	options   Options
	http      *http.Client
	mu        sync.Mutex // guards what follows
	reading   sync.Mutex // one request at a time
	held      *held
	next      time.Time
	listeners map[int]func(names []string)
	count     int
	stop      context.CancelFunc
}

// New checks the options. It does not talk to the server yet.
func New(options Options) (*Client, error) {
	for _, it := range []struct {
		value      *string
		name, what string
	}{
		{&options.URL, "HIRZ_URL", "the address of the server"},
		{&options.Token, "HIRZ_TOKEN", "a token"},
		{&options.Project, "HIRZ_PROJECT", "a project"},
		{&options.Environment, "HIRZ_ENVIRONMENT", "an environment"},
	} {
		if *it.value == "" {
			*it.value = os.Getenv(it.name)
		}
		if *it.value == "" && !(it.name == "HIRZ_TOKEN" && options.TokenFunc != nil) {
			return nil, fmt.Errorf("hirz needs %s: pass it, or set %s", it.what, it.name)
		}
	}
	options.Path = first(options.Path, os.Getenv("HIRZ_PATH"), "/")
	address, err := url.Parse(options.URL)
	if err != nil || address.Host == "" {
		return nil, errors.New("the address of the server has to start with https://")
	}
	local := slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, address.Hostname())
	if address.Scheme != "https" && !local && os.Getenv("HIRZ_ALLOW_HTTP") != "1" {
		return nil, fmt.Errorf("%s is not encrypted: use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust", address.Host)
	}
	options.URL = address.Scheme + "://" + address.Host
	if options.TokenFunc == nil {
		token := options.Token
		options.TokenFunc = func(context.Context, bool) (string, error) { return token, nil }
		options.Token = ""
	}
	options.Refresh = first(options.Refresh, time.Minute)
	options.Stale = first(options.Stale, 24*time.Hour)
	return &Client{
		options:   options,
		listeners: map[int]func([]string){},
		http: &http.Client{
			Timeout: first(options.Timeout, 10*time.Second),
			// A redirect could carry the token to another server.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

// Get returns one value.
func (c *Client) Get(ctx context.Context, name string) (string, error) {
	held, err := c.fresh(ctx)
	if err != nil {
		return "", err
	}
	if value, ok := held.values[name]; ok {
		return value, nil
	}
	if held.hidden[name] {
		return "", &Error{Status: 403, Code: "not_allowed", Message: "You may see that " + name + " exists, but not its value."}
	}
	return "", &Error{Status: 404, Code: "not_found", Message: fmt.Sprintf("There is no secret %s in %s %s.", name, c.options.Environment, c.options.Path)}
}

// All returns a copy of every value.
func (c *Client) All(ctx context.Context) (map[string]string, error) {
	held, err := c.fresh(ctx)
	if err != nil {
		return nil, err
	}
	all := make(map[string]string, len(held.values))
	for name, value := range held.values {
		all[name] = value
	}
	return all, nil
}

// Set writes in one commit. The new values are read back on the next use.
func (c *Client) Set(ctx context.Context, values map[string]string, message string) error {
	type secret struct {
		Name  string `json:"name"`
		Value string `json:"value"`
	}
	secrets := []secret{}
	for name, value := range values {
		secrets = append(secrets, secret{name, value})
	}
	return c.write(ctx, "secrets", map[string]any{"secrets": secrets, "message": message})
}

// Delete removes secrets in one commit.
func (c *Client) Delete(ctx context.Context, names []string, message string) error {
	return c.write(ctx, "secrets/delete", map[string]any{"names": names, "message": message})
}

// OnChange calls you with the changed names, never the values, until stop is called.
func (c *Client) OnChange(listener func(names []string)) (stop func()) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.count++
	id := c.count
	c.listeners[id] = listener
	if c.stop == nil {
		ctx, cancel := context.WithCancel(context.Background())
		c.stop = cancel
		go c.watch(ctx)
	}
	return func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		delete(c.listeners, id)
		if len(c.listeners) == 0 && c.stop != nil {
			c.stop()
			c.stop = nil
		}
	}
}

// Call uses any other route of the API and reads the answer into answer.
func (c *Client) Call(ctx context.Context, method, path string, body, answer any) error {
	headers := map[string]string{}
	if method != http.MethodGet {
		headers["Idempotency-Key"] = rand.Text()
	}
	_, err := c.authorized(ctx, method, path, headers, body, answer, 3)
	return err
}

// Close forgets the values and stops looking for changes.
func (c *Client) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.stop != nil {
		c.stop()
		c.stop = nil
	}
	clear(c.listeners)
	c.held = nil
}

// String is what a log shows: where, and never a token or a value.
func (c *Client) String() string {
	o := c.options
	return fmt.Sprintf("Hirz(%s, %s, %s, %s)", o.URL, o.Project, o.Environment, o.Path)
}

// GoString keeps %#v from printing what the client holds.
func (c *Client) GoString() string { return c.String() }

func (c *Client) watch(ctx context.Context) {
	ticker := time.NewTicker(max(c.options.Refresh, 250*time.Millisecond))
	defer ticker.Stop()
	for {
		_, _ = c.fresh(ctx) // the next look may work, and whoever asks for a value sees the problem
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (c *Client) current() *held {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.held != nil && time.Now().Before(c.next) {
		return c.held
	}
	return nil
}

func (c *Client) fresh(ctx context.Context) (*held, error) {
	if held := c.current(); held != nil {
		return held, nil
	}
	// Many callers at once cause one request: the others wait here and find it done.
	c.reading.Lock()
	if held := c.current(); held != nil {
		c.reading.Unlock()
		return held, nil
	}
	held, changed, err := c.read(ctx)
	c.reading.Unlock()
	if len(changed) > 0 {
		c.mu.Lock()
		listeners := []func([]string){}
		for _, listener := range c.listeners {
			listeners = append(listeners, listener)
		}
		c.mu.Unlock()
		for _, listener := range listeners {
			listener(changed)
		}
	}
	return held, err
}

func (c *Client) keep(it *held, next time.Time) *held {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.held, c.next = it, next
	return it
}

func (c *Client) read(ctx context.Context) (*held, []string, error) {
	c.mu.Lock()
	old := c.held
	c.mu.Unlock()
	query := url.Values{"environment": {c.options.Environment}, "path": {c.options.Path}, "reveal": {"true"}, "resolve": {"true"}, "personal": {"true"}}
	headers, tries := map[string]string{}, 3
	if old != nil {
		// With old values at hand there is no reason to keep the caller waiting.
		headers["If-None-Match"], tries = `"`+old.etag+`"`, 1
	}
	var answer struct {
		Items []struct {
			Name  string  `json:"name"`
			Value *string `json:"value"`
		} `json:"items"`
		Etag string `json:"etag"`
	}
	status, err := c.authorized(ctx, http.MethodGet, c.base()+"/secrets?"+query.Encode(), headers, nil, &answer, tries)
	now := time.Now()
	if err != nil {
		var known *Error
		mayPass := errors.As(err, &known) && known.mayPass()
		if known != nil && !mayPass {
			c.keep(nil, now)
		}
		if old == nil || !mayPass || now.Sub(old.readAt) > c.options.Stale {
			return nil, nil, err
		}
		return c.keep(old, now.Add(min(c.options.Refresh, 5*time.Second))), nil, nil
	}
	if old != nil && status == http.StatusNotModified {
		return c.keep(&held{old.values, old.hidden, old.etag, now}, now.Add(c.options.Refresh)), nil, nil
	}
	it := &held{values: map[string]string{}, hidden: map[string]bool{}, etag: answer.Etag, readAt: now}
	for _, item := range answer.Items {
		if item.Value == nil {
			it.hidden[item.Name] = true
		} else {
			it.values[item.Name] = *item.Value
		}
	}
	c.keep(it, now.Add(c.options.Refresh))
	changed := []string{}
	if old != nil {
		for name, value := range it.values {
			if before, ok := old.values[name]; !ok || before != value {
				changed = append(changed, name)
			}
		}
		for name := range old.values {
			if _, ok := it.values[name]; !ok {
				changed = append(changed, name)
			}
		}
		slices.Sort(changed)
	}
	return it, changed, nil
}

func (c *Client) base() string { return "/v1/projects/" + url.PathEscape(c.options.Project) }

func (c *Client) write(ctx context.Context, route string, body map[string]any) error {
	body["environment"], body["path"] = c.options.Environment, c.options.Path
	// The same key on every try: a write that arrived twice happens once.
	_, err := c.authorized(ctx, http.MethodPost, c.base()+"/"+route, map[string]string{"Idempotency-Key": rand.Text()}, body, nil, 3)
	if err == nil {
		c.mu.Lock()
		c.next = time.Time{}
		c.mu.Unlock()
	}
	return err
}

func (c *Client) authorized(ctx context.Context, method, path string, headers map[string]string, body, answer any, tries int) (int, error) {
	for again := false; ; again = true {
		token, err := c.options.TokenFunc(ctx, again)
		if err != nil {
			return 0, err
		}
		headers["Authorization"] = "Bearer " + token
		status, err := c.send(ctx, method, path, headers, body, answer, tries)
		var known *Error
		if errors.As(err, &known) && known.Status == http.StatusUnauthorized && !again {
			continue
		}
		return status, err
	}
}

// send tries again after what may pass by itself, and waits as long as the server asks, up to five seconds.
func (c *Client) send(ctx context.Context, method, path string, headers map[string]string, body, answer any, tries int) (int, error) {
	var data []byte
	if body != nil {
		var err error
		if data, err = json.Marshal(body); err != nil {
			return 0, err
		}
	}
	for attempt := 1; ; attempt++ {
		status, wait, err := c.once(ctx, method, path, headers, data, answer)
		var known *Error
		if err == nil || !errors.As(err, &known) || attempt == tries || !slices.Contains([]int{0, 429, 502, 503, 504}, known.Status) {
			return status, err
		}
		if wait == 0 {
			wait = time.Duration(float64(200*time.Millisecond) * float64(int(1)<<(attempt-1)) * (0.5 + mathrand.Float64()))
		}
		select {
		case <-ctx.Done():
			return 0, ctx.Err()
		case <-time.After(min(wait, 5*time.Second)):
		}
	}
}

func (c *Client) once(ctx context.Context, method, path string, headers map[string]string, data []byte, answer any) (int, time.Duration, error) {
	request, err := http.NewRequestWithContext(ctx, method, c.options.URL+path, bytes.NewReader(data))
	if err != nil {
		return 0, 0, errors.New("this path is not valid")
	}
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", "hirz-sdk-go")
	if data != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return 0, 0, ctx.Err()
		}
		return 0, 0, &Error{Code: "unreachable", Message: "The server cannot be reached."}
	}
	defer response.Body.Close()
	text, err := io.ReadAll(response.Body)
	if err != nil {
		return 0, 0, &Error{Code: "unreachable", Message: "The server cannot be reached."}
	}
	if response.StatusCode == http.StatusNotModified {
		return response.StatusCode, 0, nil
	}
	if response.StatusCode < 300 {
		if answer != nil && json.Unmarshal(text, answer) != nil {
			return 0, 0, &Error{Status: response.StatusCode, Code: "failed", Message: "The answer of the server is not what was expected."}
		}
		return response.StatusCode, 0, nil
	}
	seconds, _ := strconv.Atoi(response.Header.Get("Retry-After"))
	var failure struct {
		Error struct {
			Code      string         `json:"code"`
			Message   string         `json:"message"`
			Details   map[string]any `json:"details"`
			RequestID string         `json:"requestId"`
		} `json:"error"`
	}
	_ = json.Unmarshal(text, &failure)
	it := failure.Error
	return response.StatusCode, time.Duration(seconds) * time.Second, &Error{
		Status: response.StatusCode, Code: first(it.Code, "failed"), Details: it.Details, RequestID: it.RequestID,
		Message: first(it.Message, fmt.Sprintf("The server answered %d.", response.StatusCode)),
	}
}

func first[T comparable](values ...T) T {
	var zero T
	for _, value := range values {
		if value != zero {
			return value
		}
	}
	return zero
}
