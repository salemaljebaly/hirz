package provider

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/salemaljebaly/hirz/terraform/internal/api"
)

const serviceAccount = "/var/run/secrets/kubernetes.io/serviceaccount/token"

// signInOf reads how the machine proves who it is. The token of a platform is read anew for each sign-in.
func signInOf(set settings, address string) (api.SignIn, error) {
	machine := either(set.Machine, "HIRZ_MACHINE", "HIRZ_CLIENT_ID")
	if machine == "" {
		return nil, errors.New("set token, or sign_in and machine. HIRZ_TOKEN, HIRZ_SIGN_IN and HIRZ_MACHINE do the same")
	}
	way := either(set.SignIn, "HIRZ_SIGN_IN")
	if way == "" {
		way = "universal"
	}
	if way == "universal" {
		secret := either(set.Secret, "HIRZ_CLIENT_SECRET")
		if secret == "" {
			return nil, errors.New("set client_secret or HIRZ_CLIENT_SECRET")
		}
		return func() (map[string]any, error) {
			return map[string]any{"method": way, "clientId": machine, "clientSecret": secret}, nil
		}, nil
	}
	if ways := []string{"oidc", "jwt", "kubernetes", "spiffe"}; !slices.Contains(ways, way) {
		return nil, fmt.Errorf("sign_in is universal, %s", strings.Join(ways, ", "))
	}
	return func() (map[string]any, error) {
		token, err := platformToken(set, way, address)
		return map[string]any{"method": way, "machine": machine, "token": token}, err
	}, nil
}

func platformToken(set settings, way, address string) (string, error) {
	file := either(set.TokenFile, "HIRZ_TOKEN_FILE")
	if file == "" && way == "kubernetes" && set.IDToken.IsNull() {
		file = serviceAccount
	}
	if file != "" {
		text, err := os.ReadFile(file)
		if err != nil {
			return "", fmt.Errorf("the token of the platform cannot be read: %w", err)
		}
		return strings.TrimSpace(string(text)), nil
	}
	names := []string{"HIRZ_ID_TOKEN", "TFC_WORKLOAD_IDENTITY_TOKEN_HIRZ", "TFC_WORKLOAD_IDENTITY_TOKEN"}
	if token := either(set.IDToken, names...); token != "" {
		return token, nil
	}
	at, bearer := os.Getenv("ACTIONS_ID_TOKEN_REQUEST_URL"), os.Getenv("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
	if at == "" || bearer == "" {
		return "", errors.New("there is no token of the platform here. Set id_token, token_file or HIRZ_ID_TOKEN")
	}
	asked, err := url.Parse(at)
	if err != nil {
		return "", err
	}
	query := asked.Query()
	query.Set("audience", strings.TrimRight(address, "/"))
	asked.RawQuery = query.Encode()
	request, err := http.NewRequest(http.MethodGet, asked.String(), nil)
	if err != nil {
		return "", err
	}
	request.Header.Set("Authorization", "Bearer "+bearer)
	response, err := (&http.Client{Timeout: 20 * time.Second}).Do(request)
	if err != nil {
		return "", errors.New("GitHub gave no token for this job")
	}
	defer response.Body.Close()
	var answer struct{ Value string }
	if err := json.NewDecoder(response.Body).Decode(&answer); err != nil || answer.Value == "" {
		return "", errors.New("GitHub gave no token for this job")
	}
	return answer.Value, nil
}
