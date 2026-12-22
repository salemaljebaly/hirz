// Package api holds the few calls of Hirz that the provider makes.
package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Error is what the server said no with.
type Error struct {
	Status  int
	Code    string
	Message string
	Request string
}

func (e *Error) Error() string {
	if e.Request == "" {
		return e.Message
	}
	return fmt.Sprintf("%s (request %s)", e.Message, e.Request)
}

// Gone tells whether the thing itself is not there, or not any more.
func Gone(err error) bool {
	var failure *Error
	return errors.As(err, &failure) && failure.Status == http.StatusNotFound
}

// SignIn makes the body with which a machine proves who it is.
type SignIn func() (map[string]any, error)

// Client talks to one server as one identity.
type Client struct {
	base   string
	agent  string
	http   *http.Client
	signIn SignIn

	lock  sync.Mutex
	token string
	until time.Time
}

// New makes a client. With a token it uses that one, else it signs in when it first has to.
func New(address, agent, token string, signIn SignIn, allowHTTP bool) (*Client, error) {
	at, err := url.Parse(address)
	if err != nil || at.Host == "" {
		return nil, fmt.Errorf("%q is not an address", address)
	}
	host := at.Hostname()
	ip := net.ParseIP(host)
	local := host == "localhost" || (ip != nil && ip.IsLoopback())
	if at.Scheme != "https" && !local && !allowHTTP {
		return nil, fmt.Errorf("%s is not encrypted. Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust", address)
	}
	client := &Client{
		base:   strings.TrimRight(at.Scheme+"://"+at.Host+at.Path, "/"),
		agent:  agent,
		signIn: signIn,
		http: &http.Client{
			Timeout: 60 * time.Second,
			// A redirect could carry the token to somebody else.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	if token != "" {
		client.token = token
		client.until = time.Now().AddDate(100, 0, 0)
	}
	return client, nil
}

func (c *Client) bearer(ctx context.Context, refused string) (string, error) {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.token != "" && c.token != refused && time.Now().Before(c.until) {
		return c.token, nil
	}
	if c.signIn == nil {
		return c.token, nil
	}
	proof, err := c.signIn()
	if err != nil {
		return "", err
	}
	var answer struct {
		Token     string    `json:"token"`
		ExpiresAt time.Time `json:"expiresAt"`
	}
	if err := c.send(ctx, http.MethodPost, "/v1/public/machines/sign-in", proof, &answer, ""); err != nil {
		return "", fmt.Errorf("signing in: %w", err)
	}
	c.token = answer.Token
	c.until = time.Now().Add(time.Until(answer.ExpiresAt) * 4 / 5)
	return c.token, nil
}

// Call sends one request and reads the answer into out, which may be nil.
func (c *Client) Call(ctx context.Context, method, path string, body, out any) error {
	token, err := c.bearer(ctx, "")
	if err != nil {
		return err
	}
	err = c.send(ctx, method, path, body, out, token)
	var failure *Error
	if c.signIn != nil && errors.As(err, &failure) && failure.Status == http.StatusUnauthorized {
		if token, err = c.bearer(ctx, token); err != nil {
			return err
		}
		return c.send(ctx, method, path, body, out, token)
	}
	return err
}

func (c *Client) send(ctx context.Context, method, path string, body, out any, token string) error {
	var content []byte
	if body != nil {
		var err error
		if content, err = json.Marshal(body); err != nil {
			return err
		}
	}
	for try := 0; ; try++ {
		request, err := http.NewRequestWithContext(ctx, method, c.base+path, bytes.NewReader(content))
		if err != nil {
			return err
		}
		request.Header.Set("Accept", "application/json")
		request.Header.Set("User-Agent", c.agent)
		if body != nil {
			request.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			request.Header.Set("Authorization", "Bearer "+token)
		}
		response, err := c.http.Do(request)
		if err != nil {
			return errors.New("the server cannot be reached")
		}
		text, err := io.ReadAll(io.LimitReader(response.Body, 64<<20))
		_ = response.Body.Close()
		if err != nil {
			return errors.New("the answer of the server ended too early")
		}
		if response.StatusCode < 300 {
			if out == nil {
				return nil
			}
			return json.Unmarshal(text, out)
		}
		// The server took nothing in when it says this, so the same again is safe.
		if response.StatusCode == http.StatusTooManyRequests && try < 5 {
			wait, err := time.ParseDuration(response.Header.Get("Retry-After") + "s")
			if err != nil {
				wait = time.Duration(1<<try) * time.Second
			}
			select {
			case <-time.After(min(wait, time.Minute)):
				continue
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		var said struct {
			Error struct {
				Code      string `json:"code"`
				Message   string `json:"message"`
				RequestID string `json:"requestId"`
			} `json:"error"`
		}
		_ = json.Unmarshal(text, &said)
		if said.Error.Message == "" {
			said.Error.Message = fmt.Sprintf("the server answered %d", response.StatusCode)
		}
		return &Error{response.StatusCode, said.Error.Code, said.Error.Message, said.Error.RequestID}
	}
}

// Path puts names into an address, so that none of them can change where it leads.
func Path(parts ...string) string {
	var path strings.Builder
	path.WriteString("/v1")
	for _, part := range parts {
		path.WriteString("/" + url.PathEscape(part))
	}
	return path.String()
}
