package api

import (
	"context"
	"net/http"
	"net/url"
)

type Environment struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Slug string `json:"slug"`
}

type Project struct {
	ID                string        `json:"id"`
	Name              string        `json:"name"`
	Slug              string        `json:"slug"`
	Description       string        `json:"description"`
	DeletionProtected bool          `json:"deletionProtected"`
	Environments      []Environment `json:"environments"`
}

func (c *Client) Project(ctx context.Context, project string) (*Project, error) {
	found := &Project{}
	return found, c.Call(ctx, http.MethodGet, Path("projects", project), nil, found)
}

type Secret struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Version int64   `json:"version"`
	Value   *string `json:"value"`
	Comment *string `json:"comment"`
	From    *string `json:"from"`
}

// Place is a folder of an environment.
type Place struct{ Project, Environment, Path string }

func (p Place) query(resolve bool) string {
	query := url.Values{"environment": {p.Environment}, "path": {p.Path}, "reveal": {"true"}}
	if resolve {
		query.Set("resolve", "true")
	}
	return "?" + query.Encode()
}

// Secrets reads every value of a folder, with imports and references.
func (c *Client) Secrets(ctx context.Context, at Place) (map[string]string, error) {
	var found struct{ Items []Secret }
	if err := c.Call(ctx, http.MethodGet, Path("projects", at.Project, "secrets")+at.query(true), nil, &found); err != nil {
		return nil, err
	}
	values := map[string]string{}
	for _, one := range found.Items {
		if one.Value != nil {
			values[one.Name] = *one.Value
		}
	}
	return values, nil
}

// Secret reads one secret as it is stored, or resolved.
func (c *Client) Secret(ctx context.Context, at Place, name string, resolve bool) (*Secret, error) {
	found := &Secret{}
	return found, c.Call(ctx, http.MethodGet, Path("projects", at.Project, "secrets", name)+at.query(resolve), nil, found)
}

type written struct {
	Secrets []struct {
		Name    string
		Version int64
	}
	Request *string
}

// Write changes one secret. The second answer is the request, when somebody has to approve it first.
func (c *Client) Write(ctx context.Context, at Place, message string, secret map[string]any) (int64, string, error) {
	var answer written
	body := map[string]any{
		"environment": at.Environment, "path": at.Path, "message": message, "secrets": []any{secret},
	}
	if err := c.Call(ctx, http.MethodPost, Path("projects", at.Project, "secrets"), body, &answer); err != nil {
		return 0, "", err
	}
	return answer.result()
}

// Delete takes one secret away.
func (c *Client) Delete(ctx context.Context, at Place, message, name string) (string, error) {
	var answer written
	body := map[string]any{"environment": at.Environment, "path": at.Path, "message": message, "names": []string{name}}
	if err := c.Call(ctx, http.MethodPost, Path("projects", at.Project, "secrets", "delete"), body, &answer); err != nil {
		return "", err
	}
	_, request, err := answer.result()
	return request, err
}

func (w written) result() (int64, string, error) {
	if w.Request != nil {
		return 0, *w.Request, nil
	}
	if len(w.Secrets) == 0 {
		return 0, "", nil
	}
	return w.Secrets[0].Version, "", nil
}

type SignInMethod struct {
	Kind         string         `json:"kind"`
	Settings     map[string]any `json:"settings"`
	Networks     []string       `json:"networks"`
	TokenSeconds int64          `json:"tokenSeconds"`
}

type Machine struct {
	ID       string         `json:"id"`
	Name     string         `json:"name"`
	Role     string         `json:"role"`
	Disabled bool           `json:"disabled"`
	SignIn   []SignInMethod `json:"signIn"`
}

type Grant struct {
	ID        string `json:"id"`
	Principal struct {
		Kind string `json:"kind"`
		ID   string `json:"id"`
	} `json:"principal"`
	Role   *string `json:"role"`
	Reason string  `json:"reason"`
}
